import { useEffect, useRef, useState, type JSX } from 'react';
import { hear, hearHealth } from './hearClient';
import { SettingsGroup } from './settingsSearch';
import { canRecord, recordUntilStopped, type Clip } from './voiceRecorder';

/** How long one press of "Test the microphone" records before it stops itself. */
const MAX_RECORD_MS = 6000;
/** A peak level (0..1) above this reads as speech rather than silence or noise. */
const SPEECH_PEAK = 0.05;

/** idle -> recording -> checking -> done; cancel goes back to idle. */
type Phase = 'idle' | 'recording' | 'checking' | 'done';

type RecorderHandle = Awaited<ReturnType<typeof recordUntilStopped>>;

/** A level (0..1) as the whole percentage the meter and the verdict show. */
function percent(level: number): number {
  return Math.round(level * 100);
}

/** The recorder's level kept to 0..1 whatever it reports. */
function clampLevel(level: number): number {
  if (!Number.isFinite(level) || level < 0) return 0;
  return level > 1 ? 1 : level;
}

/**
 * Settings -> Voice -> "Microphone test": records up to 6 seconds from this
 * window's microphone, shows the live input level, and checks the clip against
 * the loopback ear (the Vosk sidecar at `hearUrl`) to prove the whole listening
 * path. The clip goes only to the loopback ear and is stored nowhere.
 */
export function VoiceTestMic({ hearUrl }: { hearUrl: string }): JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle');
  const [level, setLevel] = useState(0);
  // The peak verdict and clip length stay up while the ear is asked.
  const [verdict, setVerdict] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);

  // The current run: bumped on cancel, unmount and each new recording, so a
  // late answer from an earlier run is dropped instead of overwriting the UI.
  const runRef = useRef(0);
  const activeRef = useRef(false);
  const liveRef = useRef(false);
  const handleRef = useRef<RecorderHandle | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peakRef = useRef(0);
  const stopDueRef = useRef(false);

  useEffect(() => {
    const timer = timerRef;
    const handle = handleRef;
    return () => {
      // Unmounting mid-recording: drop the timer and release the microphone.
      runRef.current += 1;
      activeRef.current = false;
      liveRef.current = false;
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      handle.current?.cancel();
      handle.current = null;
    };
  }, []);

  /** Stops the recorder and takes the clip through the peak verdict to the ear. */
  const finish = async (run: number, recorder: RecorderHandle) => {
    liveRef.current = false;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    handleRef.current = null;
    setLevel(0);
    setPhase('checking');
    let clip: Clip | null;
    try {
      clip = await recorder.stop();
    } catch {
      clip = null;
    }
    if (runRef.current !== run) return;
    if (!clip) {
      activeRef.current = false;
      setVerdict(null);
      setSeconds(null);
      setPhase('done');
      setStatus('Nothing was recorded.');
      return;
    }
    const peak = peakRef.current;
    setVerdict(
      peak > SPEECH_PEAK
        ? `Speech detected (peak ${percent(peak)} %)`
        : `Only silence or background noise (peak ${percent(peak)} %)`,
    );
    setSeconds(clip.seconds);

    // The ear: health first, so a stopped ear gets its own clear line.
    const health = await hearHealth(hearUrl);
    if (runRef.current !== run) return;
    if (!health || health.ok === false) {
      activeRef.current = false;
      setPhase('done');
      setStatus(`The ear is not running at ${hearUrl} — start it with voice\\start-hear.ps1.`);
      return;
    }
    const text = await hear(hearUrl, clip.wav);
    if (runRef.current !== run) return;
    const heard = text?.trim() ?? '';
    activeRef.current = false;
    setPhase('done');
    setStatus(heard ? `Vosk heard: “${heard}”` : 'Vosk heard nothing in that clip.');
  };

  const start = async () => {
    if (activeRef.current) return;
    setVerdict(null);
    setSeconds(null);
    if (!canRecord()) {
      setPhase('done');
      setStatus('This window cannot record (no microphone access here).');
      return;
    }
    const run = runRef.current + 1;
    runRef.current = run;
    activeRef.current = true;
    liveRef.current = true;
    peakRef.current = 0;
    stopDueRef.current = false;
    setLevel(0);
    setStatus(null);
    setPhase('recording');
    // At most 6 s: the timer stops the recording if the user has not.
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      stopDueRef.current = true;
      const recorder = handleRef.current;
      if (recorder) void finish(run, recorder);
    }, MAX_RECORD_MS);
    let recorder: RecorderHandle;
    try {
      recorder = await recordUntilStopped((next) => {
        if (runRef.current !== run || !liveRef.current) return;
        const value = clampLevel(next);
        if (value > peakRef.current) peakRef.current = value;
        setLevel(value);
      });
    } catch {
      if (runRef.current !== run) return;
      liveRef.current = false;
      activeRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setLevel(0);
      setPhase('done');
      setStatus('Nothing was recorded.');
      return;
    }
    if (runRef.current !== run) {
      // Cancelled or unmounted while the recorder was still starting.
      recorder.cancel();
      return;
    }
    handleRef.current = recorder;
    if (stopDueRef.current) {
      stopDueRef.current = false;
      void finish(run, recorder);
    }
  };

  const cancel = () => {
    if (!activeRef.current) return;
    activeRef.current = false;
    liveRef.current = false;
    stopDueRef.current = false;
    runRef.current += 1;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const recorder = handleRef.current;
    handleRef.current = null;
    recorder?.cancel();
    setLevel(0);
    setVerdict(null);
    setSeconds(null);
    setPhase('idle');
    setStatus('Recording cancelled.');
  };

  const recording = phase === 'recording';
  const meter = percent(level);

  return (
    <SettingsGroup title="Microphone test" className="voice-test-mic">
      <p className="muted">
        Records up to 6 seconds from this window's microphone, shows the input level, and asks the
        local ear what it heard. The clip goes only to the local ear and is kept nowhere.
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-label="Test the microphone"
          disabled={recording || phase === 'checking'}
          onClick={() => void start()}
        >
          Test the microphone
        </button>
        {recording && (
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
      {recording && (
        <div style={{ display: 'grid', gap: '4px' }}>
          <div
            style={{
              height: '10px',
              borderRadius: '5px',
              background: 'rgba(127, 127, 127, 0.25)',
              overflow: 'hidden',
            }}
          >
            <div
              role="meter"
              aria-label="Microphone level"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={meter}
              style={{
                width: `${meter}%`,
                height: '100%',
                background: 'currentColor',
                transition: 'width 80ms linear',
              }}
            />
          </div>
          <p>Listening… speak now</p>
        </div>
      )}
      <div role="status" aria-live="polite">
        {phase === 'checking' && <p>Checking the ear…</p>}
        {phase === 'done' && verdict && <p>{verdict}</p>}
        {phase === 'done' && seconds !== null && (
          <p className="muted">Recorded {seconds.toFixed(1)} s.</p>
        )}
        {status && !recording && <p>{status}</p>}
      </div>
    </SettingsGroup>
  );
}
