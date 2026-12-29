/**
 * Voice for River Pilot: the small speaker button shown after a finished
 * assistant reply. Clicking it speaks that reply through the voice service
 * (`voiceSpeak.speakNow`, whatever the auto-speak settings say); clicking it
 * again stops it. It sits in the message's action row beside Copy, so it is a
 * small icon button styled inline (no voice.css edit; the class is
 * `reply-speaker`).
 */
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type JSX,
} from 'react';
import * as voiceSpeak from './voiceSpeak';

/**
 * How often a playing reply is asked whether it still plays. voiceSpeak has
 * no ended event — `isSpeaking()` polling is the only signal.
 */
export const POLL_MS = 500;

/**
 * Which reply's speaker is playing. One reply plays at a time (speakNow stops
 * the one before it), so clicking another reply's speaker hands playback over
 * and the first button reads as idle. Each mounted button owns a symbol.
 */
let playing: symbol | undefined;
const listeners = new Set<() => void>();

function subscribePlaying(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function playingSpeaker(): symbol | undefined {
  return playing;
}

function setPlaying(token: symbol | undefined): void {
  if (playing === token) return;
  playing = token;
  for (const listener of listeners) listener();
}

/** The action row's icon-button metrics (style.css styles the row's other icons). */
const BUTTON_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 20,
  height: 20,
  padding: 0,
  border: 0,
  borderRadius: 4,
  background: 'transparent',
  lineHeight: 0,
};

export function ReplySpeaker({ text }: { text: string }): JSX.Element {
  // A stable identity for this button in the module's `playing` slot.
  const [token] = useState(() => Symbol('reply-speaker'));
  const active = useSyncExternalStore(subscribePlaying, playingSpeaker, playingSpeaker);
  const speaking = active === token;
  const blank = text.trim() === '';
  // Counts clicks on this button, so a speakNow that settles late cannot end a
  // later start on the same button (stop, then speak again).
  const attempt = useRef(0);
  // Whether isSpeaking() has been seen true since this start.
  const heard = useRef(false);

  // While this button's reply is playing, poll whether the audio still plays;
  // once it was heard playing and is not any more, the reply has ended.
  useEffect(() => {
    if (!speaking) return;
    if (voiceSpeak.isSpeaking()) heard.current = true;
    const timer = window.setInterval(() => {
      if (voiceSpeak.isSpeaking()) heard.current = true;
      else if (heard.current) setPlaying(undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [speaking]);

  const start = () => {
    const mine = (attempt.current += 1);
    heard.current = false;
    setPlaying(token);
    const settle = () => {
      // A stop, or a newer click on this button, supersedes this start.
      if (attempt.current !== mine || playing !== token) return;
      // speakNow resolves once the audio has started — or once nothing will
      // play at all: the voice service was away or the play was refused.
      if (voiceSpeak.isSpeaking()) {
        heard.current = true;
        return;
      }
      setPlaying(undefined);
    };
    let request: Promise<void>;
    try {
      request = voiceSpeak.speakNow(text);
    } catch (error) {
      console.debug('Voice: could not speak the reply', error);
      if (attempt.current === mine) setPlaying(undefined);
      return;
    }
    void request.then(settle, settle);
  };

  const stop = () => {
    attempt.current += 1;
    voiceSpeak.stopSpeaking();
    setPlaying(undefined);
  };

  return (
    <button
      type="button"
      className="reply-speaker"
      aria-label={speaking ? 'Stop speaking' : 'Speak this reply'}
      title={blank ? 'Nothing to speak' : speaking ? 'Stop speaking' : 'Speak this reply aloud'}
      aria-pressed={speaking}
      disabled={blank}
      aria-disabled={blank || undefined}
      style={{ ...BUTTON_STYLE, color: speaking ? 'var(--accent)' : undefined }}
      onClick={() => {
        if (blank) return;
        if (speaking) stop();
        else start();
      }}
    >
      <SpeakerIcon />
    </button>
  );
}

/** A small speaker with two sound waves, drawn like the row's other icons. */
function SpeakerIcon() {
  return (
    <svg
      viewBox="0 0 14 14"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 5.4h2.3L7.3 3v8L4.3 8.6H2z" />
      <path d="M9.4 5.3a2.6 2.6 0 0 1 0 3.4" />
      <path d="M11.1 3.7a4.9 4.9 0 0 1 0 6.6" />
    </svg>
  );
}
