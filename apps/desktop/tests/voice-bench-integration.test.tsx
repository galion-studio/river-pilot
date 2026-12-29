// @vitest-environment jsdom
// Settings -> Voice test bench, rendered for real together the way the settings
// page mounts it: the flow diagram, the speaker test and the microphone test in
// one small harness. The loopback service client, the ear client and the
// recorder are module-level stubs, so no microphone is opened, no fetch is made
// and no audio is played; fake timers drive the microphone test's 6 s stop cap.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clip } from '../src/voiceRecorder';

const voice = vi.hoisted(() => ({
  voiceSay:
    vi.fn<
      (
        url: string,
        text: string,
        timeoutMs?: number,
        signal?: AbortSignal,
      ) => Promise<ArrayBuffer | null>
    >(),
  voiceHealth: vi.fn<(url: string, timeoutMs?: number) => Promise<{ ok?: boolean } | null>>(),
}));

const ear = vi.hoisted(() => ({
  hearHealth: vi.fn<(url: string, timeoutMs?: number) => Promise<{ ok?: boolean } | null>>(),
  hear: vi.fn<(url: string, wav: ArrayBuffer, timeoutMs?: number) => Promise<string | null>>(),
}));

const recorder = vi.hoisted(() => ({
  canRecord: vi.fn<() => boolean>(),
  recordUntilStopped: vi.fn<
    (onLevel?: (level: number) => void) => Promise<{
      stop(): Promise<{ wav: ArrayBuffer; seconds: number } | null>;
      cancel(): void;
    }>
  >(),
}));

vi.mock('../src/voiceApi', () => ({
  voiceSay: voice.voiceSay,
  voiceHealth: voice.voiceHealth,
}));

vi.mock('../src/hearClient', () => ({
  hearHealth: ear.hearHealth,
  hear: ear.hear,
}));

vi.mock('../src/voiceRecorder', () => ({
  canRecord: recorder.canRecord,
  recordUntilStopped: recorder.recordUntilStopped,
}));

import { VoiceFlowDiagram } from '../src/VoiceFlowDiagram';
import { VoiceTestMic } from '../src/VoiceTestMic';
import { VoiceTestSay } from '../src/VoiceTestSay';

const SAY_URL = 'http://127.0.0.1:7891';
const HEAR_URL = 'http://127.0.0.1:7895';
const VOICE = 'en_US-amy-medium';
const DEFAULT_PHRASE = "Hi. I'm here. This is my voice.";
const PRESET = 'One, two, three, four, five. Testing the speaker.';
/** A 24 kHz mono 16-bit WAV: a 44-byte header and one second of samples -> 1.0 s. */
const SAY_WAV = new Uint8Array(44 + 48000).buffer;
/** Four bytes standing in for the WAV clip the microphone test records. */
const CLIP_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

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
    const url = `blob:river-pilot/bench-${++next}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
}

type Stop = ReturnType<typeof vi.fn<() => Promise<Clip | null>>>;
type Cancel = ReturnType<typeof vi.fn<() => void>>;

let container: HTMLDivElement;
let root: Root;
let handle: { stop: Stop; cancel: Cancel };

type BenchProps = {
  mic: 'ready' | 'none' | 'denied' | 'unknown';
  ear: 'ready' | 'off' | 'unknown';
  mouth: 'piper' | 'chatterbox' | 'off';
  voice: string;
  sayUrl: string;
  hearUrl: string;
};

/** The props the Settings -> Voice page hands the bench: ear polled, mouth from /health. */
const BENCH: BenchProps = {
  mic: 'unknown',
  ear: 'ready',
  mouth: 'piper',
  voice: VOICE,
  sayUrl: SAY_URL,
  hearUrl: HEAR_URL,
};

/** A miniature of the Settings -> Voice bench: the three real cards, side by side. */
function Bench({ mic, ear: earState, mouth, voice: voiceLabel, sayUrl, hearUrl }: BenchProps) {
  return (
    <div className="voice-bench">
      <h3>Test the voice</h3>
      <VoiceFlowDiagram mic={mic} ear={earState} mouth={mouth} voice={voiceLabel} />
      <div className="voice-tests">
        <VoiceTestSay url={sayUrl} mouth={mouth} voice={voiceLabel} />
        <VoiceTestMic hearUrl={hearUrl} />
      </div>
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  FakeAudio.made = [];
  stubObjectUrls();
  vi.stubGlobal('Audio', FakeAudio);
  voice.voiceSay.mockReset();
  voice.voiceHealth.mockReset();
  ear.hearHealth.mockReset();
  ear.hear.mockReset();
  recorder.canRecord.mockReset();
  recorder.recordUntilStopped.mockReset();
  voice.voiceSay.mockResolvedValue(SAY_WAV);
  voice.voiceHealth.mockResolvedValue({ ok: true });
  ear.hearHealth.mockResolvedValue({ ok: true });
  ear.hear.mockResolvedValue('the voice works');
  recorder.canRecord.mockReturnValue(true);
  handle = {
    stop: vi.fn<() => Promise<Clip | null>>(async () => ({ wav: CLIP_WAV, seconds: 1.5 })),
    cancel: vi.fn<() => void>(),
  };
  // Every recording delivers one speech-level frame (0.3) and hands back the handle.
  recorder.recordUntilStopped.mockImplementation(async (onLevel) => {
    onLevel?.(0.3);
    return handle;
  });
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

async function mount(overrides: Partial<BenchProps> = {}) {
  await act(async () => {
    root.render(<Bench {...BENCH} {...overrides} />);
  });
  await settle();
}

/** Lets pending promise callbacks and the state updates they cause finish. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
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

/** Advances the fake clock to the microphone test's 6 s stop cap and lets the ear answer. */
async function finishRecording(ms = 6000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

function micCard(): HTMLElement {
  const found = container.querySelector<HTMLElement>('.voice-test-mic');
  if (!found) throw new Error('no microphone test card');
  return found;
}

function speakerCard(): HTMLElement {
  const found = container.querySelector<HTMLElement>('[aria-label="Speaker test"]');
  if (!found) throw new Error('no speaker test card');
  return found;
}

function speakerStatus(): string {
  return speakerCard().querySelector<HTMLElement>('[role="status"]')?.textContent ?? '';
}

function stage(name: string): SVGGElement {
  const box = container.querySelector<SVGGElement>(`g[data-stage="${name}"]`);
  if (!box) throw new Error(`no flow diagram stage "${name}"`);
  return box;
}

/** The one state class (ok, off or unknown) on a diagram stage's dot. */
function dotState(name: string): string {
  const dot = stage(name).querySelector('circle.flow-dot');
  if (!dot) throw new Error(`no flow dot in "${name}"`);
  const states = [...dot.classList].filter((cls) => cls !== 'flow-dot');
  expect(states).toHaveLength(1);
  return states[0];
}

function caption(name: string): string {
  return stage(name).querySelector('.flow-caption')?.textContent ?? '';
}

describe('voice bench integration', () => {
  it('renders the bench and shows the ear ready and Piper as the mouth in the diagram', async () => {
    await mount({ ear: 'ready', mouth: 'piper', voice: VOICE });
    expect(container.textContent).toContain('Test the voice');
    expect(container.textContent).toContain('Speaker test');
    expect(container.textContent).toContain('Microphone test');
    const svg = container.querySelector('svg[role="img"][aria-label="Voice flow"]');
    expect(svg).not.toBeNull();
    expect(
      [...container.querySelectorAll('g[data-stage]')].map((box) => box.getAttribute('data-stage')),
    ).toEqual(['mic', 'vad', 'ear', 'thread', 'mouth', 'speaker']);
    expect(dotState('ear')).toBe('ok');
    expect(dotState('mouth')).toBe('ok');
    expect(dotState('speaker')).toBe('ok');
    expect(dotState('thread')).toBe('ok');
    expect(dotState('mic')).toBe('unknown');
    expect(caption('ear')).toBe('Vosk → text');
    expect(caption('mouth')).toBe('Piper');
    expect(stage('mouth').querySelector('.flow-voice')?.textContent).toBe(VOICE);
    expect(container.querySelector('.flow-legend')?.textContent).toBe(
      'In a voice session the mic hears you, the ear turns speech into text, the thread answers, the mouth speaks the reply.',
    );
  });

  it('says the phrase through voiceSay and plays the WAV through the Audio stub', async () => {
    await mount();
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Test phrase"]');
    expect(input?.value).toBe(DEFAULT_PHRASE);

    await click('Play the test phrase');
    expect(voice.voiceSay).toHaveBeenCalledTimes(1);
    expect(voice.voiceSay).toHaveBeenCalledWith(SAY_URL, DEFAULT_PHRASE);
    expect(FakeAudio.made).toHaveLength(1);
    const audio = FakeAudio.made[0];
    expect(audio.src).toBe(created[0]);
    expect(audio.play).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(SAY_WAV.byteLength);
    expect(speakerStatus()).toContain('Played: 1.0 s');
    expect(speakerStatus()).toContain('mouth piper');
    expect(speakerStatus()).toContain(`voice ${VOICE}`);
    expect(button('Stop the test phrase').textContent).toBe('Stop');

    // Stop lets the player go, a preset replaces the phrase, and Play says the new one.
    await click('Stop the test phrase');
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual([created[0]]);
    await click(PRESET);
    expect(input?.value).toBe(PRESET);
    await click('Play the test phrase');
    expect(voice.voiceSay).toHaveBeenLastCalledWith(SAY_URL, PRESET);
    expect(FakeAudio.made).toHaveLength(2);
    expect(FakeAudio.made[1].play).toHaveBeenCalledTimes(1);
  });

  it('runs the microphone test: live level, speech detected, and the Vosk transcript', async () => {
    await mount({ ear: 'ready', mouth: 'piper' });
    expect(micCard().querySelector('[role="meter"]')).toBeNull();

    await click('Test the microphone');
    expect(recorder.recordUntilStopped).toHaveBeenCalledTimes(1);
    expect(micCard().textContent).toContain('Listening… speak now');
    const meter = micCard().querySelector<HTMLElement>('[role="meter"]');
    expect(meter).not.toBeNull();
    expect(meter?.getAttribute('aria-valuemin')).toBe('0');
    expect(meter?.getAttribute('aria-valuemax')).toBe('100');
    expect(meter?.getAttribute('aria-valuenow')).toBe('30');
    expect(meter?.style.width).toBe('30%');
    expect(button('Test the microphone').disabled).toBe(true);

    await finishRecording();
    expect(handle.stop).toHaveBeenCalledTimes(1);
    expect(micCard().querySelector('[role="meter"]')).toBeNull();
    expect(micCard().textContent).toContain('Speech detected (peak 30 %)');
    expect(micCard().textContent).toContain('Recorded 1.5 s.');
    expect(ear.hearHealth).toHaveBeenCalledTimes(1);
    expect(ear.hearHealth).toHaveBeenCalledWith(HEAR_URL);
    expect(ear.hear).toHaveBeenCalledTimes(1);
    expect(ear.hear).toHaveBeenCalledWith(HEAR_URL, CLIP_WAV);
    expect(micCard().textContent).toContain('Vosk heard: “the voice works”');
    expect(button('Test the microphone').disabled).toBe(false);
  });

  it('shows the ear off in the diagram and the ear-not-running hint when the ear is not up', async () => {
    ear.hearHealth.mockResolvedValue(null);
    await mount({ ear: 'off' });
    expect(dotState('ear')).toBe('off');

    await click('Test the microphone');
    await finishRecording();
    expect(micCard().textContent).toContain('Speech detected (peak 30 %)');
    expect(micCard().textContent).toContain(
      'The ear is not running at http://127.0.0.1:7895 — start it with voice\\start-hear.ps1.',
    );
    expect(ear.hear).not.toHaveBeenCalled();
  });

  it('keeps the speaker test and the microphone test independent when both are used in sequence', async () => {
    await mount({ ear: 'ready', mouth: 'piper' });

    // Speaker test first: the phrase is said and played.
    await click('Play the test phrase');
    expect(FakeAudio.made).toHaveLength(1);
    expect(speakerStatus()).toContain('Played: 1.0 s');

    // Then the microphone test, while the speaker test is still holding its result.
    await click('Test the microphone');
    expect(micCard().querySelector('[role="meter"]')).not.toBeNull();
    await finishRecording();
    expect(micCard().textContent).toContain('Speech detected (peak 30 %)');
    expect(micCard().textContent).toContain('Vosk heard: “the voice works”');
    expect(speakerStatus()).toContain('Played: 1.0 s');
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0].pause).not.toHaveBeenCalled();

    // And the speaker test still works after the microphone test has run.
    await click('Stop the test phrase');
    expect(FakeAudio.made[0].pause).toHaveBeenCalledTimes(1);
    await click('Play the test phrase');
    expect(voice.voiceSay).toHaveBeenCalledTimes(2);
    expect(FakeAudio.made).toHaveLength(2);
    expect(FakeAudio.made[1].play).toHaveBeenCalledTimes(1);
    expect(speakerStatus()).toContain('Played: 1.0 s');
    expect(micCard().textContent).toContain('Vosk heard: “the voice works”');
    expect(dotState('ear')).toBe('ok');
  });
});
