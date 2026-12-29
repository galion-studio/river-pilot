// @vitest-environment jsdom
// Settings -> Voice -> "Microphone test", rendered for real against a stubbed
// recorder and a stubbed ear client, so no microphone is opened and the loopback
// ear on 127.0.0.1:7895 is never contacted. The 6 s stop cap runs on fake timers.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clip } from '../src/voiceRecorder';
import type { HearHealth } from '../src/hearClient';

const recorder = vi.hoisted(() => ({
  canRecord: vi.fn<() => boolean>(),
  recordUntilStopped: vi.fn<
    (onLevel?: (level: number) => void) => Promise<{
      stop(): Promise<{ wav: ArrayBuffer; seconds: number } | null>;
      cancel(): void;
    }>
  >(),
}));

const ear = vi.hoisted(() => ({
  hearHealth: vi.fn<(url: string, timeoutMs?: number) => Promise<{ ok?: boolean } | null>>(),
  hear: vi.fn<(url: string, wav: ArrayBuffer, timeoutMs?: number) => Promise<string | null>>(),
}));

vi.mock('../src/voiceRecorder', () => ({
  canRecord: recorder.canRecord,
  recordUntilStopped: recorder.recordUntilStopped,
}));

vi.mock('../src/hearClient', () => ({
  hearHealth: ear.hearHealth,
  hear: ear.hear,
}));

import { VoiceTestMic } from '../src/VoiceTestMic';

const HEAR_URL = 'http://127.0.0.1:7895';
/** Four bytes standing in for the WAV bytes recorded from the microphone. */
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

type Stop = ReturnType<typeof vi.fn<() => Promise<Clip | null>>>;
type Cancel = ReturnType<typeof vi.fn<() => void>>;

let container: HTMLDivElement;
let root: Root;
let handle: { stop: Stop; cancel: Cancel };
let onLevel: ((level: number) => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  recorder.canRecord.mockReset();
  recorder.recordUntilStopped.mockReset();
  ear.hearHealth.mockReset();
  ear.hear.mockReset();
  recorder.canRecord.mockReturnValue(true);
  onLevel = undefined;
  handle = {
    stop: vi.fn<() => Promise<Clip | null>>(async () => ({ wav: WAV, seconds: 2 })),
    cancel: vi.fn<() => void>(),
  };
  recorder.recordUntilStopped.mockImplementation(async (level) => {
    onLevel = level;
    return handle;
  });
  ear.hearHealth.mockResolvedValue({ ok: true } as HearHealth);
  ear.hear.mockResolvedValue('hello there');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<VoiceTestMic hearUrl={HEAR_URL} />));
}

/** Lets pending promise callbacks and the state updates they cause finish. */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`no button labelled "${label}"`);
  return found;
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
  await settle();
}

/** Advances the fake clock to the 6 s stop cap and lets the ear answer. */
async function finishRecording(ms = 6000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

const status = () => container.querySelector<HTMLElement>('[role="status"]')?.textContent ?? '';
const meter = () => container.querySelector<HTMLElement>('[role="meter"]');

describe('VoiceTestMic', () => {
  it('titles the block "Microphone test" and starts idle', async () => {
    await mount();
    expect(container.textContent).toContain('Microphone test');
    expect(button('Test the microphone')).toBeTruthy();
    expect(meter()).toBeNull();
    expect(container.textContent).not.toContain('Listening');
    expect(recorder.recordUntilStopped).not.toHaveBeenCalled();
  });

  it('explains when this window cannot record', async () => {
    recorder.canRecord.mockReturnValue(false);
    await mount();
    await click('Test the microphone');
    expect(recorder.recordUntilStopped).not.toHaveBeenCalled();
    expect(status()).toContain('This window cannot record (no microphone access here).');
    expect(meter()).toBeNull();
  });

  it('shows the live level while recording, then detects speech and what Vosk heard', async () => {
    await mount();
    await click('Test the microphone');
    expect(recorder.recordUntilStopped).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Listening… speak now');
    expect(button('Test the microphone').disabled).toBe(true);

    await act(async () => onLevel?.(0.3));
    const live = meter();
    expect(live).not.toBeNull();
    expect(live!.getAttribute('aria-valuemin')).toBe('0');
    expect(live!.getAttribute('aria-valuemax')).toBe('100');
    expect(live!.getAttribute('aria-valuenow')).toBe('30');
    expect(live!.style.width).toBe('30%');

    // A quieter blip moves the meter but the peak stays at 30 %.
    await act(async () => onLevel?.(0.2));
    expect(meter()!.getAttribute('aria-valuenow')).toBe('20');

    // Not stopped before the 6 s cap.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5999);
    });
    expect(handle.stop).not.toHaveBeenCalled();

    await finishRecording(1);
    expect(handle.stop).toHaveBeenCalledTimes(1);
    expect(meter()).toBeNull();
    expect(container.textContent).not.toContain('Listening…');
    expect(container.textContent).toContain('Speech detected (peak 30 %)');
    expect(container.textContent).toContain('Recorded 2.0 s.');
    expect(ear.hearHealth).toHaveBeenCalledTimes(1);
    expect(ear.hearHealth).toHaveBeenCalledWith(HEAR_URL);
    expect(ear.hear).toHaveBeenCalledTimes(1);
    expect(ear.hear).toHaveBeenCalledWith(HEAR_URL, WAV);
    expect(container.textContent).toContain('Vosk heard: “hello there”');
    expect(button('Test the microphone').disabled).toBe(false);
  });

  it('reports only silence or background noise for a quiet clip', async () => {
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.01));
    await finishRecording();
    expect(container.textContent).toContain('Only silence or background noise (peak 1 %)');
    expect(container.textContent).not.toContain('Speech detected');
    expect(container.textContent).toContain('Vosk heard: “hello there”');
  });

  it('says nothing was recorded when the recorder returns null', async () => {
    handle.stop.mockResolvedValue(null);
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain('Nothing was recorded.');
    expect(ear.hearHealth).not.toHaveBeenCalled();
    expect(ear.hear).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Recorded');
  });

  it('says the ear is not running when hearHealth is null', async () => {
    ear.hearHealth.mockResolvedValue(null);
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain(
      'The ear is not running at http://127.0.0.1:7895 — start it with voice\\start-hear.ps1.',
    );
    expect(container.textContent).toContain('Speech detected (peak 30 %)');
    expect(ear.hear).not.toHaveBeenCalled();
  });

  it('says the ear is not running when hearHealth reports ok false', async () => {
    ear.hearHealth.mockResolvedValue({ ok: false });
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain(
      'The ear is not running at http://127.0.0.1:7895 — start it with voice\\start-hear.ps1.',
    );
    expect(ear.hear).not.toHaveBeenCalled();
  });

  it('says Vosk heard nothing when the transcript is empty', async () => {
    ear.hear.mockResolvedValue('');
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain('Vosk heard nothing in that clip.');
    expect(container.textContent).toContain('Speech detected (peak 30 %)');
  });

  it('says Vosk heard nothing when the ear request fails', async () => {
    ear.hear.mockResolvedValue(null);
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain('Vosk heard nothing in that clip.');
  });

  it('cancels the recording from the Cancel button and clears the 6 s timer', async () => {
    await mount();
    await click('Test the microphone');
    expect(container.textContent).toContain('Listening… speak now');

    await click('Cancel');
    expect(handle.cancel).toHaveBeenCalledTimes(1);
    expect(handle.stop).not.toHaveBeenCalled();
    expect(meter()).toBeNull();
    expect(container.textContent).not.toContain('Listening…');
    expect(container.textContent).toContain('Recording cancelled.');
    expect(button('Test the microphone').disabled).toBe(false);

    // The timer was cleared: nothing stops or asks the ear later.
    await finishRecording();
    expect(handle.stop).not.toHaveBeenCalled();
    expect(ear.hearHealth).not.toHaveBeenCalled();
  });

  it('cancels a recorder that was still starting when Cancel was pressed', async () => {
    let resolveHandle!: (value: typeof handle) => void;
    recorder.recordUntilStopped.mockImplementation(
      (level) =>
        new Promise((resolve) => {
          onLevel = level;
          resolveHandle = resolve;
        }),
    );
    await mount();
    await click('Test the microphone');
    await click('Cancel');
    expect(handle.cancel).not.toHaveBeenCalled();

    await act(async () => resolveHandle(handle));
    await settle();
    expect(handle.cancel).toHaveBeenCalledTimes(1);
    expect(handle.stop).not.toHaveBeenCalled();
    expect(ear.hearHealth).not.toHaveBeenCalled();
  });

  it('can run again after a finished test and clears the previous answer', async () => {
    await mount();
    await click('Test the microphone');
    await act(async () => onLevel?.(0.3));
    await finishRecording();
    expect(container.textContent).toContain('Vosk heard: “hello there”');

    handle.stop.mockResolvedValue({ wav: WAV, seconds: 1 });
    ear.hear.mockResolvedValue('second try');
    await click('Test the microphone');
    expect(container.textContent).not.toContain('Vosk heard: “hello there”');
    expect(container.textContent).toContain('Listening… speak now');
    await act(async () => onLevel?.(0.5));
    await finishRecording();
    expect(container.textContent).toContain('Speech detected (peak 50 %)');
    expect(container.textContent).toContain('Recorded 1.0 s.');
    expect(container.textContent).toContain('Vosk heard: “second try”');
  });

  it('releases the microphone when unmounted while recording', async () => {
    await mount();
    await click('Test the microphone');
    await act(async () => root.unmount());
    expect(handle.cancel).toHaveBeenCalledTimes(1);
    // Re-create a root so afterEach's unmount has something to do.
    root = createRoot(container);
  });
});
