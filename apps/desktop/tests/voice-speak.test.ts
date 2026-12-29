// @vitest-environment jsdom
// The autospeak layer: what of a reply is said, the one player that says it,
// and the follower that speaks each reply finishing in the active thread.
// `fetch`, `Audio` and object URLs are stubs, so the voice service on
// 127.0.0.1:7891 is never contacted and nothing is played; voiceState reads
// localStorage when it is first imported, so each test loads fresh copies of
// the modules after clearing storage, the way a newly opened window reads it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptCache, TranscriptState } from '../src/transcripts';
import type { Item } from '../src/types';

/** Four bytes standing in for the WAV the service returns from /say. */
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

/** A stand-in for a response from the loopback voice service. */
function reply(ok: boolean) {
  return {
    ok,
    json: async () => ({}),
    arrayBuffer: async () => WAV.slice(0),
  };
}

type Fetch = (url: string, init?: RequestInit) => Promise<ReturnType<typeof reply>>;

function stubFetch(handler: Fetch) {
  const fetch = vi.fn<Fetch>(handler);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** A stand-in for the window's Audio: records what it was handed and how it was driven. */
class FakeAudio {
  static made: FakeAudio[] = [];
  src: string;
  play = vi.fn(async () => {});
  pause = vi.fn();
  private listeners = new Map<string, Set<() => void>>();
  constructor(src?: string) {
    this.src = src ?? '';
    FakeAudio.made.push(this);
  }
  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  /** Fires what the player listens for, as the finished media would. */
  end() {
    for (const listener of this.listeners.get('ended') ?? []) listener();
  }
}

let created: string[];
let revoked: string[];

function stubObjectUrls() {
  created = [];
  revoked = [];
  let next = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:river-pilot/${++next}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
}

function item(id: string, patch: Partial<Item> = {}): Item {
  return {
    id,
    seq: 1,
    threadId: 't1',
    kind: 'assistant',
    state: 'complete',
    text: `Reply ${id}`,
    ...patch,
  };
}

/** The part of the transcript cache `followReplies` reads, driven by a test. */
function fakeTranscript(initial: Partial<TranscriptState> = {}) {
  let current: TranscriptState = {
    items: [],
    loaded: true,
    loading: false,
    before: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const watch: Pick<TranscriptCache, 'get' | 'subscribe'> = {
    get: () => current,
    subscribe: (_threadId, listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    watch,
    /** Changes the transcript and tells its subscribers, as the cache does. */
    show(patch: Partial<TranscriptState>) {
      current = { ...current, ...patch };
      for (const listener of listeners) listener();
    },
    listeners: () => listeners.size,
  };
}

/** The text /say was asked to speak by `fetch`'s latest call. */
function said(fetch: ReturnType<typeof stubFetch>): unknown {
  return JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body));
}

let state: typeof import('../src/voiceState');
let voice: typeof import('../src/voiceSpeak');

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  FakeAudio.made = [];
  stubObjectUrls();
  vi.stubGlobal('Audio', FakeAudio);
  state = await import('../src/voiceState');
  voice = await import('../src/voiceSpeak');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('speakText', () => {
  it('says a short reply whole, with white space read as one space', () => {
    expect(voice.speakText('  Hello.  I am\nhere.  ')).toBe('Hello. I am here.');
    expect(voice.speakText('')).toBe('');
    expect(voice.speakText('   \n ')).toBe('');
  });

  it('keeps complete sentences up to the limit', () => {
    const text = 'First sentence here. Second sentence follows. Third sentence is too long to say.';
    expect(voice.speakText(text, 45)).toBe('First sentence here. Second sentence follows.');
    expect(voice.speakText(text, 50)).toBe('First sentence here. Second sentence follows.');
  });

  it('counts a terminator at the very limit as a complete sentence', () => {
    const text = 'Exactly ten. And more text to push past the limit.';
    expect(voice.speakText(text, 12)).toBe('Exactly ten.');
  });

  it('keeps a closing quote with its sentence', () => {
    expect(voice.speakText('He said "stop!" Then he kept walking on and on.', 20)).toBe(
      'He said "stop!"',
    );
  });

  it('does not end a sentence on a decimal point', () => {
    expect(voice.speakText('Pi is 3.14 and more words follow here.', 20)).toBe(
      'Pi is 3.14 and more',
    );
  });

  it('cuts a first sentence longer than the limit at the limit', () => {
    const long = `${'word '.repeat(40)}end.`;
    const cut = voice.speakText(long, 20);
    expect(long.startsWith(cut)).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(20);
    expect(cut).toBe('word word word word');
    expect(voice.speakText('x'.repeat(700))).toHaveLength(600);
    expect(voice.SPEAK_LIMIT).toBe(600);
  });
});

describe('lastFinishedReply', () => {
  it('picks the newest finished assistant reply, never a user message or running prose', () => {
    const items = [
      item('a', { seq: 1, text: 'First.' }),
      item('b', { seq: 2, kind: 'user', text: 'Question.' }),
      item('c', { seq: 3, state: 'running', text: 'Half said.' }),
      item('d', { seq: 4, text: 'Last.' }),
      item('e', { seq: 5, display: 'background', text: 'An aside.' }),
      item('f', { seq: 6, text: '   ' }),
    ];
    expect(voice.lastFinishedReply(items)?.id).toBe('d');
    expect(voice.lastFinishedReply([])).toBeUndefined();
  });
});

describe('shouldSpeak', () => {
  it('asks for autoSpeak on, the mic not muted and a loopback url', () => {
    const base = state.VOICE_DEFAULTS;
    expect(voice.shouldSpeak({ ...base, autoSpeak: true, muted: false })).toBe(true);
    expect(
      voice.shouldSpeak({ ...base, autoSpeak: true, muted: false, url: 'http://localhost:7891' }),
    ).toBe(true);
    expect(voice.shouldSpeak({ ...base, autoSpeak: false, muted: false })).toBe(false);
    expect(voice.shouldSpeak({ ...base, autoSpeak: true, muted: true })).toBe(false);
    expect(
      voice.shouldSpeak({
        ...base,
        autoSpeak: true,
        muted: false,
        url: 'https://example.com:7891',
      }),
    ).toBe(false);
    expect(
      voice.shouldSpeak({ ...base, autoSpeak: true, muted: false, url: 'http://10.0.0.5:7891' }),
    ).toBe(false);
  });
});

describe('speak', () => {
  it('asks nothing and plays nothing while autoSpeak is off or the mic is muted', async () => {
    const fetch = stubFetch(async () => reply(true));
    await voice.speak('Hello.');
    expect(fetch).not.toHaveBeenCalled();

    state.voiceStore.set({ autoSpeak: true }); // muted by default
    await voice.speak('Hello.');
    expect(fetch).not.toHaveBeenCalled();

    state.voiceStore.set({ autoSpeak: false, muted: false });
    await voice.speak('Hello.');
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('does not send a reply to a URL that is not loopback', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false, url: 'http://example.com:7891' });
    const fetch = stubFetch(async () => reply(true));
    await voice.speak('Hello.');
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('sends what it will say to /say and plays the WAV it gets back', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    await voice.speak('First sentence here.  Second sentence follows.');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7891/say');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(said(fetch)).toEqual({ text: 'First sentence here. Second sentence follows.' });

    expect(FakeAudio.made).toHaveLength(1);
    const audio = FakeAudio.made[0];
    expect(audio.src).toBe(created[0]);
    expect(audio.play).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0];
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('audio/wav');
    expect((blob as Blob).size).toBe(4);
  });

  it('sends only the first 600 characters of a long reply', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    await voice.speak('x'.repeat(700));
    expect((said(fetch) as { text: string }).text).toHaveLength(600);
  });

  it('waits the clone budget for a reply only when the mouth is the clone', async () => {
    expect(voice.CLONE_WAIT_MS).toBe(600_000);
    expect(voice.sayWaitMs({ mouth: 'piper' })).toBeUndefined();
    expect(voice.sayWaitMs({ mouth: 'chatterbox' })).toBe(voice.CLONE_WAIT_MS);

    vi.useFakeTimers();
    try {
      state.voiceStore.set({ autoSpeak: true, muted: false, mouth: 'chatterbox' });
      let signal: AbortSignal | undefined;
      stubFetch(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const speaking = voice.speak('Slow clone reply.');
      expect(signal?.aborted).toBe(false);
      // A Piper reply gives up after 30 s; a clone line is still being made then.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(570_000);
      expect(signal?.aborted).toBe(true);
      await speaking;
      expect(FakeAudio.made).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the reply playing before the next one starts', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('First reply.');
    await voice.speak('Second reply.');
    expect(FakeAudio.made).toHaveLength(2);
    const [first, second] = FakeAudio.made;
    expect(first.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    expect(second.src).toBe(created[1]);
    expect(second.play).toHaveBeenCalledTimes(1);
    expect(first.pause.mock.invocationCallOrder[0]).toBeLessThan(
      second.play.mock.invocationCallOrder[0],
    );
  });

  it('lets go of the blob once the reply has played to its end', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('All done.');
    FakeAudio.made[0].end();
    expect(FakeAudio.made[0].pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
  });

  it('stopSpeaking stops the player and revokes its URL', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('Playing now.');
    const audio = FakeAudio.made[0];
    expect(audio.pause).not.toHaveBeenCalled();
    voice.stopSpeaking();
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    // A second stop lets go of nothing more, and the old player's end is ignored.
    voice.stopSpeaking();
    audio.end();
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);

    // What is said after a stop plays as usual.
    await voice.speak('After the stop.');
    expect(FakeAudio.made).toHaveLength(2);
    expect(FakeAudio.made[1].src).toBe(created[1]);
    expect(FakeAudio.made[1].play).toHaveBeenCalledTimes(1);
  });

  it('a newer speak() stops the older one still playing', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('Older reply.');
    const older = FakeAudio.made[0];
    expect(older.pause).not.toHaveBeenCalled();
    await voice.speak('Newer reply.');
    expect(older.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    expect(created).toHaveLength(2);
    const newer = FakeAudio.made[1];
    expect(newer.src).toBe(created[1]);
    expect(newer.play).toHaveBeenCalledTimes(1);
    expect(newer.pause).not.toHaveBeenCalled();
  });

  it('stopSpeaking silences the reply playing and drops one still being fetched', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('Hello.');
    voice.stopSpeaking();
    expect(FakeAudio.made[0].pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);

    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const late = voice.speak('Late reply.');
    voice.stopSpeaking();
    answer(reply(true));
    await late;
    expect(FakeAudio.made).toHaveLength(1);
  });

  it('stopSpeaking aborts the /say still being made, so the service is freed', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    let signal: AbortSignal | undefined;
    stubFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const speaking = voice.speak('Being made.');
    expect(signal?.aborted).toBe(false);
    voice.stopSpeaking();
    expect(signal?.aborted).toBe(true);
    await speaking;
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('says nothing when the service is away', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(false));
    await voice.speak('Hello.');
    expect(FakeAudio.made).toHaveLength(0);

    stubFetch(async () => {
      throw new TypeError('connection refused');
    });
    await voice.speak('Hello.');
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('says nothing when the mic is muted while the reply is being made', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const speaking = voice.speak('Hello.');
    state.voiceStore.set({ muted: true });
    answer(reply(true));
    await speaking;
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('drops a reply fetched before a newer one', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const answers: ((value: ReturnType<typeof reply>) => void)[] = [];
    stubFetch(() => new Promise((resolve) => answers.push(resolve)));
    const first = voice.speak('First reply.');
    const second = voice.speak('Second reply.');
    answers[1](reply(true));
    await second;
    answers[0](reply(true));
    await first;
    expect(FakeAudio.made).toHaveLength(1);
    expect(said(vi.mocked(fetch))).toEqual({ text: 'Second reply.' });
  });
});

describe('speakNow', () => {
  it('speaks a forced reply while autoSpeak is off and the mic is muted', async () => {
    state.voiceStore.set({ autoSpeak: false, muted: true }); // the defaults
    expect(voice.shouldSpeak(state.voiceStore.get())).toBe(false);
    const fetch = stubFetch(async () => reply(true));
    await voice.speakNow('Say this one.');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7891/say');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(said(fetch)).toEqual({ text: 'Say this one.' });
    expect(FakeAudio.made).toHaveLength(1);
    const audio = FakeAudio.made[0];
    expect(audio.src).toBe(created[0]);
    expect(audio.play).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0];
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('audio/wav');
  });

  it('keeps saying a forced reply when the settings are muted while it is being made', async () => {
    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const speaking = voice.speakNow('Forced reply.');
    state.voiceStore.set({ autoSpeak: false, muted: true });
    answer(reply(true));
    await speaking;
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0].play).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a URL that is not loopback', async () => {
    const fetch = stubFetch(async () => reply(true));
    state.voiceStore.set({ url: 'http://example.com:7891' });
    await voice.speakNow('Hello.');
    state.voiceStore.set({ url: 'http://10.0.0.5:7891' });
    await voice.speakNow('Hello.');
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('says nothing when there is nothing to say', async () => {
    const fetch = stubFetch(async () => reply(true));
    await voice.speakNow('   \n ');
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('speaks only the first 600 characters of a long forced reply', async () => {
    const fetch = stubFetch(async () => reply(true));
    await voice.speakNow('x'.repeat(700));
    expect((said(fetch) as { text: string }).text).toHaveLength(600);
  });

  it('stops the reply playing before the forced one starts', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    await voice.speak('Older automatic reply.');
    await voice.speakNow('Forced reply.');
    expect(FakeAudio.made).toHaveLength(2);
    const [older, forced] = FakeAudio.made;
    expect(older.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    expect(forced.src).toBe(created[1]);
    expect(forced.play).toHaveBeenCalledTimes(1);
    expect(older.pause.mock.invocationCallOrder[0]).toBeLessThan(
      forced.play.mock.invocationCallOrder[0],
    );
    expect(said(fetch)).toEqual({ text: 'Forced reply.' });

    // A newer forced reply stops the older forced one just the same.
    await voice.speakNow('Newer forced reply.');
    expect(FakeAudio.made).toHaveLength(3);
    expect(forced.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0], created[1]]);
    expect(FakeAudio.made[2].src).toBe(created[2]);
    expect(FakeAudio.made[2].play).toHaveBeenCalledTimes(1);
  });

  it('a newer speak() replaces the forced reply', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speakNow('Forced reply.');
    await voice.speak('Automatic reply.');
    expect(FakeAudio.made).toHaveLength(2);
    const [forced, automatic] = FakeAudio.made;
    expect(forced.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    expect(automatic.src).toBe(created[1]);
    expect(automatic.play).toHaveBeenCalledTimes(1);
    expect(automatic.pause).not.toHaveBeenCalled();
  });

  it('stopSpeaking silences the forced reply playing and drops one still being fetched', async () => {
    stubFetch(async () => reply(true));
    await voice.speakNow('Playing forced reply.');
    voice.stopSpeaking();
    expect(FakeAudio.made[0].pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);

    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const late = voice.speakNow('Late forced reply.');
    voice.stopSpeaking();
    answer(reply(true));
    await late;
    expect(FakeAudio.made).toHaveLength(1);
  });

  it('stopSpeaking aborts the /say of a forced reply still being made', async () => {
    let signal: AbortSignal | undefined;
    stubFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const speaking = voice.speakNow('Being made.');
    expect(signal?.aborted).toBe(false);
    voice.stopSpeaking();
    expect(signal?.aborted).toBe(true);
    await speaking;
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('gives a forced reply the clone budget when the mouth is the clone', async () => {
    vi.useFakeTimers();
    try {
      state.voiceStore.set({ mouth: 'chatterbox' }); // autoSpeak off, muted
      let signal: AbortSignal | undefined;
      stubFetch(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const speaking = voice.speakNow('Slow forced reply.');
      expect(signal?.aborted).toBe(false);
      // A Piper reply gives up after 30 s; a clone line is still being made then.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(570_000);
      expect(signal?.aborted).toBe(true);
      await speaking;
      expect(FakeAudio.made).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing and holds no player when the service is away', async () => {
    stubFetch(async () => reply(false));
    await voice.speakNow('Hello.');
    expect(FakeAudio.made).toHaveLength(0);

    stubFetch(async () => {
      throw new TypeError('connection refused');
    });
    await voice.speakNow('Hello.');
    expect(FakeAudio.made).toHaveLength(0);
    expect(voice.isSpeaking()).toBe(false);
  });
});

describe('isSpeaking', () => {
  it('is false when nothing is being said', () => {
    expect(voice.isSpeaking()).toBe(false);
  });

  it('is true while a forced reply is being fetched, then while it plays, then false at its end', async () => {
    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const speaking = voice.speakNow('Hello.');
    expect(voice.isSpeaking()).toBe(true);
    answer(reply(true));
    await speaking;
    expect(voice.isSpeaking()).toBe(true);
    FakeAudio.made[0].end();
    expect(voice.isSpeaking()).toBe(false);
    expect(revoked).toEqual([created[0]]);
  });

  it('is false after stopSpeaking, while playing or while still being fetched', async () => {
    stubFetch(async () => reply(true));
    await voice.speakNow('Playing now.');
    expect(voice.isSpeaking()).toBe(true);
    voice.stopSpeaking();
    expect(voice.isSpeaking()).toBe(false);

    let answer!: (value: ReturnType<typeof reply>) => void;
    stubFetch(() => new Promise((resolve) => (answer = resolve)));
    const late = voice.speakNow('Late reply.');
    expect(voice.isSpeaking()).toBe(true);
    voice.stopSpeaking();
    expect(voice.isSpeaking()).toBe(false);
    answer(reply(true));
    await late;
    expect(voice.isSpeaking()).toBe(false);
  });

  it('is false when the window refuses to play the reply, and the blob is let go', async () => {
    class RefusingAudio extends FakeAudio {
      play = vi.fn(async () => {
        throw new Error('NotAllowedError');
      });
    }
    vi.stubGlobal('Audio', RefusingAudio);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    stubFetch(async () => reply(true));
    await voice.speakNow('Refused.');
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0].src).toBe(created[0]);
    expect(voice.isSpeaking()).toBe(false);
    expect(revoked).toEqual([created[0]]);
    expect(debug).toHaveBeenCalledWith('Voice: could not play the reply', expect.any(Error));
  });

  it('tracks an automatic reply as well as a forced one', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    stubFetch(async () => reply(true));
    await voice.speak('Automatic reply.');
    expect(voice.isSpeaking()).toBe(true);
    voice.stopSpeaking();
    expect(voice.isSpeaking()).toBe(false);
  });
});

describe('suppressAutoSpeak', () => {
  it('silences speak while it is on, and speak says the reply again once lifted', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    voice.suppressAutoSpeak(true);
    await voice.speak('Automatic reply.');
    expect(fetch).not.toHaveBeenCalled();
    expect(voice.isSpeaking()).toBe(false);

    voice.suppressAutoSpeak(false);
    await voice.speak('Automatic reply.');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(said(fetch)).toEqual({ text: 'Automatic reply.' });
  });

  it('drops an automatic reply already being fetched when it turns on', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    let answer: (value: ReturnType<typeof reply>) => void = () => {};
    const pending = new Promise<ReturnType<typeof reply>>((resolve) => {
      answer = resolve;
    });
    const fetch = stubFetch(() => pending);
    const speaking = voice.speak('Automatic reply.');
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);

    voice.suppressAutoSpeak(true);
    answer(reply(true));
    await speaking;
    expect(FakeAudio.made).toHaveLength(0);
    expect(voice.isSpeaking()).toBe(false);
  });

  it('keeps followReplies quiet while on, yet speakNow still sends the reply to /say', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    voice.suppressAutoSpeak(true);
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({ items: [item('a', { seq: 2, text: 'Session reply.' })] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);

    // The session speaks the same reply itself.
    await voice.speakNow('Session reply.');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(said(fetch)).toEqual({ text: 'Session reply.' });
    stop();
    voice.suppressAutoSpeak(false);
  });

  it('after lifting, followReplies says the next reply but not one it passed over', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    voice.suppressAutoSpeak(true);
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    const spokenBySession = item('a', { seq: 2, text: 'Session reply.' });
    thread.show({ items: [spokenBySession] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();

    voice.suppressAutoSpeak(false);
    // The reply the session spoke is remembered, so it is not said again...
    thread.show({ items: [spokenBySession, { ...spokenBySession, rev: 2 }] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();

    // ...while the next reply is said.
    thread.show({ items: [spokenBySession, item('b', { seq: 3, text: 'Next reply.' })] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(said(fetch)).toEqual({ text: 'Next reply.' });
    stop();
  });
});

describe('followReplies', () => {
  const oldReply = item('old', { seq: 1, text: 'Old reply.' });
  const userMessage = item('user', { seq: 2, kind: 'user', text: 'What time is it?' });

  it('never says what the thread already held when following began', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [oldReply, userMessage] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeAudio.made).toHaveLength(0);
    stop();
    expect(thread.listeners()).toBe(0);
  });

  it('says a reply that finishes after following began, once', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [oldReply] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    const fresh = item('new', { seq: 3, text: 'The build is green.' });
    thread.show({ items: [oldReply, fresh] });
    await vi.waitFor(() => expect(FakeAudio.made).toHaveLength(1));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(said(fetch)).toEqual({ text: 'The build is green.' });

    // Another notification about the same reply says nothing more.
    thread.show({ items: [oldReply, { ...fresh, rev: 2 }] });
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    stop();
  });

  it('never says a message the user wrote', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({ items: [item('m', { seq: 2, kind: 'user', text: 'Hello?' })] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    stop();
  });

  it('waits for a running reply to finish, then says it whole', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    const running = item('r', { seq: 2, state: 'running', text: 'The build' });
    thread.show({ items: [running] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    thread.show({ items: [{ ...running, state: 'complete', text: 'The build passed.' }] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(said(fetch)).toEqual({ text: 'The build passed.' });
    stop();
  });

  it('says the newest of replies that finish together', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({
      items: [item('a', { seq: 1, text: 'Earlier.' }), item('b', { seq: 2, text: 'Later.' })],
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(said(fetch)).toEqual({ text: 'Later.' });
    stop();
  });

  it('skips background prose', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({ items: [item('b', { seq: 1, display: 'background', text: 'Thinking aloud.' })] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    stop();
  });

  it('takes the first page that lands for old history', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ loaded: false, items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({ loaded: true, items: [oldReply] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    thread.show({ items: [oldReply, item('new', { seq: 3, text: 'Fresh reply.' })] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(said(fetch)).toEqual({ text: 'Fresh reply.' });
    stop();
  });

  it('says nothing again when a reread brings back a reply it already said', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    const fresh = item('new', { seq: 3, text: 'Fresh reply.' });
    thread.show({ items: [fresh] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    thread.show({ items: [] });
    await Promise.resolve();
    thread.show({ items: [fresh] });
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    stop();
  });

  it('starts a new thread on its own history, not the one it left', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const memory: { current: import('../src/voiceSpeak').ReplyMemory | null } = { current: null };
    const first = fakeTranscript({ items: [] });
    const stopFirst = voice.followReplies('t1', first.watch, memory);
    first.show({ items: [item('a', { seq: 1, text: 'Said in t1.' })] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    stopFirst();

    const second = fakeTranscript({ items: [item('b', { seq: 1, text: 'Old in t2.' })] });
    const stopSecond = voice.followReplies('t2', second.watch, memory);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    second.show({
      items: [
        item('b', { seq: 1, text: 'Old in t2.' }),
        item('c', { seq: 2, text: 'Said in t2.' }),
      ],
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(said(fetch)).toEqual({ text: 'Said in t2.' });
    stopSecond();
  });

  it('stopping unfollows: nothing is said after it', async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    stop();
    thread.show({ items: [item('a', { seq: 1, text: 'Too late.' })] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says nothing while the settings say no, yet remembers the reply', async () => {
    const fetch = stubFetch(async () => reply(true));
    const thread = fakeTranscript({ items: [] });
    const stop = voice.followReplies('t1', thread.watch, { current: null });
    thread.show({ items: [item('a', { seq: 1, text: 'Unspoken.' })] });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();

    state.voiceStore.set({ autoSpeak: true, muted: false });
    thread.show({
      items: [item('a', { seq: 1, text: 'Unspoken.' }), item('b', { seq: 2, text: 'Spoken.' })],
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(said(fetch)).toEqual({ text: 'Spoken.' });
    stop();
  });

  it("starts again on the thread's history after leaving and returning to it", async () => {
    state.voiceStore.set({ autoSpeak: true, muted: false });
    const fetch = stubFetch(async () => reply(true));
    const memory: { current: import('../src/voiceSpeak').ReplyMemory | null } = { current: null };
    const thread = fakeTranscript({ items: [item('a', { seq: 1, text: 'Old reply.' })] });
    const stopFirst = voice.followReplies('t1', thread.watch, memory);
    thread.show({
      items: [item('a', { seq: 1, text: 'Old reply.' }), item('b', { seq: 2, text: 'Said.' })],
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    stopFirst();
    expect(memory.current).toBeNull();

    // One that finished while the thread was off screen is history on return.
    const items = [
      item('a', { seq: 1, text: 'Old reply.' }),
      item('b', { seq: 2, text: 'Said.' }),
      item('c', { seq: 3, text: 'While away.' }),
    ];
    thread.show({ items });
    const stopAgain = voice.followReplies('t1', thread.watch, memory);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);

    thread.show({ items: [...items, item('d', { seq: 4, text: 'After return.' })] });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(said(fetch)).toEqual({ text: 'After return.' });
    stopAgain();
  });
});
