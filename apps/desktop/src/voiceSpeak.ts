/**
 * Voice for River Pilot: speaking the active thread's finished replies aloud
 * through the loopback voice service. The Voice settings (`voiceState.ts`) say
 * whether to: `autoSpeak` on, the mic not `muted`, a loopback `url`. A reply
 * the user asks for by hand (`speakNow`) needs only a loopback `url`. One
 * reply plays at a time: the next stops the one before it. Every failure is
 * swallowed — a silent reply is better than a window that complains.
 *
 * While a voice-to-voice session runs it speaks each reply itself through
 * `speakNow`, so `suppressAutoSpeak(true)` keeps the automatic path (`speak`,
 * and so `followReplies`) quiet until the session ends.
 */
import type { TranscriptCache } from './transcripts';
import type { Item } from './types';
import { voiceSay } from './voiceApi';
import { isLoopbackUrl, type VoiceSettings, voiceStore, voiceUrl } from './voiceState';

/** The voice service refuses text longer than this many characters. */
export const SPEAK_LIMIT = 600;

/**
 * How long to wait for one spoken reply when the mouth is the opt-in clone
 * (`mouth: 'chatterbox'`). Piper answers a full line in a couple of seconds;
 * a clone line takes minutes on the GPU (a 600-character line measured
 * 183-292 s), so the request is given the same generous budget the service's
 * own read timeout uses.
 */
export const CLONE_WAIT_MS = 600_000;

/** How long to wait for one spoken reply under `settings`: the clone budget, or the default. */
export function sayWaitMs(settings: Pick<VoiceSettings, 'mouth'>): number | undefined {
  return settings.mouth === 'chatterbox' ? CLONE_WAIT_MS : undefined;
}

/** Characters that end a sentence. */
const ENDS = '.!?…';
/** What may close a sentence after its terminator, before the space. */
const CLOSERS = `"'”’)]`;

/**
 * What to say of the reply `text`: its complete sentences up to `limit`
 * characters, and its first `limit` characters when one sentence is longer
 * than that. White space reads as one space.
 */
export function speakText(text: string, limit = SPEAK_LIMIT): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  let end = 0;
  for (let index = 0; index < limit; index++) {
    if (!ENDS.includes(flat[index])) continue;
    let after = index + 1;
    while (after < flat.length && CLOSERS.includes(flat[after])) after += 1;
    // "3.14" and "e.g." run on: a sentence ends only where a space follows.
    if (flat[after] !== ' ') continue;
    if (after <= limit) end = after;
  }
  return (end ? flat.slice(0, end) : flat.slice(0, limit)).trimEnd();
}

/** Whether `item` is a finished assistant reply with something to say. */
function isFinishedReply(item: Item): boolean {
  return (
    item.kind === 'assistant' &&
    item.state === 'complete' &&
    item.display !== 'background' &&
    item.text.trim() !== ''
  );
}

/**
 * The thread's last finished assistant reply in `items` — never a message the
 * user wrote, a reply still running, or background prose.
 */
export function lastFinishedReply(items: readonly Item[]): Item | undefined {
  return items.findLast(isFinishedReply);
}

/** The reply being played, and the blob URL it reads. */
let player: { audio: HTMLAudioElement; url: string } | undefined;
/** The /say request being made, so a stop can abort it and free the voice service. */
let inflight: AbortController | undefined;
/** Counts speak requests: a reply fetched before a newer one, or a stop, is dropped. */
let turn = 0;

/** Stops what plays and lets go of its blob URL. */
function release() {
  const current = player;
  player = undefined;
  if (!current) return;
  try {
    current.audio.pause();
  } catch (error) {
    console.debug('Voice: could not stop the reply playing', error);
  }
  try {
    URL.revokeObjectURL(current.url);
  } catch (error) {
    console.debug('Voice: could not let go of the reply audio', error);
  }
}

/** Stops the reply now playing and drops a reply still being fetched. */
export function stopSpeaking(): void {
  turn += 1;
  // Abort the /say still being made: the service is single-voice and would
  // otherwise keep synthesising a reply nobody will hear.
  inflight?.abort();
  inflight = undefined;
  release();
}

/**
 * Whether a reply is being spoken right now: its audio is playing, or its
 * /say request is still being made. Read from the one player and the one
 * request this module keeps — no separate flag to drift out of step. A reply
 * that has played to its end, was stopped, failed to fetch, or whose play
 * was refused is not speaking.
 */
export function isSpeaking(): boolean {
  return player !== undefined || inflight !== undefined;
}

/** Whether `settings` ask for a reply to be spoken: autoSpeak on, the mic not muted, a loopback url. */
export function shouldSpeak(settings: VoiceSettings): boolean {
  return settings.autoSpeak && !settings.muted && isLoopbackUrl(settings.url);
}

/** Whether the Voice settings ask for a reply to be spoken right now. */
export function autoSpeakOn(): boolean {
  return shouldSpeak(voiceStore.get());
}

/** True while a voice-to-voice session owns the speaking: the automatic path says nothing. */
let autoSpeakSuppressed = false;

/**
 * Holds the automatic reply speaking off while `on`, and lets it resume with
 * `false`. The voice-to-voice session speaks its replies itself through
 * `speakNow`, so `speak` — and with it `followReplies` — must not send the
 * same reply to /say a second time. `speakNow` ignores this flag. A reply
 * `speak` was already fetching is dropped when the request returns, and
 * `followReplies` still remembers every reply it saw, so none it passed over
 * is said once the flag is lifted.
 */
export function suppressAutoSpeak(on: boolean): void {
  autoSpeakSuppressed = on === true;
}

/** Whether an automatic reply may be spoken right now: not suppressed and the settings ask for it. */
function autoSpeakAllowed(): boolean {
  return !autoSpeakSuppressed && autoSpeakOn();
}

/**
 * Whether `settings` name a loopback voice service a forced reply may be said
 * through. `voiceUrl` falls back to the default service for anything else, so
 * the configured URL itself must be loopback too: a non-loopback setting says
 * nothing rather than quietly using the default mouth.
 */
function loopbackVoice(settings: VoiceSettings): boolean {
  return isLoopbackUrl(settings.url) && isLoopbackUrl(voiceUrl(settings.url));
}

/**
 * Speaks `text` when `gate` allows it, through the one player and the one
 * request. A reply already playing stops before the next starts, a stop drops
 * both, and a gate that says no before — or while — the reply is being made
 * drops it. Nothing is thrown.
 */
async function say(text: string, gate: () => boolean): Promise<void> {
  const said = speakText(text);
  if (!said || !gate()) return;
  const settings = voiceStore.get();
  const mine = (turn += 1);
  inflight?.abort();
  const ac = new AbortController();
  inflight = ac;
  const bytes = await voiceSay(voiceUrl(settings.url), said, sayWaitMs(settings), ac.signal);
  if (inflight === ac) inflight = undefined;
  // A newer reply, a stop, or settings that no longer allow it came while this one was being made.
  if (!bytes || mine !== turn || !gate()) return;
  release();
  try {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const audio = new Audio(url);
    player = { audio, url };
    audio.addEventListener('ended', () => {
      if (player?.audio === audio) release();
    });
    const playing = audio.play();
    if (playing && typeof playing.catch === 'function')
      void playing.catch((error: unknown) => {
        console.debug('Voice: could not play the reply', error);
        // A refused play (autoplay policy, no output) must not hold the blob URL.
        if (player?.audio === audio) release();
      });
  } catch (error) {
    console.debug('Voice: could not play the reply', error);
  }
}

/**
 * Speaks `text` aloud through the loopback voice service when `autoSpeak` is
 * on, the mic is not muted, `url` is loopback and a voice-to-voice session is
 * not holding auto-speak off (`suppressAutoSpeak`). A reply already playing
 * stops before the next starts. Nothing is said, and nothing thrown, when the
 * settings say no or the service is away.
 */
export async function speak(text: string): Promise<void> {
  if (!autoSpeakAllowed()) return;
  await say(text, autoSpeakAllowed);
}

/**
 * Speaks `text` aloud because the user asked for it (the per-reply speaker
 * button), whatever `autoSpeak` and the mic's `muted` flag say: only something
 * to say and a loopback `url` are needed. It shares the one pipeline with
 * `speak`: a reply already playing stops before this one starts,
 * `stopSpeaking` drops it, and a reply started later replaces it.
 *
 * The app still silences speech whenever its Voice settings stop asking for
 * it: App.tsx subscribes to `voiceStore` and calls `stopSpeaking` the moment
 * `shouldSpeak` turns false, so turning `autoSpeak` off or muting the mic
 * while a forced reply plays cuts it short. That is the app's rule, not this
 * module's: `speakNow` itself ignores both settings.
 */
export async function speakNow(text: string): Promise<void> {
  await say(text, () => loopbackVoice(voiceStore.get()));
}

/** What `followReplies` remembers between effect runs: the thread and the replies handled. */
export interface ReplyMemory {
  thread: string;
  handled: Set<string>;
}

/**
 * Speaks each assistant reply that finishes in `threadId` while it is
 * followed: once per reply, never a reply the transcript already held when
 * following began, never a message the user wrote. While `suppressAutoSpeak`
 * is on nothing is said here, yet each reply is still remembered so it is not
 * said when the flag is lifted. `memory`, a ref's, lets a thread switch start
 * over with the new thread's history; the return value unfollows.
 */
export function followReplies(
  threadId: string,
  transcripts: Pick<TranscriptCache, 'get' | 'subscribe'>,
  memory: { current: ReplyMemory | null },
): () => void {
  const look = () => {
    const state = transcripts.get(threadId);
    // The first page or rows say what the thread already held: wait for them.
    if (!state.loaded) return;
    const replies = state.items.filter(isFinishedReply);
    const handled = memory.current;
    if (handled?.thread !== threadId) {
      memory.current = { thread: threadId, handled: new Set(replies.map((reply) => reply.id)) };
      return;
    }
    let fresh: Item | undefined;
    for (const reply of replies) if (!handled.handled.has(reply.id)) fresh = reply;
    for (const reply of replies) handled.handled.add(reply.id);
    if (fresh) void speak(fresh.text);
  };
  look();
  const unsubscribe = transcripts.subscribe(threadId, look);
  return () => {
    unsubscribe();
    // Returning to this thread later starts it again on its history.
    if (memory.current?.thread === threadId) memory.current = null;
  };
}
