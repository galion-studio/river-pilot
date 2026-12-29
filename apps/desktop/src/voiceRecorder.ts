/**
 * Voice for River Pilot: microphone capture for the test bench, composer
 * dictation and the voice-to-voice session. A recording is a 16 kHz mono
 * 16-bit PCM WAV clip: the microphone's Float32 frames at the AudioContext's
 * own rate, downmixed to mono and resampled linearly to 16 kHz.
 *
 * Every recording is self-contained — nothing is kept between calls — and
 * every failure (no microphone, a denied permission, an audio graph that
 * cannot be built) comes back as null rather than as an error.
 */

/** A recorded clip: the WAV bytes and its length in seconds. */
export interface Clip {
  wav: ArrayBuffer;
  seconds: number;
}

/** The rate every clip is resampled to, and the rate its WAV header states. */
const CLIP_RATE = 16000;

/** The ScriptProcessor window: small enough for a lively level meter, cheap to run. */
const FRAME_SIZE = 4096;

/** How often the level callback hears from a recording. */
const LEVEL_MS = 100;

/** The canonical WAV header: RIFF, fmt and data lengths before the samples. */
const WAV_HEADER = 44;

/** A running recording: `stop` builds the clip, `cancel` lets the microphone go without one. */
export interface Recording {
  stop(): Promise<Clip | null>;
  cancel(): void;
}

/**
 * A recording still opening: awaiting it yields the handle, and `cancel` stops
 * it even while the microphone request is still pending.
 */
export interface PendingRecording extends Promise<Recording> {
  cancel(): void;
}

/** Best-effort cleanup: a node already gone or a context already closed needs no care. */
function attempt(action: () => void): void {
  try {
    action();
  } catch {
    // Nothing to do: the resource is already gone.
  }
}

/** Whether this window can open a microphone: mediaDevices and Web Audio are both there. */
export function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== 'undefined'
  );
}

/**
 * Opens the microphone and starts collecting mono frames. Resolves to null when
 * the microphone is unavailable, permission is refused, the audio graph cannot
 * be built, or `isCancelled` says the caller gave up while the request was in
 * flight; the microphone is let go in every one of those cases, and a cancelled
 * stream never reaches the audio graph.
 */
async function open(
  onLevel?: (level: number) => void,
  isCancelled?: () => boolean,
): Promise<Recording | null> {
  if (typeof AudioContext === 'undefined') return null;
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return null;
  }
  if (isCancelled?.()) {
    attempt(() => {
      for (const track of stream.getTracks()) track.stop();
    });
    return null;
  }

  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let processor: ScriptProcessorNode | undefined;
  let rate = 48000;
  let closed = false;
  let lastLevel = -Infinity;
  const frames: Float32Array[] = [];

  const release = (): void => {
    if (closed) return;
    closed = true;
    const closingContext = context;
    const endingSource = source;
    const endingProcessor = processor;
    // Drop the handler first: no queued frame reaches the closure, and its frames can be collected.
    attempt(() => {
      if (endingProcessor) endingProcessor.onaudioprocess = null;
    });
    attempt(() => endingProcessor?.disconnect());
    attempt(() => endingSource?.disconnect());
    attempt(() => {
      for (const track of stream.getTracks()) track.stop();
    });
    attempt(() => {
      if (!closingContext) return;
      const closing = closingContext.close();
      if (closing && typeof closing.catch === 'function') void closing.catch(() => undefined);
    });
  };

  try {
    context = new AudioContext();
    const ctx = context;
    if (Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0) rate = ctx.sampleRate;
    const input = ctx.createMediaStreamSource(stream);
    source = input;
    const node = ctx.createScriptProcessor(FRAME_SIZE, 1, 1);
    processor = node;
    node.onaudioprocess = (event: AudioProcessingEvent) => {
      if (closed) return;
      const buffer = event.inputBuffer;
      const channels = Math.max(1, buffer.numberOfChannels);
      const mono = new Float32Array(buffer.length);
      for (let channel = 0; channel < channels; channel++) {
        const data = buffer.getChannelData(channel);
        const length = Math.min(mono.length, data.length);
        for (let i = 0; i < length; i++) mono[i] += data[i] / channels;
      }
      frames.push(mono);
      if (!onLevel) return;
      const now = Date.now();
      if (now - lastLevel < LEVEL_MS) return;
      lastLevel = now;
      onLevel(rmsLevel(mono));
    };
    input.connect(node);
    node.connect(ctx.destination);
    attempt(() => {
      if (typeof ctx.resume === 'function')
        void Promise.resolve(ctx.resume()).catch(() => undefined);
    });
  } catch {
    release();
    return null;
  }

  let finished: Clip | null | undefined;

  const stop = async (): Promise<Clip | null> => {
    if (finished !== undefined) return finished;
    release();
    const mono = join(frames);
    const pcm = resample(mono, rate, CLIP_RATE);
    finished = { wav: encodeWav(pcm), seconds: pcm.length / CLIP_RATE };
    return finished;
  };

  const cancel = (): void => {
    if (finished !== undefined) return;
    finished = null;
    release();
  };

  return { stop, cancel };
}

/**
 * Starts recording until `stop` is called. `onLevel`, when given, hears the
 * clipped RMS level of the microphone about every 100 ms. When the microphone
 * cannot be opened the handle is still safe: `stop` resolves to null and
 * `cancel` does nothing. `cancel` on the pending recording also works while
 * the microphone request is still in flight: the stream is let go the moment
 * it arrives, the audio graph is never built, and the handle `stop` resolves to
 * null.
 */
export function recordUntilStopped(onLevel?: (level: number) => void): PendingRecording {
  let cancelled = false;
  let started: Recording | null = null;
  const opened = open(onLevel, () => cancelled).then((recording) => {
    const handle = recording ?? { stop: () => Promise.resolve(null), cancel: () => undefined };
    started = handle;
    // A cancel that landed between the stream arriving and this continuation still wins.
    if (cancelled) handle.cancel();
    return handle;
  });
  const cancel = (): void => {
    cancelled = true;
    started?.cancel();
  };
  return Object.assign(opened, { cancel });
}

/**
 * Records for `ms` milliseconds and returns the clip — or null at once when
 * the microphone cannot be opened. The timer starts once the microphone is open.
 */
export async function recordClip(ms: number): Promise<Clip | null> {
  const recording = await open();
  if (!recording) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopped = new Promise<Clip | null>((resolve) => {
    timer = setTimeout(
      () => {
        void recording.stop().then(resolve, () => resolve(null));
      },
      Math.max(0, ms),
    );
  });
  try {
    return await stopped;
  } finally {
    // The timer has fired by now: clearing it covers any stop that comes earlier.
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The clipped RMS level of `samples`: 0..1, and 0 for silence or unusable data. */
function rmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  if (!Number.isFinite(rms)) return 0;
  return Math.min(1, Math.max(0, rms));
}

/** One mono buffer holding every collected frame, in order. */
function join(frames: readonly Float32Array[]): Float32Array {
  let length = 0;
  for (const frame of frames) length += frame.length;
  const all = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) {
    all.set(frame, offset);
    offset += frame.length;
  }
  return all;
}

/** `input` resampled linearly from `from` Hz to `to` Hz: two neighbours mixed per output sample. */
function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (input.length === 0 || !Number.isFinite(from) || from <= 0 || !Number.isFinite(to) || to <= 0)
    return new Float32Array(0);
  if (from === to) return input;
  const length = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(length);
  const step = from / to;
  const last = input.length - 1;
  for (let i = 0; i < length; i++) {
    const position = i * step;
    const left = Math.min(Math.floor(position), last);
    const right = Math.min(left + 1, last);
    const fraction = position - left;
    out[i] = input[left] * (1 - fraction) + input[right] * fraction;
  }
  return out;
}

/** A canonical 44-byte WAV header followed by `samples` as 16-bit little-endian PCM. */
function encodeWav(samples: Float32Array): ArrayBuffer {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(WAV_HEADER + dataLength);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, CLIP_RATE, true);
  view.setUint32(28, CLIP_RATE * 2, true); // byte rate: rate * channels * 16 bits
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      WAV_HEADER + i * 2,
      Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff),
      true,
    );
  }
  return buffer;
}

/** Writes ASCII `text` into `view` at `offset`, one byte per character. */
function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}
