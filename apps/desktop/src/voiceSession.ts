/**
 * Voice for River Pilot: the voice-to-voice session — one press and you can
 * talk to the thread you are looking at.
 *
 * A session is a small state machine around the modules the rest of the voice
 * bench uses:
 *
 *   off ── startSession ──▶ listening ── speech, then 700 ms of silence ──▶ hearing
 *                             ▲                                              │
 *                             │                                  hear() text  │  hear() null
 *                             │                                              ▼
 *                             │                                          thinking
 *                             │                                              │  next finished reply
 *                             │                                              ▼
 *                             └──────── reply finished / barge-in ────── speaking
 *
 * - listening: the microphone records (`recordUntilStopped`); a level above
 *   `SPEECH_LEVEL` is speech onset, and 700 ms below `SILENCE_LEVEL` after
 *   speech ends the turn and stops the recorder.
 * - hearing: the clip goes to the loopback ear (`hear`); a null answer means
 *   the ear is not running and ends the session with error `'ear'`. An empty
 *   (or whitespace) transcript, a missing clip or one over 30 s returns to
 *   listening without sending anything.
 * - thinking: the transcript is sent as a prompt (`sendPrompt`, which answers
 *   at once or with a promise); false, or a promise that rejects, ends the
 *   session with error `'send'`. The session then waits (up to 180 s) for the
 *   next finished assistant reply in the active thread, through the app's
 *   transcript cache. The thread's history is whatever its first loaded
 *   snapshot holds, so an unloaded cache never lets an old reply pass for the
 *   answer.
 * - speaking: the reply is read aloud by `speakNow` (the session speaks it
 *   itself; `suppressAutoSpeak` keeps the app's `followReplies` quiet while the
 *   session runs, so the same reply is not requested from /say a second time).
 *   The session polls `isSpeaking` every 300 ms until the reply is done (or
 *   600 s have passed), and a level above `BARGE_LEVEL` from a microphone kept
 *   open while speaking stops the reply at once (barge-in), returning to
 *   listening.
 * - stopSession (or any error) cancels the recording, clears every timer,
 *   unsubscribes from the transcript, silences the voice, lifts the auto-speak
 *   suppression, puts the persisted `muted` setting back if the session had
 *   unmuted it, and lands on `off`. Nothing throws out of startSession or
 *   stopSession.
 *
 * The active thread and its transcript cache live inside the app (App.tsx
 * keeps the cache in component state), so the wiring hands them over with
 * `setSessionThreadSource`. Without one the session still runs as dictation:
 * it hears and sends, and returns to listening instead of waiting for a reply.
 * Tests replace any dependency through `setSessionDeps`.
 */
import type { HearHealth } from './hearClient';
import { hear, hearHealth } from './hearClient';
import type { TranscriptCache, TranscriptState } from './transcripts';
import type { Item } from './types';
import type { Clip } from './voiceRecorder';
import { canRecord, recordUntilStopped } from './voiceRecorder';
import { sendPrompt } from './voiceSend';
import { isSpeaking, speakNow, stopSpeaking, suppressAutoSpeak } from './voiceSpeak';
import type { VoiceSettings } from './voiceState';
import { voiceHearUrl, voiceStore } from './voiceState';

/** What the session is doing right now. */
export type SessionState = 'off' | 'listening' | 'hearing' | 'thinking' | 'speaking';

/**
 * Why the last session ended on its own: `mic` (no microphone or it never
 * produced a level), `ear` (the hear service is not running or failed), `send`
 * (the prompt could not be submitted) or `error` (an unexpected failure).
 * Cleared when the next session starts.
 */
export type SessionError = 'mic' | 'ear' | 'send' | 'error';

/** A live recording handle, as voiceRecorder.ts returns it. */
export interface Recording {
  stop(): Promise<Clip | null>;
  cancel(): void;
}

/** The part of the app's transcript cache the session reads. */
export type SessionTranscripts = Pick<TranscriptCache, 'get' | 'subscribe'>;

/** The part of the Voice settings store the session reads and writes. */
export interface SessionStore {
  get(): VoiceSettings;
  set(patch: Partial<VoiceSettings>): void;
}

/** Everything the session calls out to; tests replace any part of it. */
export interface SessionDeps {
  /** Whether this window can open a microphone at all. */
  canRecord: () => boolean;
  /** Opens the microphone and reports its level 0..1 about every 100 ms. */
  recordUntilStopped: (onLevel?: (level: number) => void) => Promise<Recording>;
  /** `GET /health` of the ear; null when it is not running. */
  hearHealth: (url: string) => Promise<HearHealth | null>;
  /** `POST /hear`; the transcript, or null on any failure. */
  hear: (url: string, wav: ArrayBuffer) => Promise<string | null>;
  /**
   * Submits the text as a user message into the active thread; false when it
   * could not. May answer at once or with a promise that settles once the
   * outbox has taken the message (or refused it).
   */
  sendPrompt: (text: string) => boolean | Promise<boolean>;
  /** Speaks the reply aloud at once (ignores autoSpeak/muted). */
  speakNow: (text: string) => Promise<void>;
  /** Stops the reply playing, if any. */
  stopSpeaking: () => void;
  /** Whether a reply is being spoken (playing or still being fetched). */
  isSpeaking: () => boolean;
  /** The Voice settings store, for `hearUrl` and the mic's `muted` flag (unmuted while a session runs, restored when it ends). */
  store: SessionStore;
  /** The app's transcript cache, or null when no thread source is wired. */
  transcripts: SessionTranscripts | null;
  /** The thread on screen, or undefined when none is. */
  activeThread: () => string | undefined;
}

/** The wiring's hook: the thread on screen and the cache its replies arrive in. */
export interface SessionThreadSource {
  activeThread?: () => string | undefined;
  transcripts?: SessionTranscripts | null;
}

/** A level above this (0..1 RMS) starts speech. */
export const SPEECH_LEVEL = 0.05;
/** A level below this, after speech, counts towards the end of the turn. */
export const SILENCE_LEVEL = 0.02;
/** How long the level must stay below SILENCE_LEVEL after speech to end the turn. */
export const SILENCE_MS = 700;
/** While speaking, a level above this stops the reply (barge-in). */
export const BARGE_LEVEL = 0.08;
/** How long to wait for the reply to finish in the thread. */
export const REPLY_TIMEOUT_MS = 180_000;
/** How often the session checks whether the reply is still being spoken. */
export const SPEAK_POLL_MS = 300;
/** How long to wait for one spoken reply to finish before giving up. */
export const SPEAK_TIMEOUT_MS = 600_000;
/** A clip longer than this (seconds) is ignored rather than sent to the ear. */
export const MAX_CLIP_SECONDS = 30;
/** How long a recorder may go without reporting a single level before it is deemed dead. */
export const MIC_WAIT_MS = 5_000;

/** The real modules, with no thread source: what a test's `setSessionDeps(null)` restores. */
function defaults(): SessionDeps {
  return {
    canRecord,
    recordUntilStopped,
    hearHealth,
    hear,
    sendPrompt,
    speakNow,
    stopSpeaking,
    isSpeaking,
    store: voiceStore,
    transcripts: null,
    activeThread: () => undefined,
  };
}

let deps: SessionDeps = defaults();

let state: SessionState = 'off';
let lastError: SessionError | null = null;
/** True when startSession unmuted the persisted setting, so halt must put `muted: true` back. */
let leasedUnmute = false;
/** Bumped by every start and every halt; continuations of an older session see it and stop. */
let generation = 0;
/** Resolves the phase the run is awaiting right now, so a stop does not leave it hanging. */
let wake: (() => void) | undefined;
/** The microphone handle of the current listening turn. */
let currentRec: Recording | null = null;
/** The microphone handle kept open while a reply is spoken, for barge-in. */
let bargeRec: Recording | null = null;
/** The voice-activity detector of the current listening turn, while it is listening. */
let vad: { level(level: number): void } | null = null;
const listeners = new Set<() => void>();
const timers = new Set<ReturnType<typeof setTimeout>>();

/** Runs `action`, logging anything it throws; cleanup must never throw out. */
function safely(action: () => void): void {
  try {
    action();
  } catch (error) {
    console.debug('Voice session: cleanup failed', error);
  }
}

/** Tells every subscriber the state or the error changed. */
function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.debug('Voice session: listener failed', error);
    }
  }
}

/** Whether `gen` belongs to the session still running. */
function live(gen: number): boolean {
  return gen === generation && state !== 'off';
}

/** Moves to `next`, telling subscribers when that is a change. */
function setState(next: SessionState): void {
  if (state === next) return;
  state = next;
  emit();
}

/** A `setTimeout` registered so a stop can clear it. */
function later(ms: number, action: () => void): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {
    timers.delete(id);
    try {
      action();
    } catch (error) {
      console.debug('Voice session: timer failed', error);
    }
  }, ms);
  timers.add(id);
  return id;
}

function cancelTimer(id: ReturnType<typeof setTimeout>): void {
  clearTimeout(id);
  timers.delete(id);
}

function clearTimers(): void {
  for (const id of timers) clearTimeout(id);
  timers.clear();
}

/**
 * Ends the session: bumps the generation (every awaiting continuation sees it
 * and stops), wakes the phase being awaited, clears every timer, cancels the
 * recordings, silences the voice and lands on `off` with `error`. Never throws.
 */
function halt(error: SessionError | null): void {
  generation += 1;
  const rec = currentRec;
  const barge = bargeRec;
  currentRec = null;
  bargeRec = null;
  vad = null;
  const woken = wake;
  wake = undefined;
  if (woken) safely(woken);
  clearTimers();
  if (rec) safely(() => rec.cancel());
  if (barge) safely(() => barge.cancel());
  safely(() => deps.stopSpeaking());
  // Give the user's persisted mic setting back if this session unmuted it, and
  // let auto-speak follow replies again now that speakNow is no longer in charge.
  if (leasedUnmute) {
    try {
      deps.store.set({ muted: true });
    } catch (error) {
      console.debug('Voice session: could not restore the muted setting', error);
    }
    leasedUnmute = false;
  }
  suppressAutoSpeak(false);
  const changed = state !== 'off' || lastError !== error;
  state = 'off';
  lastError = error;
  if (changed) emit();
}

/** The loopback URL of the ear, from the Voice settings store. */
function hearUrl(): string {
  try {
    return voiceHearUrl(deps.store.get().hearUrl);
  } catch {
    return voiceHearUrl('');
  }
}

/** Whether `item` is a finished assistant reply with something to say. */
function isSpokenReply(item: Item): boolean {
  return (
    item.kind === 'assistant' &&
    item.state === 'complete' &&
    item.display !== 'background' &&
    typeof item.text === 'string' &&
    item.text.trim() !== ''
  );
}

function activeThreadNow(): string | undefined {
  try {
    const id = deps.activeThread();
    return typeof id === 'string' && id !== '' ? id : undefined;
  } catch (error) {
    console.debug('Voice session: the active thread source failed', error);
    return undefined;
  }
}

/**
 * One microphone level from the listening recorder: while the session is still
 * `listening` for that turn it feeds the voice-activity detector.
 */
function onListenLevel(gen: number, level: number): void {
  try {
    if (gen !== generation || state !== 'listening' || !vad) return;
    if (typeof level !== 'number' || !Number.isFinite(level)) return;
    vad.level(Math.min(1, Math.max(0, level)));
  } catch (error) {
    console.debug('Voice session: level callback failed', error);
  }
}

/**
 * One microphone level from the barge-in monitor kept open while a reply is
 * spoken: a spike above `BARGE_LEVEL` stops the reply at once.
 */
function onBargeLevel(gen: number, level: number): void {
  try {
    if (gen !== generation || state !== 'speaking') return;
    if (typeof level === 'number' && Number.isFinite(level) && level > BARGE_LEVEL) {
      safely(() => deps.stopSpeaking());
    }
  } catch (error) {
    console.debug('Voice session: barge-in callback failed', error);
  }
}

/** What one listening turn resolved to. */
type ListenResult =
  { kind: 'clip'; clip: Clip } | { kind: 'ignored' } | { kind: 'mic' } | { kind: 'stopped' };

/**
 * Records until speech starts and then stops for `SILENCE_MS`: resolves with
 * the clip (and `hearing` is already the state), `ignored` for a null, empty
 * or over-long clip, `mic` when the recorder never reports a level (no
 * microphone or a refused permission), or `stopped` when the session is halted.
 */
function listenForClip(gen: number): Promise<ListenResult> {
  return new Promise<ListenResult>((resolve) => {
    let settled = false;
    let handle: Recording | undefined;
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let spoke = false;
    let stopRequested = false;
    let levels = 0;

    const finish = (result: ListenResult) => {
      if (settled) return;
      settled = true;
      if (silenceTimer !== undefined) {
        cancelTimer(silenceTimer);
        silenceTimer = undefined;
      }
      if (watchdog !== undefined) {
        cancelTimer(watchdog);
        watchdog = undefined;
      }
      if (handle && currentRec === handle) currentRec = null;
      handle = undefined;
      if (vad === phase) vad = null;
      if (wake === cancelPhase) wake = undefined;
      resolve(result);
    };
    const cancelPhase = () => finish({ kind: 'stopped' });
    wake = cancelPhase;

    const beginStop = () => {
      if (settled) return;
      if (!handle) {
        // The speech ended before the recorder's handle came back.
        stopRequested = true;
        return;
      }
      const rec = handle;
      if (silenceTimer !== undefined) {
        cancelTimer(silenceTimer);
        silenceTimer = undefined;
      }
      if (watchdog !== undefined) {
        cancelTimer(watchdog);
        watchdog = undefined;
      }
      let stopping: Promise<Clip | null>;
      try {
        stopping = rec.stop();
      } catch {
        finish({ kind: 'ignored' });
        return;
      }
      setState('hearing');
      void Promise.resolve(stopping).then(
        (clip) => {
          if (settled) return;
          if (!clip || !(clip.seconds > 0) || clip.seconds > MAX_CLIP_SECONDS) {
            finish({ kind: 'ignored' });
          } else {
            finish({ kind: 'clip', clip });
          }
        },
        () => {
          if (!settled) finish({ kind: 'ignored' });
        },
      );
    };

    const phase = {
      level(level: number) {
        if (settled || !live(gen) || state !== 'listening') return;
        levels += 1;
        if (watchdog !== undefined) {
          cancelTimer(watchdog);
          watchdog = undefined;
        }
        if (level > SPEECH_LEVEL) spoke = true;
        if (level < SILENCE_LEVEL) {
          if (!spoke || silenceTimer !== undefined) return;
          silenceTimer = later(SILENCE_MS, () => {
            silenceTimer = undefined;
            if (settled || !live(gen) || state !== 'listening') return;
            beginStop();
          });
          return;
        }
        // Level is back above the silence floor: the pause was only a breath.
        if (silenceTimer !== undefined) {
          cancelTimer(silenceTimer);
          silenceTimer = undefined;
        }
      },
    };
    vad = phase;

    let starting: Promise<Recording>;
    try {
      starting = deps.recordUntilStopped((level) => onListenLevel(gen, level));
    } catch (error) {
      console.debug('Voice session: could not open the microphone', error);
      finish({ kind: 'mic' });
      return;
    }
    void Promise.resolve(starting).then(
      (rec) => {
        if (settled) {
          safely(() => rec.cancel());
          return;
        }
        if (!live(gen)) {
          safely(() => rec.cancel());
          finish({ kind: 'stopped' });
          return;
        }
        handle = rec;
        currentRec = rec;
        if (levels === 0) {
          // A live recorder reports a level about every 100 ms, even for
          // silence; none at all means the microphone never really opened.
          watchdog = later(MIC_WAIT_MS, () => {
            watchdog = undefined;
            if (settled || levels > 0) return;
            const dead = handle;
            handle = undefined;
            if (dead && currentRec === dead) currentRec = null;
            if (dead) safely(() => dead.cancel());
            finish({ kind: 'mic' });
          });
        }
        if (stopRequested) beginStop();
      },
      () => {
        if (!settled) finish({ kind: 'mic' });
      },
    );
  });
}

/**
 * Waits for the next finished assistant reply in `threadId` that is not part
 * of the thread's history: resolves with its text, or null on the 180 s
 * timeout, a halt, or a cache that cannot be read. The subscription is let go
 * in every case.
 *
 * The baseline is taken from the first snapshot whose `loaded` is true, never
 * from an unloaded one: a cache still waiting for its first page reports no
 * items, and an empty baseline would let the thread's earliest old reply pass
 * for the answer. Every id in that first loaded snapshot is history, and only
 * a reply with an id not in it — one that finishes after that — is spoken.
 */
function waitForReply(gen: number, threadId: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const cache = deps.transcripts;
    if (!cache) {
      resolve(null);
      return;
    }
    let settled = false;
    let baseline: Set<string> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;

    const finish = (text: string | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        cancelTimer(timer);
        timer = undefined;
      }
      const off = unsubscribe;
      unsubscribe = undefined;
      if (off) safely(off);
      if (wake === cancelPhase) wake = undefined;
      resolve(text);
    };
    const cancelPhase = () => finish(null);
    wake = cancelPhase;

    const look = () => {
      if (settled) return;
      if (!live(gen)) {
        finish(null);
        return;
      }
      let snapshot: TranscriptState;
      try {
        snapshot = cache.get(threadId);
      } catch {
        finish(null);
        return;
      }
      if (!snapshot.loaded) return;
      const known = baseline;
      if (!known) {
        // The first loaded view of the thread: everything it holds is history.
        baseline = new Set(snapshot.items.map((item) => item.id));
        return;
      }
      const fresh = snapshot.items.find((item) => isSpokenReply(item) && !known.has(item.id));
      if (fresh) finish(fresh.text);
    };

    timer = later(REPLY_TIMEOUT_MS, () => {
      timer = undefined;
      finish(null);
    });
    try {
      unsubscribe = cache.subscribe(threadId, look);
    } catch (error) {
      console.debug('Voice session: could not follow the thread transcript', error);
      unsubscribe = undefined;
      finish(null);
      return;
    }
    look();
  });
}

/**
 * Keeps a microphone recording open for as long as a reply is being spoken and
 * returns a function that lets it go. Its levels go to `onBargeLevel`, where
 * a spike during `speaking` stops the reply.
 */
function startBargeMonitor(gen: number): () => void {
  let cancelled = false;
  let handle: Recording | undefined;
  let starting: Promise<Recording>;
  try {
    starting = deps.recordUntilStopped((level) => onBargeLevel(gen, level));
  } catch (error) {
    console.debug('Voice session: could not listen for barge-in', error);
    return () => undefined;
  }
  void Promise.resolve(starting).then(
    (rec) => {
      if (cancelled) {
        safely(() => rec.cancel());
        return;
      }
      handle = rec;
      bargeRec = rec;
    },
    () => undefined,
  );
  return () => {
    cancelled = true;
    const rec = handle;
    handle = undefined;
    if (!rec) return;
    if (bargeRec === rec) bargeRec = null;
    safely(() => rec.cancel());
  };
}

/**
 * Polls `isSpeaking` every `SPEAK_POLL_MS` until the reply is done, a stop
 * wakes it, or `SPEAK_TIMEOUT_MS` has passed (then the reply is silenced).
 */
function waitForSpeechEnd(gen: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waited = 0;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        cancelTimer(timer);
        timer = undefined;
      }
      if (wake === cancelPhase) wake = undefined;
      resolve();
    };
    const cancelPhase = () => finish();
    wake = cancelPhase;

    const poll = () => {
      timer = undefined;
      if (settled) return;
      if (!live(gen)) {
        finish();
        return;
      }
      let speaking = false;
      try {
        speaking = deps.isSpeaking() === true;
      } catch (error) {
        console.debug('Voice session: could not ask whether the reply is still playing', error);
      }
      if (!speaking) {
        finish();
        return;
      }
      waited += SPEAK_POLL_MS;
      if (waited >= SPEAK_TIMEOUT_MS) {
        safely(() => deps.stopSpeaking());
        finish();
        return;
      }
      timer = later(SPEAK_POLL_MS, poll);
    };
    timer = later(SPEAK_POLL_MS, poll);
  });
}

/** One turn: listen, hear, send, wait for the reply, speak it, and back to listening. */
async function oneTurn(gen: number): Promise<void> {
  const heard = await listenForClip(gen);
  if (!live(gen)) return;
  if (heard.kind === 'mic') {
    halt('mic');
    return;
  }
  if (heard.kind === 'ignored') {
    setState('listening');
    return;
  }
  if (heard.kind !== 'clip') return;

  let text: string | null = null;
  try {
    text = await deps.hear(hearUrl(), heard.clip.wav);
  } catch (error) {
    console.debug('Voice session: the ear call failed', error);
  }
  if (!live(gen)) return;
  if (typeof text !== 'string') {
    // The ear is not running (or failed): nothing to send, so end the session.
    halt('ear');
    return;
  }
  const prompt = text.trim();
  if (!prompt) {
    setState('listening');
    return;
  }

  setState('thinking');
  // The thread on screen now is where the prompt goes; waitForReply takes its
  // history from the thread's first loaded snapshot, after the prompt is in.
  const threadId = activeThreadNow();
  let sent = false;
  try {
    // The sender may answer at once or once the outbox has taken the prompt.
    sent = (await Promise.resolve(deps.sendPrompt(prompt))) === true;
  } catch (error) {
    console.debug('Voice session: sending the prompt failed', error);
  }
  if (!live(gen)) return;
  if (!sent) {
    halt('send');
    return;
  }
  if (!deps.transcripts || !threadId) {
    // No thread source wired: the session can only dictate; listen again.
    setState('listening');
    return;
  }

  const reply = await waitForReply(gen, threadId);
  if (!live(gen)) return;
  if (reply === null) {
    setState('listening');
    return;
  }

  setState('speaking');
  const endMonitor = startBargeMonitor(gen);
  try {
    let speaking: Promise<void> | undefined;
    try {
      speaking = deps.speakNow(reply);
    } catch (error) {
      console.debug('Voice session: could not start speaking the reply', error);
    }
    if (speaking && typeof speaking.catch === 'function') {
      void speaking.catch((error: unknown) => {
        console.debug('Voice session: speaking the reply failed', error);
      });
    }
    await waitForSpeechEnd(gen);
  } finally {
    endMonitor();
  }
  if (!live(gen)) return;
  setState('listening');
}

/** The session's run: check the mic and the ear, then one turn after another. */
async function run(gen: number): Promise<void> {
  try {
    if (!live(gen)) return;
    let mic = false;
    try {
      mic = deps.canRecord() === true;
    } catch {
      mic = false;
    }
    if (!live(gen)) return;
    if (!mic) {
      halt('mic');
      return;
    }
    let health: HearHealth | null = null;
    try {
      health = await deps.hearHealth(hearUrl());
    } catch {
      health = null;
    }
    if (!live(gen)) return;
    if (!health || health.ok === false) {
      halt('ear');
      return;
    }
    while (live(gen)) await oneTurn(gen);
  } catch (error) {
    console.debug('Voice session: stopped after an unexpected failure', error);
    if (live(gen)) halt('error');
  }
}

/** The session's state right now. */
export function sessionState(): SessionState {
  return state;
}

/** Why the last session ended on its own, or null if it did not fail. */
export function sessionError(): SessionError | null {
  return lastError;
}

/** Tells `listener` whenever the state or the error changes; returns the unsubscribe. */
export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Replaces dependency overrides for tests: `partial` is merged over what is
 * there now, `null` restores the real modules and no thread source.
 */
export function setSessionDeps(partial: Partial<SessionDeps> | null): void {
  deps = partial ? { ...deps, ...partial } : defaults();
}

/**
 * The wiring's hook: the thread on screen and the app's transcript cache. The
 * cache lives in App.tsx and is passed to ThreadChat, which is where the
 * session button sits, so the wiring calls this (or passes the same fields to
 * `setSessionDeps`); `null` forgets the source.
 */
export function setSessionThreadSource(source: SessionThreadSource | null): void {
  deps = {
    ...deps,
    transcripts: source?.transcripts ?? null,
    activeThread: source?.activeThread ?? (() => undefined),
  };
}

/**
 * Starts a voice-to-voice session: listening to the microphone, hearing each
 * spoken turn, sending it to the active thread, speaking its reply, and
 * listening again until `stopSession` or a failure. Does nothing when a
 * session is already running; never throws.
 */
export function startSession(): void {
  try {
    if (state !== 'off') return;
    const mine = generation + 1;
    generation = mine;
    lastError = null;
    state = 'listening';
    // A session listens, so the mic is not muted while it runs; halt() puts
    // the user's setting back. The session speaks its replies itself with
    // speakNow, so auto-speak is held off while it runs.
    try {
      if (deps.store.get().muted) {
        deps.store.set({ muted: false });
        leasedUnmute = true;
      }
    } catch (error) {
      console.debug('Voice session: could not unmute the voice settings', error);
    }
    suppressAutoSpeak(true);
    emit();
    void run(mine);
  } catch (error) {
    console.debug('Voice session: could not start', error);
    safely(() => halt('error'));
  }
}

/**
 * Stops the session at once: cancels the recording, lets go of the barge-in
 * microphone, clears every timer, unsubscribes from the thread, silences the
 * reply and moves to `off`. Safe to call in any state; never throws.
 */
export function stopSession(): void {
  try {
    // Nothing is running: a stop is a true no-op and does not touch the voice.
    if (state === 'off') return;
    halt(lastError);
  } catch (error) {
    console.debug('Voice session: could not stop cleanly', error);
  }
}
