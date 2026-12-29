// @vitest-environment jsdom
// The composer's voice wiring, at module level: dictated speech is appended
// to the draft, a recorded clip is heard at the Voice settings' ear URL, and
// the focused chat registers itself as the voice session's thread and sender.
// The ear, the prompt bridge and the session are stubs, so nothing reaches a
// microphone, the ear, the daemon or a host; ThreadChat itself is imported
// only for its helpers and is never mounted.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptCache } from '../src/transcripts';
import type { Clip } from '../src/voiceRecorder';
import { VOICE_DEFAULTS } from '../src/voiceState';

const stubs = vi.hoisted(() => ({
  hear: vi.fn<(url: string, wav: ArrayBuffer) => Promise<string | null>>(() =>
    Promise.resolve(null),
  ),
  registerSendPrompt: vi.fn(),
  sendPromptTo: vi.fn(() => true),
  setSessionThreadSource: vi.fn(),
}));

vi.mock('../src/api', () => ({ act: vi.fn() }));
vi.mock('../src/hearClient', () => ({
  hear: stubs.hear,
  hearHealth: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../src/voiceSend', () => ({
  registerSendPrompt: stubs.registerSendPrompt,
  sendPromptTo: stubs.sendPromptTo,
}));
vi.mock('../src/voiceSession', () => ({
  setSessionThreadSource: stubs.setSessionThreadSource,
  sessionState: () => 'off',
  sessionError: () => null,
  subscribeSession: () => () => {},
  startSession: vi.fn(),
  stopSession: vi.fn(),
}));

import { connectComposerVoice, hearClip, insertDictatedText } from '../src/ThreadChat';

const THREAD = 'thread-1';
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

/** A recorded clip as the microphone's `stop()` hands it over. */
function clip(wav: ArrayBuffer = WAV): Clip {
  return { wav, seconds: 0.8 };
}

/** The transcript cache as the focused chat passes it in (only `get`/`subscribe` are read). */
const transcripts = { get: vi.fn(), subscribe: vi.fn() } as unknown as TranscriptCache;

afterEach(() => {
  stubs.hear.mockReset();
  stubs.hear.mockResolvedValue(null);
  stubs.registerSendPrompt.mockClear();
  stubs.sendPromptTo.mockReset();
  stubs.sendPromptTo.mockReturnValue(true);
  stubs.setSessionThreadSource.mockClear();
  localStorage.clear();
});

describe('insertDictatedText', () => {
  it('appends what was said after the draft with one space between', () => {
    expect(insertDictatedText('please', 'add a note to the readme')).toBe(
      'please add a note to the readme',
    );
  });

  it('adds no second space after a draft that already ends in whitespace', () => {
    expect(insertDictatedText('please ', 'add a note')).toBe('please add a note');
    expect(insertDictatedText('please\n', 'add a note')).toBe('please\nadd a note');
  });

  it('writes just the words into an empty draft, trimmed', () => {
    expect(insertDictatedText('', '  hello there  ')).toBe('hello there');
  });

  it('leaves the draft exactly as it was when nothing was heard', () => {
    expect(insertDictatedText('please', '')).toBe('please');
    expect(insertDictatedText('please', '   \n ')).toBe('please');
    expect(insertDictatedText('', '')).toBe('');
  });
});

describe('hearClip', () => {
  it('hears the clip at the Voice settings ear URL and composes it into the draft', async () => {
    stubs.hear.mockResolvedValue('add a note to the readme');
    const text = await hearClip(clip());
    expect(stubs.hear).toHaveBeenCalledTimes(1);
    expect(stubs.hear).toHaveBeenCalledWith(VOICE_DEFAULTS.hearUrl, WAV);
    expect(insertDictatedText('please', text ?? '')).toBe('please add a note to the readme');
  });

  it('uses the hear URL saved in the Voice settings', async () => {
    const saved = JSON.stringify({ ...VOICE_DEFAULTS, hearUrl: 'http://127.0.0.1:7000' });
    localStorage.setItem('riverPilot.voice.v1', saved);
    vi.resetModules();
    const fresh = await import('../src/ThreadChat');
    stubs.hear.mockResolvedValue('hello');
    await fresh.hearClip(clip());
    expect(stubs.hear).toHaveBeenCalledWith('http://127.0.0.1:7000', WAV);
  });

  it('returns null without calling the ear when there is no clip', async () => {
    expect(await hearClip(null)).toBeNull();
    expect(stubs.hear).not.toHaveBeenCalled();
  });

  it('returns null when the ear is not running or answers nothing usable', async () => {
    stubs.hear.mockResolvedValue(null);
    expect(await hearClip(clip())).toBeNull();
    stubs.hear.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await hearClip(clip())).toBeNull();
  });
});

describe('connectComposerVoice', () => {
  it('registers the sender for the thread and hands the session its thread and cache', () => {
    connectComposerVoice(THREAD, transcripts);
    expect(stubs.registerSendPrompt).toHaveBeenCalledTimes(1);
    const sender = stubs.registerSendPrompt.mock.calls[0][0] as (text: string) => boolean;
    expect(stubs.sendPromptTo).not.toHaveBeenCalled();
    expect(sender('hello there')).toBe(true);
    expect(stubs.sendPromptTo).toHaveBeenCalledWith(THREAD, 'hello there');
    expect(stubs.setSessionThreadSource).toHaveBeenCalledWith({
      activeThread: expect.any(Function),
      transcripts,
    });
    const source = stubs.setSessionThreadSource.mock.calls[0][0] as {
      activeThread: () => string | undefined;
    };
    expect(source.activeThread()).toBe(THREAD);
  });

  it('returns what the sender answered when the send was refused', () => {
    stubs.sendPromptTo.mockReturnValue(false);
    connectComposerVoice(THREAD, transcripts);
    const sender = stubs.registerSendPrompt.mock.calls[0][0] as (text: string) => boolean;
    expect(sender('hello there')).toBe(false);
    expect(stubs.sendPromptTo).toHaveBeenCalledWith(THREAD, 'hello there');
  });

  it('unregisters the sender and forgets the thread source when the chat unmounts', () => {
    const disconnect = connectComposerVoice(THREAD, transcripts);
    stubs.registerSendPrompt.mockClear();
    stubs.setSessionThreadSource.mockClear();
    disconnect();
    expect(stubs.registerSendPrompt).toHaveBeenCalledTimes(1);
    expect(stubs.registerSendPrompt).toHaveBeenCalledWith(null);
    expect(stubs.setSessionThreadSource).toHaveBeenCalledTimes(1);
    expect(stubs.setSessionThreadSource).toHaveBeenCalledWith(null);
  });
});
