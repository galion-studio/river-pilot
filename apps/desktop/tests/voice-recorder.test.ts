// @vitest-environment jsdom
// The microphone recorder: microphone frames in, a 16 kHz mono 16-bit WAV clip
// out. `navigator.mediaDevices` and `AudioContext` are stubs, so no real
// microphone is opened and no permission is asked; the fake context lets each
// test push Float32 frames through the recorder's `onaudioprocess` handler.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canRecord, recordClip, recordUntilStopped } from '../src/voiceRecorder';

/** A node in the fake audio graph: what it was connected to, and whether it was disconnected. */
interface FakeNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface FakeProcessor extends FakeNode {
  onaudioprocess: ((event: AudioProcessingEvent) => void) | null;
}

/** What a fake getUserMedia stream offers: its tracks, each a stop spy. */
interface FakeStream {
  getTracks: () => { stop: ReturnType<typeof vi.fn> }[];
}

/** A stand-in AudioContext: records the graph it was asked to build and whether it was closed. */
class FakeAudioContext {
  static made: FakeAudioContext[] = [];
  static rate = 48000;
  sampleRate = FakeAudioContext.rate;
  destination = { name: 'destination' };
  sources: FakeNode[] = [];
  processors: FakeProcessor[] = [];
  close = vi.fn(async () => {});
  resume = vi.fn(async () => {});
  constructor() {
    FakeAudioContext.made.push(this);
  }
  createMediaStreamSource = vi.fn(() => {
    const source: FakeNode = { connect: vi.fn(), disconnect: vi.fn() };
    this.sources.push(source);
    return source;
  });
  createScriptProcessor = vi.fn(() => {
    const processor: FakeProcessor = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      onaudioprocess: null,
    };
    this.processors.push(processor);
    return processor;
  });
}

/** Stubs a working microphone and AudioContext; returns the spies to check them by. */
function stubMic() {
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop: stopTrack }],
  }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { getUserMedia, stopTrack };
}

/** `count` samples of a `hz` sine at `rate` Hz, `amplitude` high. */
function tone(hz: number, count: number, rate: number, amplitude = 0.5): Float32Array {
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
  return samples;
}

/** Pushes microphone frames through the recorder's ScriptProcessor, one Float32Array per channel. */
function pushFrames(context: FakeAudioContext, ...channels: Float32Array[]): void {
  const processor = context.processors[context.processors.length - 1];
  if (!processor?.onaudioprocess) throw new Error('the recorder connected no ScriptProcessor');
  const event = {
    inputBuffer: {
      numberOfChannels: channels.length,
      length: channels[0].length,
      getChannelData: (channel: number) => channels[channel],
    },
  } as unknown as AudioProcessingEvent;
  processor.onaudioprocess(event);
}

/** ASCII text of `wav` at `offset`, for reading the WAV header chunk ids. */
function ascii(wav: ArrayBuffer, offset: number, length: number): string {
  return String.fromCharCode(...new Uint8Array(wav, offset, length));
}

beforeEach(() => {
  FakeAudioContext.made = [];
  FakeAudioContext.rate = 48000;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('canRecord', () => {
  it('is false without getUserMedia or without AudioContext', () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('AudioContext', FakeAudioContext);
    expect(canRecord()).toBe(false);

    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
    vi.stubGlobal('AudioContext', undefined);
    expect(canRecord()).toBe(false);
  });

  it('is true when getUserMedia and AudioContext are both there', () => {
    stubMic();
    expect(canRecord()).toBe(true);
  });
});

describe('recordUntilStopped', () => {
  it('turns 0.1 s of a 440 Hz tone at 48 kHz into a 16 kHz mono 16-bit WAV', async () => {
    const { getUserMedia, stopTrack } = stubMic();
    const onLevel = vi.fn<(level: number) => void>();
    const recorder = await recordUntilStopped(onLevel);

    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true });
    const context = FakeAudioContext.made[0];
    expect(context).toBeDefined();
    expect(context.sources[0].connect).toHaveBeenCalledWith(context.processors[0]);

    pushFrames(context, tone(440, 4800, 48000));
    const clip = await recorder.stop();
    expect(clip).not.toBeNull();
    expect(clip!.seconds).toBe(0.1);

    const wav = clip!.wav;
    const view = new DataView(wav);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 3200);
    expect(ascii(wav, 8, 4)).toBe('WAVE');
    expect(ascii(wav, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000); // byte rate
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(ascii(wav, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(1600 * 2);
    expect(wav.byteLength).toBe(44 + 1600 * 2);

    // The resampled tone is still the 0.5-amplitude tone, within 16-bit full scale.
    let peak = 0;
    for (let i = 0; i < 1600; i++) peak = Math.max(peak, Math.abs(view.getInt16(44 + i * 2, true)));
    expect(peak).toBeGreaterThan(0.3 * 0x7fff);
    expect(peak).toBeLessThanOrEqual(0.5 * 0x7fff + 1);

    // The level is the tone's clipped RMS (0.5 / sqrt(2)).
    const levels = onLevel.mock.calls.map(([level]) => level);
    expect(levels.length).toBeGreaterThan(0);
    expect(levels[0]).toBeCloseTo(0.3536, 3);
    expect(levels.every((level) => level >= 0 && level <= 1)).toBe(true);

    // The microphone and the audio context were let go.
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(context.sources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(context.processors[0].disconnect).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('resamples from the AudioContext rate instead of an assumed 48 kHz', async () => {
    FakeAudioContext.rate = 44100;
    stubMic();
    const onLevel = vi.fn<(level: number) => void>();
    const recorder = await recordUntilStopped(onLevel);
    const context = FakeAudioContext.made[0];

    pushFrames(context, tone(440, 4410, 44100));
    const clip = await recorder.stop();

    expect(clip).not.toBeNull();
    expect(clip!.seconds).toBe(0.1);
    const view = new DataView(clip!.wav);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(40, true)).toBe(1600 * 2);
    expect(onLevel.mock.calls[0][0]).toBeCloseTo(0.3536, 3);
  });

  it('downmixes a stereo microphone to mono', async () => {
    stubMic();
    const onLevel = vi.fn<(level: number) => void>();
    const recorder = await recordUntilStopped(onLevel);
    const context = FakeAudioContext.made[0];

    pushFrames(context, tone(440, 4800, 48000, 0.5), new Float32Array(4800));
    const clip = await recorder.stop();

    expect(clip!.seconds).toBe(0.1);
    // Mono is the average of the channels: half the left tone, RMS 0.25 / sqrt(2).
    expect(onLevel.mock.calls[0][0]).toBeCloseTo(0.1768, 3);
  });

  it('reports the clipped RMS level about every 100 ms', async () => {
    vi.useFakeTimers();
    stubMic();
    const onLevel = vi.fn<(level: number) => void>();
    const recorder = await recordUntilStopped(onLevel);
    const context = FakeAudioContext.made[0];
    const frame = tone(440, 4096, 48000);

    pushFrames(context, frame);
    expect(onLevel).toHaveBeenCalledTimes(1);
    pushFrames(context, frame);
    expect(onLevel).toHaveBeenCalledTimes(1); // same instant: throttled

    vi.advanceTimersByTime(99);
    pushFrames(context, frame);
    expect(onLevel).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    pushFrames(context, frame);
    expect(onLevel).toHaveBeenCalledTimes(2);

    for (const [level] of onLevel.mock.calls) expect(level).toBeCloseTo(0.3536, 3);
    await recorder.stop();
  });

  it('is a safe handle with a null stop when there is no microphone', async () => {
    const onLevel = vi.fn();
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('AudioContext', FakeAudioContext);
    const recorder = await recordUntilStopped(onLevel);

    await expect(recorder.stop()).resolves.toBeNull();
    expect(() => recorder.cancel()).not.toThrow();
    expect(FakeAudioContext.made).toHaveLength(0);
    expect(onLevel).not.toHaveBeenCalled();
  });

  it('stop resolves null when getUserMedia refuses permission', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', FakeAudioContext);
    const recorder = await recordUntilStopped();

    await expect(recorder.stop()).resolves.toBeNull();
    expect(FakeAudioContext.made).toHaveLength(0);
  });

  it('lets the microphone go when the audio graph cannot be built', async () => {
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('audio device busy');
        }
      },
    );
    const recorder = await recordUntilStopped();

    await expect(recorder.stop()).resolves.toBeNull();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('cancel lets the microphone go without building a clip', async () => {
    const { stopTrack } = stubMic();
    const recorder = await recordUntilStopped();
    const context = FakeAudioContext.made[0];
    pushFrames(context, tone(440, 4800, 48000));

    recorder.cancel();

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    await expect(recorder.stop()).resolves.toBeNull();
    expect(() => recorder.cancel()).not.toThrow();
  });

  it('release clears onaudioprocess so the handler and its frames can be collected', async () => {
    stubMic();
    const stopped = await recordUntilStopped();
    const stoppedContext = FakeAudioContext.made[0];
    const stoppedProcessor = stoppedContext.processors[0];
    pushFrames(stoppedContext, tone(440, 4800, 48000));
    expect(stoppedProcessor.onaudioprocess).not.toBeNull();

    await stopped.stop();
    expect(stoppedProcessor.onaudioprocess).toBeNull();

    const cancelled = await recordUntilStopped();
    const cancelledProcessor = FakeAudioContext.made[1].processors[0];
    expect(cancelledProcessor.onaudioprocess).not.toBeNull();

    cancelled.cancel();
    expect(cancelledProcessor.onaudioprocess).toBeNull();
  });

  it('cancel while getUserMedia is pending stops the stream and builds no graph', async () => {
    const stopTrack = vi.fn();
    let deliver!: (stream: FakeStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<FakeStream>((resolve) => {
          deliver = resolve;
        }),
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', FakeAudioContext);

    const pending = recordUntilStopped();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    pending.cancel();
    deliver({ getTracks: () => [{ stop: stopTrack }] });
    const recorder = await pending;

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.made).toHaveLength(0);
    expect(() => recorder.cancel()).not.toThrow();
    await expect(recorder.stop()).resolves.toBeNull();
  });

  it('cancel on the pending recording after the microphone opened releases it', async () => {
    const { stopTrack } = stubMic();
    const pending = recordUntilStopped();
    await pending;
    const context = FakeAudioContext.made[0];

    pending.cancel();

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('keeps no recording state between calls', async () => {
    const { stopTrack } = stubMic();
    const first = await recordUntilStopped();
    const firstContext = FakeAudioContext.made[0];
    pushFrames(firstContext, tone(440, 4800, 48000));
    const firstClip = await first.stop();
    await expect(first.stop()).resolves.toBe(firstClip);

    const second = await recordUntilStopped();
    const secondContext = FakeAudioContext.made[1];
    expect(secondContext).not.toBe(firstContext);
    pushFrames(secondContext, tone(440, 2400, 48000));
    const secondClip = await second.stop();

    expect(firstClip!.seconds).toBe(0.1);
    expect(secondClip!.seconds).toBe(0.05);
    expect(stopTrack).toHaveBeenCalledTimes(2);
  });
});

describe('recordClip', () => {
  it('records for the given time, then stops and returns the clip', async () => {
    vi.useFakeTimers();
    const { stopTrack } = stubMic();
    const pending = recordClip(500);
    await vi.advanceTimersByTimeAsync(0);
    const context = FakeAudioContext.made[0];
    expect(context).toBeDefined();

    pushFrames(context, tone(440, 4800, 48000));
    await vi.advanceTimersByTimeAsync(499);
    expect(stopTrack).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const clip = await pending;

    expect(clip).not.toBeNull();
    expect(clip!.seconds).toBe(0.1);
    expect(new DataView(clip!.wav).getUint32(24, true)).toBe(16000);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('is null at once and leaves no timer when permission is refused', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw new DOMException('Permission denied', 'NotAllowedError');
        }),
      },
    });
    vi.stubGlobal('AudioContext', FakeAudioContext);

    await expect(recordClip(1000)).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(FakeAudioContext.made).toHaveLength(0);
  });
});
