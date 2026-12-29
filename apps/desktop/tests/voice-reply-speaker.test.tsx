// @vitest-environment jsdom
// The per-reply speaker button, rendered for real. voiceSpeak is mocked, so
// nothing is sent to the loopback voice service and what "is speaking" is the
// test's to drive.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const speak = vi.hoisted(() => ({
  speakNow: vi.fn<(text: string) => Promise<void>>(),
  stopSpeaking: vi.fn<() => void>(),
  isSpeaking: vi.fn<() => boolean>(),
}));

vi.mock('../src/voiceSpeak', () => ({
  speakNow: speak.speakNow,
  stopSpeaking: speak.stopSpeaking,
  isSpeaking: speak.isSpeaking,
}));

let ReplySpeaker: (typeof import('../src/ReplySpeaker'))['ReplySpeaker'];
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Unmounts whatever the test rendered, so the poll interval is cancelled. */
async function unmount() {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
}

async function render(node: ReactNode) {
  const el = document.createElement('div');
  document.body.append(el);
  const mounted = createRoot(el);
  container = el;
  root = mounted;
  await act(async () => {
    mounted.render(node);
  });
  return el;
}

const mount = (text: string) => render(<ReplySpeaker text={text} />);

function speaker(el: HTMLElement, index = 0): HTMLButtonElement {
  const found = el.querySelectorAll<HTMLButtonElement>('button.reply-speaker')[index];
  if (!found) throw new Error(`no reply speaker at index ${index}`);
  return found;
}

const label = (button: HTMLButtonElement) => button.getAttribute('aria-label');
const pressed = (button: HTMLButtonElement) => button.getAttribute('aria-pressed');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.resetModules();
  speak.speakNow.mockReset();
  speak.stopSpeaking.mockReset();
  speak.isSpeaking.mockReset();
  speak.speakNow.mockResolvedValue(undefined);
  speak.isSpeaking.mockReturnValue(false);
  ({ ReplySpeaker } = await import('../src/ReplySpeaker'));
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ReplySpeaker', () => {
  it('renders an idle speaker button with the speaker glyph', async () => {
    const el = await mount('Hello there.');
    const button = speaker(el);

    expect(button.type).toBe('button');
    expect(button.className).toBe('reply-speaker');
    expect(label(button)).toBe('Speak this reply');
    expect(button.title).toBe('Speak this reply aloud');
    expect(pressed(button)).toBe('false');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBeNull();
    const icon = button.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.getAttribute('stroke')).toBe('currentColor');
    expect(speak.speakNow).not.toHaveBeenCalled();
  });

  it('clicking speaks the reply and flips the button to Stop speaking', async () => {
    speak.isSpeaking.mockReturnValue(true);
    const el = await mount('Hello there.');
    await act(async () => speaker(el).click());

    expect(speak.speakNow).toHaveBeenCalledTimes(1);
    expect(speak.speakNow).toHaveBeenCalledWith('Hello there.');
    expect(label(speaker(el))).toBe('Stop speaking');
    expect(speaker(el).title).toBe('Stop speaking');
    expect(pressed(speaker(el))).toBe('true');
    expect(speaker(el).style.color).toBe('var(--accent)');
  });

  it('clicking again stops the reply and returns to Speak this reply', async () => {
    speak.isSpeaking.mockReturnValue(true);
    const el = await mount('Hello there.');
    await act(async () => speaker(el).click());
    expect(label(speaker(el))).toBe('Stop speaking');

    await act(async () => speaker(el).click());
    expect(speak.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(speak.speakNow).toHaveBeenCalledTimes(1);
    expect(label(speaker(el))).toBe('Speak this reply');
    expect(speaker(el).title).toBe('Speak this reply aloud');
    expect(pressed(speaker(el))).toBe('false');
  });

  it.each(['', '   ', ' \n\t '])(
    'is disabled when there is nothing to speak (%j)',
    async (text) => {
      const el = await mount(text);
      const button = speaker(el);

      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(label(button)).toBe('Speak this reply');
      expect(pressed(button)).toBe('false');
      await act(async () => button.click());
      expect(speak.speakNow).not.toHaveBeenCalled();
      expect(speak.stopSpeaking).not.toHaveBeenCalled();
    },
  );

  it('waits while speakNow is pending and returns to idle if nothing plays', async () => {
    const synthesized = deferred();
    speak.speakNow.mockReturnValue(synthesized.promise);
    speak.isSpeaking.mockReturnValue(false);
    const el = await mount('Hello there.');

    await act(async () => speaker(el).click());
    expect(label(speaker(el))).toBe('Stop speaking');

    // isSpeaking() was never true yet: the poll must not end the start early.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(label(speaker(el))).toBe('Stop speaking');

    // speakNow resolves, but nothing ended up playing.
    await act(async () => {
      synthesized.resolve();
      await synthesized.promise;
    });
    expect(label(speaker(el))).toBe('Speak this reply');
    expect(pressed(speaker(el))).toBe('false');
  });

  it('polls isSpeaking every 500 ms while speaking and returns to idle when it ends', async () => {
    speak.isSpeaking.mockReturnValue(true);
    const el = await mount('Hello there.');
    await act(async () => speaker(el).click());
    expect(label(speaker(el))).toBe('Stop speaking');

    // Still playing: the label stays Stop speaking and the poll keeps asking.
    const before = speak.isSpeaking.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(speak.isSpeaking.mock.calls.length).toBe(before + 2);
    expect(label(speaker(el))).toBe('Stop speaking');
    expect(speak.stopSpeaking).not.toHaveBeenCalled();

    // The audio finishes: the next poll sees it and the button returns to idle.
    speak.isSpeaking.mockReturnValue(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(label(speaker(el))).toBe('Speak this reply');
    expect(pressed(speaker(el))).toBe('false');

    // Idle again: no more polling.
    const idle = speak.isSpeaking.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(speak.isSpeaking.mock.calls.length).toBe(idle);
  });

  it('stops polling on unmount', async () => {
    speak.isSpeaking.mockReturnValue(true);
    const el = await mount('Hello there.');
    await act(async () => speaker(el).click());
    await unmount();

    const calls = speak.isSpeaking.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(speak.isSpeaking.mock.calls.length).toBe(calls);
  });

  it('hands playback from one reply to another', async () => {
    speak.isSpeaking.mockReturnValue(true);
    const el = await render(
      <>
        <ReplySpeaker text="First reply." />
        <ReplySpeaker text="Second reply." />
      </>,
    );
    const first = speaker(el, 0);
    const second = speaker(el, 1);

    await act(async () => first.click());
    expect(label(first)).toBe('Stop speaking');
    expect(label(second)).toBe('Speak this reply');

    // Speaking the second reply replaces the first: no stopSpeaking call, the
    // first button simply reads as idle again.
    await act(async () => second.click());
    expect(speak.speakNow).toHaveBeenLastCalledWith('Second reply.');
    expect(label(first)).toBe('Speak this reply');
    expect(pressed(first)).toBe('false');
    expect(label(second)).toBe('Stop speaking');
    expect(speak.stopSpeaking).not.toHaveBeenCalled();

    // And clicking the first speaks it again, replacing the second.
    await act(async () => first.click());
    expect(speak.speakNow).toHaveBeenLastCalledWith('First reply.');
    expect(label(first)).toBe('Stop speaking');
    expect(label(second)).toBe('Speak this reply');
  });
});
