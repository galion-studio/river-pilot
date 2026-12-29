// @vitest-environment node
// The voice-to-voice session: one press and you talk to the active thread.
// Every module the session calls out to (microphone, ear, sender, speaker,
// settings store, transcript cache) is a fake, and every timer is faked, so
// nothing reaches a microphone, the ear, the voice or the daemon. A single
// `deps` handle carries the fakes; the helpers below drive them the way real
// hardware and modules would.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { HearHealth } from '../src/hearClient';
import type { TranscriptState } from '../src/transcripts';
import type { Item } from '../src/types';
import type { Clip } from '../src/voiceRecorder';
import {
  BARGE_LEVEL,
  MAX_CLIP_SECONDS,
  MIC_WAIT_MS,
  REPLY_TIMEOUT_MS,
  SILENCE_LEVEL,
  SILENCE_MS,
  SPEAK_POLL_MS,
  SPEAK_TIMEOUT_MS,
  SPEECH_LEVEL,
  sessionError,
  sessionState,
  setSessionDeps,
  setSessionThreadSource,
  startSession,
  stopSession,
  subscribeSession,
  type Recording,
  type SessionDeps,
  type SessionError,
  type SessionState,
  type SessionStore,
  type SessionTranscripts,
} from '../src/voiceSession';
import * as voiceSpeak from '../src/voiceSpeak';
import { VOICE_DEFAULTS, type VoiceSettings } from '../src/voiceState';

// voiceSpeak keeps its own module state (the suppression flag, the one player);
// autospy keeps the real implementations while letting a test see the calls.
vi.mock('../src/voiceSpeak', { spy: true });

const THREAD = 'thread-1';
const HEAR_URL = 'http://127.0.0.1:7895';
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;
const CLIP: Clip = { wav: WAV, seconds: 1.5 };

/** A finished (or running) assistant item in the session's thread. */
function item(overrides: Partial<Item> & Pick<Item, 'id' | 'text'>): Item {
  return { threadId: THREAD, kind: 'assistant', state: 'complete', ...overrides };
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets the session's awaited chains advance: one tick per microtask link. */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

interface FakeTranscripts {
  cache: SessionTranscripts;
  /** Adds or replaces an item by id and notifies the cache's subscribers. */
  emit(item: Item): void;
  /** Marks the thread's first page as landed (or not) and notifies, as the cache does. */
  setLoaded(loaded: boolean): void;
  /** Subscribers listening to the session's thread right now. */
  count(): number;
}

/** The app's transcript cache, as the session sees it: `get` and `subscribe`. */
function fakeTranscripts(threadId: string = THREAD): FakeTranscripts {
  let items: Item[] = [];
  let loaded = true;
  const listeners = new Map<string, Set<() => void>>();

  const cache: SessionTranscripts = {
    get(id: string): TranscriptState {
      if (id !== threadId) return { items: [], loaded: false, loading: false, before: null };
      return { items, loaded, loading: false, before: null };
    },
    subscribe(id: string, listener: () => void): () => void {
      if (id !== threadId) return () => undefined;
      let set = listeners.get(id);
      if (!set) {
        set = new Set<() => void>();
        listeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(id);
      };
    },
  };

  const notify = () => {
    for (const listener of [...(listeners.get(threadId) ?? [])]) listener();
  };

  return {
    cache,
    emit(next: Item) {
      const at = items.findIndex((existing) => existing.id === next.id);
      items = at === -1 ? [...items, next] : items.map((old, i) => (i === at ? next : old));
      notify();
    },
    setLoaded(value: boolean) {
      loaded = value;
      notify();
    },
    count: () => listeners.get(threadId)?.size ?? 0,
  };
}

interface FakeRecording {
  stop: Mock<() => Promise<Clip | null>>;
  cancel: Mock<() => void>;
  /** Reports one microphone level (0..1 RMS) to the session's callback. */
  level(value: number): void;
}

interface SetupOptions {
  muted?: boolean;
  autoSpeak?: boolean;
  hearUrl?: string;
  /** false: no thread source wired, so the session can only dictate. */
  withThread?: boolean;
  transcripts?: FakeTranscripts;
}

interface Harness {
  deps: {
    canRecord: Mock<SessionDeps['canRecord']>;
    recordUntilStopped: Mock<SessionDeps['recordUntilStopped']>;
    hearHealth: Mock<SessionDeps['hearHealth']>;
    hear: Mock<SessionDeps['hear']>;
    sendPrompt: Mock<SessionDeps['sendPrompt']>;
    speakNow: Mock<SessionDeps['speakNow']>;
    stopSpeaking: Mock<SessionDeps['stopSpeaking']>;
    isSpeaking: Mock<SessionDeps['isSpeaking']>;
    activeThread: Mock<SessionDeps['activeThread']>;
  };
  storeSet: Mock<(patch: Partial<VoiceSettings>) => void>;
  settings(): VoiceSettings;
  transcripts: FakeTranscripts;
  /** Every recorder handle handed out, in order: listening turn, barge-in monitor, next turn... */
  recs: FakeRecording[];
  /** The most recent recorder handle. */
  last(): FakeRecording;
  /** The recorder handle at `index`, failing the test when there is none. */
  at(index: number): FakeRecording;
  /** Reports a level on the most recent recorder. */
  level(value: number): void;
  /** What the next recorder `stop()` resolves to. */
  setClip(clip: Clip | null): void;
  /** What the fake `isSpeaking()` answers from now on. */
  setSpeaking(value: boolean): void;
}

function newRecording(onLevel?: (level: number) => void): FakeRecording {
  const rec: FakeRecording = {
    stop: vi.fn<() => Promise<Clip | null>>(() => Promise.resolve(null)),
    cancel: vi.fn<() => void>(() => undefined),
    level: (value: number) => onLevel?.(value),
  };
  return rec;
}

/** Installs fake dependencies and the thread source; returns the handles to drive them. */
function setup(options: SetupOptions = {}): Harness {
  const transcripts = options.transcripts ?? fakeTranscripts();
  const recs: FakeRecording[] = [];
  let nextClip: Clip | null = CLIP;
  let speaking = false;

  let settings: VoiceSettings = {
    ...VOICE_DEFAULTS,
    muted: options.muted ?? false,
    autoSpeak: options.autoSpeak ?? false,
    hearUrl: options.hearUrl ?? HEAR_URL,
  };
  const storeSet = vi.fn<(patch: Partial<VoiceSettings>) => void>((patch) => {
    settings = { ...settings, ...patch };
  });

  const canRecord = vi.fn<SessionDeps['canRecord']>(() => true);
  const recordUntilStopped = vi.fn<SessionDeps['recordUntilStopped']>((onLevel) => {
    const rec = newRecording(onLevel);
    rec.stop.mockImplementation(() => Promise.resolve(nextClip));
    recs.push(rec);
    return Promise.resolve({ stop: rec.stop, cancel: rec.cancel } as Recording);
  });
  const hearHealth = vi.fn<SessionDeps['hearHealth']>(async (): Promise<HearHealth | null> => ({
    ok: true,
  }));
  const hear = vi.fn<SessionDeps['hear']>(async () => 'Hello there.');
  const sendPrompt = vi.fn<SessionDeps['sendPrompt']>(() => true);
  const speakNow = vi.fn<SessionDeps['speakNow']>(async () => {
    speaking = true;
  });
  const stopSpeaking = vi.fn<SessionDeps['stopSpeaking']>(() => {
    speaking = false;
  });
  const isSpeaking = vi.fn<SessionDeps['isSpeaking']>(() => speaking);
  const activeThread = vi.fn<SessionDeps['activeThread']>(() => THREAD);

  const store: SessionStore = { get: () => settings, set: storeSet };
  setSessionDeps({
    canRecord,
    recordUntilStopped,
    hearHealth,
    hear,
    sendPrompt,
    speakNow,
    stopSpeaking,
    isSpeaking,
    store,
  });
  if (options.withThread === false) {
    setSessionThreadSource(null);
  } else {
    setSessionThreadSource({ activeThread, transcripts: transcripts.cache });
  }

  const at = (index: number): FakeRecording => {
    const rec = recs[index];
    if (!rec) throw new Error(`no recorder at index ${index} (have ${recs.length})`);
    return rec;
  };

  return {
    deps: {
      canRecord,
      recordUntilStopped,
      hearHealth,
      hear,
      sendPrompt,
      speakNow,
      stopSpeaking,
      isSpeaking,
      activeThread,
    },
    storeSet,
    settings: () => settings,
    transcripts,
    recs,
    last: () => at(recs.length - 1),
    at,
    level: (value) => at(recs.length - 1).level(value),
    setClip: (clip) => {
      nextClip = clip;
    },
    setSpeaking: (value) => {
      speaking = value;
    },
  };
}

/** Starts a session and lets it reach its first listening recorder. */
async function startListening(): Promise<void> {
  startSession();
  await flush();
}

/** Speaks a level above speech, then falls silent for SILENCE_MS; the clip is produced. */
async function speakThenSilence(h: Harness): Promise<void> {
  h.level(SPEECH_LEVEL + 0.25);
  h.level(0);
  await vi.advanceTimersByTimeAsync(SILENCE_MS);
  await flush();
}

/** Runs one full spoken turn up to `thinking` with the prompt sent and the reply awaited. */
async function turnToThinking(h: Harness): Promise<void> {
  await startListening();
  await speakThenSilence(h);
}

/** Emits the reply in the thread and lets the session start speaking it. */
async function reply(h: Harness, text: string, id = 'reply-2'): Promise<void> {
  h.transcripts.emit(item({ id, text }));
  await flush();
}

/** Lets the speaker finish and the session settle back into listening. */
async function finishSpeaking(h: Harness): Promise<void> {
  h.setSpeaking(false);
  await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
  await flush();
}

/** Everything a test needs to tear down: stop the session, restore timers and defaults. */
afterEach(() => {
  stopSession();
  setSessionDeps(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the happy loop: listen, hear, send, speak, listen again', () => {
  it('walks off -> listening -> hearing -> thinking -> speaking -> listening -> off', async () => {
    vi.useFakeTimers();
    const h = setup();
    const seen: SessionState[] = [];
    const off = subscribeSession(() => seen.push(sessionState()));

    expect(sessionState()).toBe('off');
    startSession();
    expect(sessionState()).toBe('listening');
    await flush();

    // The mic is open: the recorder was asked for and the ear checked first.
    expect(h.deps.canRecord).toHaveBeenCalledTimes(1);
    expect(h.deps.hearHealth).toHaveBeenCalledWith(HEAR_URL);
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(1);

    await speakThenSilence(h);

    // The clip went to the ear at the store's hear URL; the prompt was sent.
    expect(h.at(0).stop).toHaveBeenCalledTimes(1);
    expect(h.deps.hear).toHaveBeenCalledWith(HEAR_URL, WAV);
    expect(h.deps.sendPrompt).toHaveBeenCalledWith('Hello there.');
    expect(sessionState()).toBe('thinking');
    // Nothing is spoken while waiting: the reply has not arrived.
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    expect(h.transcripts.count()).toBe(1);

    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');
    expect(h.deps.speakNow).toHaveBeenCalledWith('Hi yourself.');
    // A second recorder, the barge-in monitor, opened for the spoken reply.
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(2);

    await finishSpeaking(h);
    expect(sessionState()).toBe('listening');
    // Back to listening: a fresh recorder for the next turn.
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(3);

    stopSession();
    expect(sessionState()).toBe('off');
    expect(h.at(2).cancel).toHaveBeenCalledTimes(1);
    expect(h.deps.stopSpeaking).toHaveBeenCalledTimes(1);

    expect(seen).toEqual(['listening', 'hearing', 'thinking', 'speaking', 'listening', 'off']);
    off();
    stopSession();
    expect(seen).toHaveLength(6);
  });

  it('keeps polling isSpeaking until the reply finishes', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');

    // speakNow set speaking true; two polls still hear it playing.
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    expect(h.deps.isSpeaking).toHaveBeenCalledTimes(2);
    expect(sessionState()).toBe('speaking');

    await finishSpeaking(h);
    expect(h.deps.isSpeaking).toHaveBeenCalledTimes(3);
    expect(sessionState()).toBe('listening');
  });

  it('does not set autoSpeak: the session speaks the reply itself', async () => {
    vi.useFakeTimers();
    const h = setup({ autoSpeak: false });
    await turnToThinking(h);
    expect(h.storeSet).not.toHaveBeenCalled();
    expect(h.settings().autoSpeak).toBe(false);
    expect(sessionState()).toBe('thinking');
  });

  it('unmutes the microphone when it was muted, and leaves autoSpeak alone', async () => {
    vi.useFakeTimers();
    const h = setup({ muted: true, autoSpeak: true });
    await startListening();
    expect(h.storeSet).toHaveBeenCalledTimes(1);
    expect(h.storeSet).toHaveBeenCalledWith({ muted: false });
    expect(h.settings().muted).toBe(false);
    expect(h.settings().autoSpeak).toBe(true);
  });

  it('restores the persisted muted setting when the session stops', async () => {
    vi.useFakeTimers();
    const h = setup({ muted: true });
    await startListening();
    expect(h.settings().muted).toBe(false);
    stopSession();
    expect(h.settings().muted).toBe(true);
    expect(h.storeSet).toHaveBeenLastCalledWith({ muted: true });
    // A second stop does not write the setting again.
    const writes = h.storeSet.mock.calls.length;
    stopSession();
    expect(h.storeSet.mock.calls.length).toBe(writes);
  });

  it('restores the persisted muted setting when the session ends on its own', async () => {
    vi.useFakeTimers();
    for (const fail of ['ear-health', 'mic', 'hear'] as const) {
      const h = setup({ muted: true });
      if (fail === 'ear-health') h.deps.hearHealth.mockResolvedValueOnce(null);
      if (fail === 'mic') h.deps.canRecord.mockReturnValue(false);
      if (fail === 'hear') h.deps.hear.mockResolvedValueOnce(null);
      if (fail === 'hear') await turnToThinking(h);
      else await startListening();
      expect(sessionState()).toBe('off');
      expect(h.settings().muted).toBe(true);
      expect(h.storeSet).toHaveBeenLastCalledWith({ muted: true });
      vi.clearAllTimers();
    }
  });

  it('leaves an unmuted setting alone: no store write at start or stop', async () => {
    vi.useFakeTimers();
    const h = setup({ muted: false });
    await startListening();
    stopSession();
    expect(h.storeSet).not.toHaveBeenCalled();
    expect(h.settings().muted).toBe(false);
  });

  it('uses the hear URL from the store and falls back to the default for a non-loopback one', async () => {
    vi.useFakeTimers();
    const custom = setup({ hearUrl: 'http://127.0.0.1:9999' });
    await turnToThinking(custom);
    expect(custom.deps.hearHealth).toHaveBeenCalledWith('http://127.0.0.1:9999');
    expect(custom.deps.hear).toHaveBeenCalledWith('http://127.0.0.1:9999', WAV);
    stopSession();

    const fallback = setup({ hearUrl: 'http://example.com' });
    await turnToThinking(fallback);
    expect(fallback.deps.hearHealth).toHaveBeenCalledWith(HEAR_URL);
    expect(fallback.deps.hear).toHaveBeenCalledWith(HEAR_URL, WAV);
  });
});

describe('the microphone turn', () => {
  it('does not stop on silence before anyone has spoken', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    for (let i = 0; i < 20; i += 1) h.level(0);
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 3);
    expect(h.at(0).stop).not.toHaveBeenCalled();
    expect(sessionState()).toBe('listening');
  });

  it('needs a level above SPEECH_LEVEL to arm the silence timer', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    h.level(SPEECH_LEVEL - 0.01);
    h.level(0);
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2);
    expect(h.at(0).stop).not.toHaveBeenCalled();
    expect(sessionState()).toBe('listening');
  });

  it('a brief pause above SILENCE_LEVEL is a breath, not the end of the turn', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    h.level(0.3);
    h.level(SILENCE_LEVEL - 0.01);
    await vi.advanceTimersByTimeAsync(SILENCE_MS / 2);
    h.level(SILENCE_LEVEL + 0.02);
    h.level(SILENCE_LEVEL - 0.01);
    await vi.advanceTimersByTimeAsync(SILENCE_MS / 2);
    expect(h.at(0).stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SILENCE_MS / 2);
    expect(h.at(0).stop).toHaveBeenCalledTimes(1);
  });

  it('treats a null, empty or over-long clip as nothing to send', async () => {
    vi.useFakeTimers();
    for (const clip of [
      null,
      { wav: WAV, seconds: 0 },
      { wav: WAV, seconds: MAX_CLIP_SECONDS + 1 },
    ]) {
      const h = setup();
      h.setClip(clip);
      await turnToThinking(h);
      expect(sessionState()).toBe('listening');
      expect(h.deps.hear).not.toHaveBeenCalled();
      expect(h.deps.sendPrompt).not.toHaveBeenCalled();
      // A fresh listening recorder is already open for the next try.
      expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(2);
      stopSession();
      vi.clearAllTimers();
    }
  });

  it('a clip of exactly MAX_CLIP_SECONDS is still heard', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.setClip({ wav: WAV, seconds: MAX_CLIP_SECONDS });
    await turnToThinking(h);
    expect(h.deps.hear).toHaveBeenCalledTimes(1);
    expect(sessionState()).toBe('thinking');
  });
});

describe('what the ear and the sender answer', () => {
  it('an empty transcript sends nothing and listens again', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hear.mockResolvedValueOnce('   ');
    await turnToThinking(h);
    expect(h.deps.sendPrompt).not.toHaveBeenCalled();
    expect(sessionState()).toBe('listening');
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(2);
  });

  it('trims the transcript before sending it', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hear.mockResolvedValueOnce('  Hello there.  ');
    await turnToThinking(h);
    expect(h.deps.sendPrompt).toHaveBeenCalledWith('Hello there.');
  });

  it('a null transcript (ear not running) ends the session with error ear', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hear.mockResolvedValueOnce(null);
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe<SessionError | null>('ear');
    expect(h.deps.sendPrompt).not.toHaveBeenCalled();
    expect(h.deps.stopSpeaking).toHaveBeenCalled();
  });

  it('a sendPrompt that returns false ends the session with error send', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.sendPrompt.mockReturnValueOnce(false);
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('send');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('waits for an async sendPrompt to accept the prompt before awaiting the reply', async () => {
    vi.useFakeTimers();
    const h = setup();
    const accepted = deferred<boolean>();
    h.deps.sendPrompt.mockReturnValueOnce(accepted.promise);
    await turnToThinking(h);
    expect(h.deps.sendPrompt).toHaveBeenCalledWith('Hello there.');
    expect(sessionState()).toBe('thinking');
    // Nothing is subscribed for the reply until the outbox has the prompt.
    expect(h.transcripts.count()).toBe(0);

    accepted.resolve(true);
    await flush();
    expect(h.transcripts.count()).toBe(1);
    await reply(h, 'Hi yourself.');
    expect(h.deps.speakNow).toHaveBeenCalledWith('Hi yourself.');
  });

  it('an async sendPrompt that resolves false ends the session with error send', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.sendPrompt.mockResolvedValueOnce(false);
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('send');
    expect(h.transcripts.count()).toBe(0);
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('a rejected sendPrompt is a send error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.sendPrompt.mockRejectedValueOnce(new Error('compose_send failed'));
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('send');
    expect(h.transcripts.count()).toBe(0);
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('a stop while the send is pending never waits for a reply or speaks', async () => {
    vi.useFakeTimers();
    const h = setup();
    const accepted = deferred<boolean>();
    h.deps.sendPrompt.mockReturnValueOnce(accepted.promise);
    await turnToThinking(h);
    expect(sessionState()).toBe('thinking');

    stopSession();
    expect(sessionState()).toBe('off');
    accepted.resolve(true);
    await flush();
    expect(h.transcripts.count()).toBe(0);
    await reply(h, 'Hi yourself.');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    expect(sessionState()).toBe('off');
  });

  it('startSession clears the previous error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hear.mockResolvedValueOnce(null);
    await turnToThinking(h);
    expect(sessionError()).toBe('ear');
    stopSession();
    expect(sessionError()).toBe('ear');
    await startListening();
    expect(sessionError()).toBeNull();
    expect(sessionState()).toBe('listening');
  });

  it('refuses to start without a microphone: error mic, nothing recorded', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.canRecord.mockReturnValue(false);
    await startListening();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('mic');
    expect(h.deps.recordUntilStopped).not.toHaveBeenCalled();
    expect(h.deps.hearHealth).not.toHaveBeenCalled();
  });

  it('refuses to start when the ear is not healthy: error ear, nothing recorded', async () => {
    vi.useFakeTimers();
    for (const health of [null, { ok: false }] as (HearHealth | null)[]) {
      const h = setup();
      h.deps.hearHealth.mockResolvedValueOnce(health);
      await startListening();
      expect(sessionState()).toBe('off');
      expect(sessionError()).toBe('ear');
      expect(h.deps.recordUntilStopped).not.toHaveBeenCalled();
      vi.clearAllTimers();
    }
  });

  it('gives up with error mic when the recorder never reports a level', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MIC_WAIT_MS - 100);
    expect(sessionState()).toBe('listening');
    await vi.advanceTimersByTimeAsync(100);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('mic');
    expect(h.at(0).cancel).toHaveBeenCalledTimes(1);
  });

  it('a level before the handle resolves keeps the microphone watchdog quiet', async () => {
    vi.useFakeTimers();
    const h = setup();
    const pending = deferred<Recording>();
    h.deps.recordUntilStopped.mockReturnValueOnce(pending.promise);
    startSession();
    await flush();
    // The recorder's callback is only reachable through the mock call itself.
    const onLevel = h.deps.recordUntilStopped.mock.calls[0]?.[0];
    expect(onLevel).toBeTypeOf('function');
    onLevel?.(0);
    const stop = vi.fn(async (): Promise<Clip | null> => CLIP);
    pending.resolve({ stop, cancel: vi.fn() });
    await flush();
    await vi.advanceTimersByTimeAsync(MIC_WAIT_MS * 2);
    expect(sessionState()).toBe('listening');
    expect(sessionError()).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('waiting for the reply', () => {
  it('speaks only the next finished assistant reply, not what the thread already held', async () => {
    vi.useFakeTimers();
    const h = setup();
    const old = item({ id: 'reply-1', text: 'An older reply.' });
    h.transcripts.emit(old);
    await turnToThinking(h);

    // The old reply is already in the thread: nothing is spoken.
    expect(sessionState()).toBe('thinking');
    expect(h.deps.speakNow).not.toHaveBeenCalled();

    await reply(h, 'Hi yourself.', 'reply-2');
    expect(h.deps.speakNow).toHaveBeenCalledTimes(1);
    expect(h.deps.speakNow).toHaveBeenCalledWith('Hi yourself.');
  });

  it('takes its baseline from the first loaded snapshot: an old reply under an unloaded cache is not spoken', async () => {
    vi.useFakeTimers();
    const transcripts = fakeTranscripts();
    transcripts.setLoaded(false);
    const h = setup({ transcripts });
    await turnToThinking(h);
    expect(sessionState()).toBe('thinking');
    expect(h.transcripts.count()).toBe(1);

    // The thread's first page lands, holding a reply from before the session.
    transcripts.emit(item({ id: 'reply-1', text: 'An older reply.' }));
    transcripts.setLoaded(true);
    await flush();
    expect(sessionState()).toBe('thinking');
    expect(h.deps.speakNow).not.toHaveBeenCalled();

    // Only a reply finishing after that is the answer.
    await reply(h, 'Hi yourself.', 'reply-2');
    expect(h.deps.speakNow).toHaveBeenCalledTimes(1);
    expect(h.deps.speakNow).toHaveBeenCalledWith('Hi yourself.');
  });

  it('ignores running, background, user and empty items until a complete reply lands', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);

    h.transcripts.emit(item({ id: 'reply-2', text: 'Still going...', state: 'running' }));
    await flush();
    expect(sessionState()).toBe('thinking');

    h.transcripts.emit(item({ id: 'reply-3', text: 'Notice.', display: 'background' }));
    await flush();
    expect(sessionState()).toBe('thinking');

    h.transcripts.emit(item({ id: 'user-1', text: 'Hello there.', kind: 'user' }));
    h.transcripts.emit(item({ id: 'reply-4', text: '   ' }));
    await flush();
    expect(sessionState()).toBe('thinking');
    expect(h.deps.speakNow).not.toHaveBeenCalled();

    h.transcripts.emit(item({ id: 'reply-2', text: 'Hi yourself.', state: 'complete' }));
    await flush();
    expect(sessionState()).toBe('speaking');
    expect(h.deps.speakNow).toHaveBeenCalledWith('Hi yourself.');
  });

  it('times out after REPLY_TIMEOUT_MS and listens again, unsubscribed', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    expect(h.transcripts.count()).toBe(1);

    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS - 10);
    expect(sessionState()).toBe('thinking');
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(sessionState()).toBe('listening');
    expect(h.transcripts.count()).toBe(0);
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    // A later reply to that thread is not spoken.
    await reply(h, 'Too late.');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('without a thread source the session only dictates: sends, then listens again', async () => {
    vi.useFakeTimers();
    const h = setup({ withThread: false });
    await turnToThinking(h);
    expect(h.deps.sendPrompt).toHaveBeenCalledWith('Hello there.');
    expect(sessionState()).toBe('listening');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(2);
  });

  it('setSessionThreadSource(null) forgets the source', async () => {
    vi.useFakeTimers();
    const h = setup();
    setSessionThreadSource(null);
    await turnToThinking(h);
    expect(sessionState()).toBe('listening');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('a transcript cache that throws is treated as no reply: back to listening', async () => {
    vi.useFakeTimers();
    const transcripts = fakeTranscripts();
    const h = setup({ transcripts });
    vi.spyOn(transcripts.cache, 'subscribe').mockImplementation(() => {
      throw new Error('cache is gone');
    });
    await turnToThinking(h);
    expect(sessionState()).toBe('listening');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });
});

describe('speaking the reply', () => {
  it('barge-in: a level above BARGE_LEVEL while speaking stops the reply', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');

    // A quieter sound while speaking does not interrupt.
    h.at(1).level(BARGE_LEVEL - 0.03);
    expect(h.deps.stopSpeaking).not.toHaveBeenCalled();
    expect(sessionState()).toBe('speaking');

    h.at(1).level(BARGE_LEVEL + 0.2);
    expect(h.deps.stopSpeaking).toHaveBeenCalledTimes(1);

    // The poll sees the reply has stopped and the session listens again.
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    await flush();
    expect(sessionState()).toBe('listening');
    // The barge-in monitor is let go once the reply is done.
    expect(h.at(1).cancel).toHaveBeenCalledTimes(1);
  });

  it('a level on the listening recorder while speaking is ignored', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    await reply(h, 'Hi yourself.');
    // The first recorder belongs to the listening turn that already ended.
    h.at(0).level(0.5);
    expect(h.deps.stopSpeaking).not.toHaveBeenCalled();
    expect(sessionState()).toBe('speaking');
  });

  it('gives up after SPEAK_TIMEOUT_MS: stops the voice and listens again', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.speakNow.mockImplementationOnce(async () => undefined);
    h.setSpeaking(true);
    await turnToThinking(h);
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');

    await vi.advanceTimersByTimeAsync(SPEAK_TIMEOUT_MS - SPEAK_POLL_MS);
    expect(sessionState()).toBe('speaking');
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    await flush();
    expect(h.deps.stopSpeaking).toHaveBeenCalled();
    expect(sessionState()).toBe('listening');
  });

  it('a speakNow that throws does not end the session', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    h.deps.speakNow.mockImplementationOnce(() => {
      throw new Error('voice service is down');
    });
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');
    // isSpeaking is false (nothing started): the first poll ends it.
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    await flush();
    expect(sessionState()).toBe('listening');
    expect(sessionError()).toBeNull();
  });

  it('a speakNow that rejects does not end the session', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    h.deps.speakNow.mockRejectedValueOnce(new Error('voice service is down'));
    await reply(h, 'Hi yourself.');
    await finishSpeaking(h);
    expect(sessionState()).toBe('listening');
    expect(sessionError()).toBeNull();
  });
});

describe('stopSession', () => {
  it('stops a listening turn: cancels the recorder and lands on off', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    stopSession();
    expect(sessionState()).toBe('off');
    expect(h.at(0).cancel).toHaveBeenCalledTimes(1);
    expect(h.deps.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(sessionError()).toBeNull();
  });

  it('stops during the ear call: the late transcript is never sent', async () => {
    vi.useFakeTimers();
    const h = setup();
    const pending = deferred<string | null>();
    h.deps.hear.mockImplementationOnce(() => pending.promise);
    await turnToThinking(h);
    expect(sessionState()).toBe('hearing');
    expect(h.deps.hear).toHaveBeenCalledTimes(1);

    stopSession();
    expect(sessionState()).toBe('off');

    pending.resolve('Hello there.');
    await flush();
    expect(h.deps.sendPrompt).not.toHaveBeenCalled();
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    expect(sessionState()).toBe('off');
  });

  it('stops while waiting for the reply: unsubscribes and never speaks it', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    expect(sessionState()).toBe('thinking');
    expect(h.transcripts.count()).toBe(1);

    stopSession();
    expect(sessionState()).toBe('off');
    expect(h.transcripts.count()).toBe(0);

    await reply(h, 'Hi yourself.');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
    expect(sessionState()).toBe('off');
  });

  it('stops while speaking: silences the voice and lets go of the barge-in mic', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');
    const polls = h.deps.isSpeaking.mock.calls.length;

    stopSession();
    expect(sessionState()).toBe('off');
    expect(h.deps.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(h.at(1).cancel).toHaveBeenCalledTimes(1);

    // No poll survives the stop.
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS * 4);
    expect(h.deps.isSpeaking.mock.calls.length).toBe(polls);
    expect(sessionState()).toBe('off');
  });

  it('cancels a barge-in recorder whose handle resolves only after the stop', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    const late = deferred<Recording>();
    h.deps.recordUntilStopped.mockReturnValueOnce(late.promise);
    await reply(h, 'Hi yourself.');
    expect(sessionState()).toBe('speaking');
    stopSession();
    expect(sessionState()).toBe('off');

    const cancel = vi.fn();
    late.resolve({ stop: vi.fn(async () => null), cancel });
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when off and never throws', async () => {
    vi.useFakeTimers();
    const h = setup();
    expect(() => stopSession()).not.toThrow();
    expect(sessionState()).toBe('off');
    expect(h.deps.stopSpeaking).not.toHaveBeenCalled();
    expect(h.deps.recordUntilStopped).not.toHaveBeenCalled();
  });

  it('stopSession is idempotent', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    stopSession();
    stopSession();
    expect(h.at(0).cancel).toHaveBeenCalledTimes(1);
    expect(h.deps.stopSpeaking).toHaveBeenCalledTimes(1);
  });
});

describe('startSession guards', () => {
  it('does nothing when a session is already running', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    startSession();
    await flush();
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(1);
    expect(h.deps.canRecord).toHaveBeenCalledTimes(1);
    expect(sessionState()).toBe('listening');
  });

  it('can start again after stopSession', async () => {
    vi.useFakeTimers();
    const h = setup();
    await startListening();
    stopSession();
    await startListening();
    expect(sessionState()).toBe('listening');
    expect(h.deps.recordUntilStopped).toHaveBeenCalledTimes(2);
  });

  it('nothing throws out of it even when every dependency throws', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.canRecord.mockImplementation(() => {
      throw new Error('no navigator');
    });
    expect(() => startSession()).not.toThrow();
    await flush();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('mic');
  });
});

describe('the auto-speak suppression', () => {
  it('holds auto-speak off while the session runs and lifts it when the session stops', async () => {
    vi.useFakeTimers();
    setup();
    const suppress = vi.mocked(voiceSpeak.suppressAutoSpeak);
    suppress.mockClear();
    await startListening();
    expect(suppress.mock.calls).toEqual([[true]]);

    suppress.mockClear();
    stopSession();
    expect(suppress.mock.calls).toEqual([[false]]);
  });

  it('lifts the suppression when the session ends on its own', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hearHealth.mockResolvedValueOnce(null);
    const suppress = vi.mocked(voiceSpeak.suppressAutoSpeak);
    suppress.mockClear();
    await startListening();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('ear');
    expect(suppress.mock.calls).toEqual([[true], [false]]);
  });
});

describe('unexpected failures stay inside the session', () => {
  it('a throwing hearHealth is an ear error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hearHealth.mockRejectedValueOnce(new Error('boom'));
    await startListening();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('ear');
  });

  it('a rejecting hear is an ear error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.hear.mockRejectedValueOnce(new Error('boom'));
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('ear');
  });

  it('a rejecting recorder is a mic error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.recordUntilStopped.mockRejectedValueOnce(new Error('microphone refused'));
    await startListening();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('mic');
  });

  it('a throwing recorder is a mic error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.recordUntilStopped.mockImplementationOnce(() => {
      throw new Error('microphone refused');
    });
    await startListening();
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('mic');
  });

  it('a throwing sendPrompt is a send error', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.sendPrompt.mockImplementationOnce(() => {
      throw new Error('outbox is gone');
    });
    await turnToThinking(h);
    expect(sessionState()).toBe('off');
    expect(sessionError()).toBe('send');
  });

  it('a throwing activeThread falls back to dictation mode', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.deps.activeThread.mockImplementation(() => {
      throw new Error('no selection');
    });
    await turnToThinking(h);
    expect(h.deps.sendPrompt).toHaveBeenCalledWith('Hello there.');
    expect(sessionState()).toBe('listening');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });

  it('a throwing isSpeaking counts as not speaking', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    h.deps.isSpeaking.mockImplementation(() => {
      throw new Error('player is gone');
    });
    await reply(h, 'Hi yourself.');
    await vi.advanceTimersByTimeAsync(SPEAK_POLL_MS);
    await flush();
    expect(sessionState()).toBe('listening');
  });

  it('a stopSpeaking that throws on barge-in does not end the session', async () => {
    vi.useFakeTimers();
    const h = setup();
    await turnToThinking(h);
    h.deps.stopSpeaking.mockImplementation(() => {
      throw new Error('nothing to stop');
    });
    await reply(h, 'Hi yourself.');
    h.at(1).level(BARGE_LEVEL + 0.2);
    await finishSpeaking(h);
    expect(sessionState()).toBe('listening');
  });

  it('a throwing subscriber does not stop the session or other subscribers', async () => {
    vi.useFakeTimers();
    const h = setup();
    const seen: SessionState[] = [];
    const offBad = subscribeSession(() => {
      throw new Error('bad listener');
    });
    const offGood = subscribeSession(() => seen.push(sessionState()));
    await startListening();
    expect(sessionState()).toBe('listening');
    expect(seen).toEqual(['listening']);
    h.deps.recordUntilStopped.mockClear();
    stopSession();
    expect(sessionState()).toBe('off');
    expect(seen).toEqual(['listening', 'off']);
    offBad();
    offGood();
  });

  it('a transcript cache that throws on get is treated as no reply', async () => {
    vi.useFakeTimers();
    const transcripts = fakeTranscripts();
    const h = setup({ transcripts });
    const original = transcripts.cache.get;
    vi.spyOn(transcripts.cache, 'get').mockImplementation((id: string) => {
      if (sessionState() === 'thinking') throw new Error('cache is gone');
      return original(id);
    });
    await turnToThinking(h);
    expect(sessionState()).toBe('listening');
    expect(h.deps.speakNow).not.toHaveBeenCalled();
  });
});
