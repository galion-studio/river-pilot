// @vitest-environment jsdom
// Settings → Voice's speaker test card, rendered for real. voiceApi is mocked
// so nothing is sent to the loopback voice service on 127.0.0.1:7891, and
// `Audio` and object URLs are stubs, so nothing is played.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceTestSay } from '../src/VoiceTestSay';
import { sayWaitMs } from '../src/voiceSpeak';

const api = vi.hoisted(() => ({
  voiceSay: vi.fn<(url: string, text: string, timeoutMs?: number) => Promise<ArrayBuffer | null>>(),
}));

vi.mock('../src/voiceApi', () => ({
  voiceSay: api.voiceSay,
}));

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** The 4-second stub WAV: a 44-byte header, then 4 * 48000 * 2 bytes of samples. */
const WAV_BYTES = 44 + 4 * 48000 * 2;

const URL_BASE = 'http://127.0.0.1:7891';

let container: HTMLDivElement;
let root: Root;
let rootMounted: boolean;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  FakeAudio.made = [];
  stubObjectUrls();
  vi.stubGlobal('Audio', FakeAudio);
  api.voiceSay.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  rootMounted = true;
});

afterEach(async () => {
  if (rootMounted) await act(async () => root.unmount());
  rootMounted = false;
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(props: Partial<Parameters<typeof VoiceTestSay>[0]> = {}) {
  await act(async () =>
    root.render(
      <VoiceTestSay url={URL_BASE} mouth="piper" voice="en_US-ljspeech-medium" {...props} />,
    ),
  );
}

/** Let the stubbed voiceSay promises and the state updates they cause finish. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const phraseInput = () =>
  container.querySelector<HTMLInputElement>('input[aria-label="Test phrase"]')!;
const playButton = () =>
  container.querySelector<HTMLButtonElement>(
    'button[aria-label="Play the test phrase"], button[aria-label="Stop the test phrase"]',
  )!;
const status = () => container.querySelector<HTMLElement>('[role="status"]')!;
const buttonWithText = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === text,
  )!;

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
}

describe('VoiceTestSay', () => {
  it('opens with the default phrase and three presets that set it', async () => {
    await mount();
    expect(container.querySelector('h3')?.textContent).toBe('Speaker test');
    expect(phraseInput().value).toBe("Hi. I'm here. This is my voice.");
    expect(playButton().textContent).toBe('Play');
    expect(playButton().disabled).toBe(false);

    const presets = [
      "Hi. I'm here.",
      'The voice works. I can say any line you type.',
      'One, two, three, four, five. Testing the speaker.',
    ];
    for (const preset of presets) {
      const button = buttonWithText(preset);
      expect(button).toBeTruthy();
      await click(button);
      expect(phraseInput().value).toBe(preset);
    }
  });

  it('says the phrase through voiceSay and plays the WAV it answers with', async () => {
    const answer = deferred<ArrayBuffer | null>();
    api.voiceSay.mockImplementation(() => answer.promise);
    await mount();
    await click(playButton());

    expect(api.voiceSay).toHaveBeenCalledTimes(1);
    expect(api.voiceSay).toHaveBeenCalledWith(URL_BASE, "Hi. I'm here. This is my voice.");
    // piper keeps the default timeout: sayWaitMs returns undefined for it.
    expect(api.voiceSay.mock.calls[0][2]).toBe(sayWaitMs({ mouth: 'piper' }));
    expect(status().textContent).toBe('Saying…');
    expect(FakeAudio.made).toHaveLength(0);
    expect(created).toEqual([]);
    expect(playButton().disabled).toBe(true);

    await act(async () => answer.resolve(new ArrayBuffer(WAV_BYTES)));
    await settle();

    expect(FakeAudio.made).toHaveLength(1);
    const audio = FakeAudio.made[0];
    expect(audio.src).toBe(created[0]);
    expect(audio.play).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(WAV_BYTES);

    // The Play button has become Stop while the phrase plays.
    expect(playButton().textContent).toBe('Stop');
    expect(playButton().getAttribute('aria-label')).toBe('Stop the test phrase');
    expect(playButton().disabled).toBe(false);
  });

  it('shows the WAV duration, mouth, voice and round trip after playing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000);
    api.voiceSay.mockImplementation(async () => {
      vi.setSystemTime(1_042);
      return new ArrayBuffer(WAV_BYTES);
    });
    await mount();
    await click(playButton());
    await settle();

    // (bytes - 44) / 48000: the stub carries 4 * 48000 * 2 sample bytes, so 8.0 s.
    expect(status().textContent).toBe(
      'Played: 8.0 s · mouth piper · voice en_US-ljspeech-medium · round trip 42 ms',
    );
  });

  it('shows the mouth and voice it was given', async () => {
    api.voiceSay.mockResolvedValue(new ArrayBuffer(WAV_BYTES));
    await mount({ mouth: 'chatterbox', voice: 'clone-voice' });
    await click(playButton());
    await settle();
    expect(status().textContent).toMatch(
      /^Played: 8\.0 s · mouth chatterbox · voice clone-voice · round trip \d+ ms$/,
    );
  });

  it('gives the chatterbox mouth the clone wait instead of the default', async () => {
    api.voiceSay.mockResolvedValue(new ArrayBuffer(WAV_BYTES));
    await mount({ mouth: 'chatterbox', voice: 'clone-voice' });
    await click(playButton());
    await settle();
    expect(api.voiceSay).toHaveBeenCalledTimes(1);
    expect(api.voiceSay).toHaveBeenCalledWith(
      URL_BASE,
      "Hi. I'm here. This is my voice.",
      sayWaitMs({ mouth: 'chatterbox' }),
    );
    // The clone budget the voice service itself waits for (voiceSpeak.ts CLONE_WAIT_MS).
    expect(api.voiceSay.mock.calls[0][2]).toBe(600_000);
  });

  it('pauses and revokes on Stop, and lets go when the audio ends', async () => {
    api.voiceSay.mockResolvedValue(new ArrayBuffer(WAV_BYTES));
    await mount();
    await click(playButton());
    await settle();

    const audio = FakeAudio.made[0];
    expect(audio.pause).not.toHaveBeenCalled();
    expect(revoked).toEqual([]);

    await click(playButton()); // Stop
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    expect(playButton().textContent).toBe('Play');
    expect(playButton().getAttribute('aria-label')).toBe('Play the test phrase');
    // The stopped player's late 'ended' lets go of nothing more.
    audio.end();
    expect(revoked).toEqual([created[0]]);

    await click(playButton()); // Play again
    await settle();
    expect(FakeAudio.made).toHaveLength(2);
    const second = FakeAudio.made[1];
    expect(second.src).toBe(created[1]);
    expect(second.play).toHaveBeenCalledTimes(1);
    await act(async () => second.end());
    expect(revoked).toEqual([created[0], created[1]]);
    expect(second.pause).not.toHaveBeenCalled();
    expect(playButton().textContent).toBe('Play');
  });

  it('shows the no-answer line when voiceSay is null', async () => {
    api.voiceSay.mockResolvedValue(null);
    await mount();
    await click(playButton());
    await settle();

    expect(api.voiceSay).toHaveBeenCalledWith(URL_BASE, "Hi. I'm here. This is my voice.");
    // piper keeps the default timeout: sayWaitMs returns undefined for it.
    expect(api.voiceSay.mock.calls[0][2]).toBe(sayWaitMs({ mouth: 'piper' }));
    expect(status().textContent).toBe(`The voice service did not answer on ${URL_BASE}.`);
    expect(FakeAudio.made).toHaveLength(0);
    expect(created).toEqual([]);
    expect(playButton().disabled).toBe(false);
    expect(playButton().textContent).toBe('Play');
  });

  it('names the URL it asked when the service does not answer', async () => {
    api.voiceSay.mockResolvedValue(null);
    await mount({ url: 'http://127.0.0.1:7899' });
    await click(playButton());
    await settle();
    expect(api.voiceSay).toHaveBeenCalledWith(
      'http://127.0.0.1:7899',
      "Hi. I'm here. This is my voice.",
    );
    expect(api.voiceSay.mock.calls[0][2]).toBe(sayWaitMs({ mouth: 'piper' }));
    expect(status().textContent).toBe('The voice service did not answer on http://127.0.0.1:7899.');
  });

  it('disables Play for an empty or blank phrase', async () => {
    await mount();
    await type(phraseInput(), '');
    expect(playButton().disabled).toBe(true);
    await click(playButton());
    expect(api.voiceSay).not.toHaveBeenCalled();

    await type(phraseInput(), '   ');
    expect(playButton().disabled).toBe(true);
    await type(phraseInput(), 'One line.');
    expect(playButton().disabled).toBe(false);
  });

  it('allows 600 characters and disables Play with a hint at 601', async () => {
    await mount();
    await type(phraseInput(), 'x'.repeat(600));
    expect(playButton().disabled).toBe(false);
    expect(container.textContent).not.toContain('Too long');

    await type(phraseInput(), 'x'.repeat(601));
    expect(playButton().disabled).toBe(true);
    expect(container.textContent).toContain(
      'Too long: the voice service says at most 600 characters.',
    );
    expect(phraseInput().getAttribute('aria-invalid')).toBe('true');
    await click(playButton());
    expect(api.voiceSay).not.toHaveBeenCalled();
  });

  it('lets go of the player and its URL when the card unmounts', async () => {
    api.voiceSay.mockResolvedValue(new ArrayBuffer(WAV_BYTES));
    await mount();
    await click(playButton());
    await settle();
    const audio = FakeAudio.made[0];
    expect(audio.play).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    rootMounted = false;
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
  });

  it('drops a late answer after unmount instead of playing it', async () => {
    const answer = deferred<ArrayBuffer | null>();
    api.voiceSay.mockImplementation(() => answer.promise);
    await mount();
    await click(playButton());
    await act(async () => root.unmount());
    rootMounted = false;
    await act(async () => answer.resolve(new ArrayBuffer(WAV_BYTES)));
    expect(FakeAudio.made).toHaveLength(0);
    expect(created).toEqual([]);
  });
});
