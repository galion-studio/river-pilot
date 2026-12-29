import { useEffect, useId, useRef, useState, type JSX } from 'react';
import { voiceSay } from './voiceApi';
import { sayWaitMs } from './voiceSpeak';

/** The phrase the speaker test opens with. */
const DEFAULT_PHRASE = "Hi. I'm here. This is my voice.";

/** Phrases that show the voice with one click. */
const PRESETS = [
  "Hi. I'm here.",
  'The voice works. I can say any line you type.',
  'One, two, three, four, five. Testing the speaker.',
];

/** The voice service says at most this many characters of a phrase. */
const MAX_CHARS = 600;

/** A 24 kHz mono 16-bit WAV: a 44-byte header, then 48000 bytes of samples per second. */
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SECOND = 48000;

/** The length in seconds of a 24 kHz mono 16-bit WAV of `byteLength` bytes. */
function wavSeconds(byteLength: number): number {
  return Math.max(0, byteLength - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND;
}

/** Builds the player for a WAV and the blob URL it reads; null when the browser cannot. */
function makePlayer(bytes: ArrayBuffer): { audio: HTMLAudioElement; objectUrl: string } | null {
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    return { audio: new Audio(objectUrl), objectUrl };
  } catch {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    return null;
  }
}

const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } as const;

/**
 * Settings → Voice: the speaker test. One phrase is sent to the loopback voice
 * service's `/say` on `url`, and the WAV it answers with is played here. The
 * phrase and the player belong to this card alone: nothing is saved, and only
 * the phrase in the field is said, never the thread's replies.
 */
export function VoiceTestSay({
  url,
  mouth,
  voice,
}: {
  url: string;
  mouth: string;
  voice: string;
}): JSX.Element {
  const [phrase, setPhrase] = useState(DEFAULT_PHRASE);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  // The player and the blob URL it reads; at most one of each is held, and both
  // are let go on stop, on the audio's end, and on unmount.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  // Bumped on stop and on unmount, so an answer from /say that arrives late is
  // dropped instead of played.
  const runRef = useRef(0);
  const limitId = useId();

  useEffect(() => {
    return () => {
      runRef.current += 1;
      const audio = audioRef.current;
      const objectUrl = objectUrlRef.current;
      audioRef.current = null;
      objectUrlRef.current = null;
      if (audio) audio.pause();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, []);

  const text = phrase.trim();
  const tooLong = text.length > MAX_CHARS;

  /** Pauses the player and revokes its blob URL; `pause` is false when the audio already ended. */
  const release = (pause: boolean) => {
    const audio = audioRef.current;
    const objectUrl = objectUrlRef.current;
    audioRef.current = null;
    objectUrlRef.current = null;
    if (audio && pause) audio.pause();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };

  const play = async () => {
    const phraseToSay = phrase.trim();
    if (!phraseToSay || phraseToSay.length > MAX_CHARS || busy) return;
    runRef.current += 1;
    const run = runRef.current;
    release(true);
    setPlaying(false);
    setBusy(true);
    setStatus('Saying…');
    const startedAt = Date.now();
    let bytes: ArrayBuffer | null;
    try {
      // The clone mouth needs the long wait (sayWaitMs: 600 s for chatterbox);
      // piper and the rest keep voiceSay's own default timeout, passed as no
      // third argument so their call is the same two-argument call as before.
      const waitMs = sayWaitMs({ mouth });
      bytes =
        waitMs === undefined
          ? await voiceSay(url, phraseToSay)
          : await voiceSay(url, phraseToSay, waitMs);
    } catch {
      bytes = null;
    }
    if (runRef.current !== run) return;
    const elapsed = Date.now() - startedAt;
    setBusy(false);
    if (bytes === null) {
      setStatus(`The voice service did not answer on ${url}.`);
      return;
    }
    const seconds = wavSeconds(bytes.byteLength);
    const made = makePlayer(bytes);
    if (!made) {
      setStatus('The browser could not play the audio.');
      return;
    }
    const player = made.audio;
    audioRef.current = player;
    objectUrlRef.current = made.objectUrl;
    player.addEventListener('ended', () => {
      if (audioRef.current !== player) return;
      release(false);
      setPlaying(false);
    });
    setPlaying(true);
    setStatus(
      `Played: ${seconds.toFixed(1)} s · mouth ${mouth} · voice ${voice} · round trip ${elapsed} ms`,
    );
    const started = player.play();
    if (started && typeof started.catch === 'function') {
      void started.catch(() => {
        if (audioRef.current !== player) return;
        release(true);
        setPlaying(false);
        setStatus('The browser could not play the audio.');
      });
    }
  };

  const stop = () => {
    runRef.current += 1;
    release(true);
    setBusy(false);
    setPlaying(false);
  };

  return (
    <section
      aria-label="Speaker test"
      data-search="voice.say speaker test say phrase play stop"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Speaker test</h3>
      <label data-search="voice.say.phrase test phrase speaker say">
        <span>Test phrase</span>
        <input
          type="text"
          aria-label="Test phrase"
          spellCheck={false}
          aria-invalid={tooLong}
          aria-describedby={tooLong ? limitId : undefined}
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          style={{ width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <div role="group" aria-label="Test phrase presets" style={row}>
        {PRESETS.map((preset) => (
          <button key={preset} type="button" onClick={() => setPhrase(preset)}>
            {preset}
          </button>
        ))}
      </div>
      <div style={row}>
        <button
          type="button"
          aria-label={playing ? 'Stop the test phrase' : 'Play the test phrase'}
          disabled={!playing && (busy || !text || tooLong)}
          onClick={() => {
            if (playing) stop();
            else void play();
          }}
        >
          {playing ? 'Stop' : 'Play'}
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          Sends the phrase to the voice service and plays it here.
        </span>
      </div>
      {tooLong && (
        <p className="muted" id={limitId} style={{ margin: 0 }}>
          Too long: the voice service says at most {MAX_CHARS} characters.
        </p>
      )}
      <p className="muted" role="status" style={{ margin: 0 }}>
        {status}
      </p>
    </section>
  );
}
