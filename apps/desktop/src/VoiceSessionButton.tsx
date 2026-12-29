import { useSyncExternalStore, type CSSProperties, type JSX } from 'react';
import {
  sessionError,
  sessionState,
  startSession,
  stopSession,
  subscribeSession,
  type SessionError,
  type SessionState,
} from './voiceSession';

/** The one line under the toggle: what a session does, in the owner's words. */
const HINT = 'Talk, pause; the ear writes it, the thread answers, the voice reads the reply.';

/** What the button itself says in each state; off names the action it offers. */
const LABELS: Record<SessionState, string> = {
  off: 'Start voice-to-voice session',
  listening: 'Listening… (stop)',
  hearing: 'Hearing…',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
};

/** The button's accessible name: off offers to start, any live state offers to stop. */
const START_LABEL = 'Start voice-to-voice session';
const STOP_LABEL = 'Stop voice-to-voice session';

/** Why a session ended on its own, in one short line under the button. */
const ERROR_TEXT: Record<SessionError, string> = {
  mic: 'Microphone unavailable — check permission.',
  ear: 'The ear is not running — start it with voice\\start-hear.ps1.',
  send: 'Could not send the prompt.',
  error: 'Voice session stopped unexpectedly.',
};

const WRAP_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '4px',
  minWidth: 0,
};

const BUTTON_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '28px',
  padding: '0 10px',
  borderColor: 'var(--border)',
  borderStyle: 'solid',
  borderWidth: '1px',
  borderRadius: '7px',
  background: 'transparent',
  color: 'var(--text)',
  fontSize: '12px',
  fontWeight: 500,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
};

/** A live session reads as pressed: filled with the sidebar's selected colour. */
const ACTIVE_BUTTON_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  borderColor: 'var(--selected)',
  background: 'var(--selected)',
};

const HINT_STYLE: CSSProperties = {
  margin: 0,
  color: 'var(--subtle)',
  fontSize: '11px',
  lineHeight: 1.35,
};

const ERROR_STYLE: CSSProperties = {
  margin: 0,
  color: 'var(--error)',
  fontSize: '11px',
  lineHeight: 1.35,
};

/**
 * The session's state and its last error as one primitive, so
 * `useSyncExternalStore` compares strings (a fresh object every call would
 * re-render forever).
 */
function sessionSnapshot(): string {
  return `${sessionState()}|${sessionError() ?? ''}`;
}

/** Splits a snapshot back into the state and the error (null when there is none). */
function readSnapshot(snapshot: string): [SessionState, SessionError | null] {
  const split = snapshot.indexOf('|');
  const state = snapshot.slice(0, split);
  const error = snapshot.slice(split + 1);
  return [state as SessionState, error === '' ? null : (error as SessionError)];
}

/** The standby microphone: a capsule on its stand. */
function MicIcon() {
  return (
    <svg
      className="voice-session-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="6" y="1.5" width="4" height="7.5" rx="2" fill="currentColor" />
      <path
        d="M3.5 7.5a4.5 4.5 0 0 0 9 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <line
        x1="8"
        y1="12"
        x2="8"
        y2="14.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A live session: the waveform going in and out. */
function WaveIcon() {
  return (
    <svg
      className="voice-session-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <line x1="2" y1="6.5" x2="2" y2="9.5" />
        <line x1="5" y1="4" x2="5" y2="12" />
        <line x1="8" y1="2" x2="8" y2="14" />
        <line x1="11" y1="4" x2="11" y2="12" />
        <line x1="14" y1="6.5" x2="14" y2="9.5" />
      </g>
    </svg>
  );
}

/**
 * The voice-to-voice session toggle: one click starts a session you can talk
 * to (the ear hears you, the thread answers, the voice reads the reply), and
 * one click stops it. It follows the session's own state through
 * `subscribeSession`, so every other way a session starts or ends is shown
 * here too: the button is pressed and names the live state whenever the
 * session is not off. A session that failed on its own leaves a short status
 * line under the button while it is off, saying why it stopped. The hint under
 * it stays small and always visible.
 */
export function VoiceSessionButton(): JSX.Element {
  const snapshot = useSyncExternalStore(subscribeSession, sessionSnapshot);
  const [state, error] = readSnapshot(snapshot);
  const active = state !== 'off';

  const toggle = () => {
    if (active) stopSession();
    else startSession();
  };

  return (
    <div className="voice-session" style={WRAP_STYLE}>
      <button
        type="button"
        className="voice-session-button"
        aria-pressed={active}
        aria-label={active ? STOP_LABEL : START_LABEL}
        style={active ? ACTIVE_BUTTON_STYLE : BUTTON_STYLE}
        onClick={toggle}
      >
        {active ? <WaveIcon /> : <MicIcon />}
        <span className="voice-session-label">{LABELS[state]}</span>
      </button>
      {state === 'off' && error !== null ? (
        <p className="voice-session-error" role="status" style={ERROR_STYLE}>
          {ERROR_TEXT[error]}
        </p>
      ) : null}
      <p className="voice-session-hint" style={HINT_STYLE}>
        {HINT}
      </p>
    </div>
  );
}
