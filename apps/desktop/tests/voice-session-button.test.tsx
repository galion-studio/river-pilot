// @vitest-environment jsdom
// The voice-to-voice session toggle, rendered for real. voiceSession is mocked
// so nothing records, hears, sends or speaks: the tests drive its state and
// its listeners the way the live session store does.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionError, SessionState } from '../src/voiceSession';

const session = vi.hoisted(() => ({
  sessionState: vi.fn<() => SessionState>(),
  sessionError: vi.fn<() => SessionError | null>(),
  startSession: vi.fn<() => void>(),
  stopSession: vi.fn<() => void>(),
  subscribeSession: vi.fn<(listener: () => void) => () => void>(),
}));

vi.mock('../src/voiceSession', () => ({
  sessionState: session.sessionState,
  sessionError: session.sessionError,
  startSession: session.startSession,
  stopSession: session.stopSession,
  subscribeSession: session.subscribeSession,
}));

let VoiceSessionButton: (typeof import('../src/VoiceSessionButton'))['VoiceSessionButton'];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let state: SessionState = 'off';
let error: SessionError | null = null;
let listeners: (() => void)[] = [];
const unsubscribe = vi.fn();

/** Every subscriber told, the way the live store emits after a change. */
function notify() {
  for (const listener of [...listeners]) listener();
}

/** The live store's state change: a new value, then every subscriber told. */
function setState(next: SessionState) {
  state = next;
  notify();
}

/** The live store's error change: a new error (or none), then every subscriber told. */
function setError(next: SessionError | null) {
  error = next;
  notify();
}

async function unmount() {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
}

async function renderButton() {
  const el = document.createElement('div');
  document.body.append(el);
  const mounted = createRoot(el);
  container = el;
  root = mounted;
  await act(async () => {
    mounted.render(<VoiceSessionButton />);
  });
  return el;
}

const button = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.voice-session-button');
const label = (el: HTMLElement) => el.querySelector('.voice-session-label')?.textContent;
const errorLine = (el: HTMLElement) => el.querySelector<HTMLElement>('.voice-session-error');
const hint = (el: HTMLElement) => el.querySelector('.voice-session-hint')?.textContent;

const HINT = 'Talk, pause; the ear writes it, the thread answers, the voice reads the reply.';
const MIC_ERROR = 'Microphone unavailable — check permission.';
const EAR_ERROR = 'The ear is not running — start it with voice\\start-hear.ps1.';
const SEND_ERROR = 'Could not send the prompt.';
const UNKNOWN_ERROR = 'Voice session stopped unexpectedly.';

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetModules();
  state = 'off';
  error = null;
  listeners = [];
  unsubscribe.mockClear();
  for (const fn of Object.values(session)) fn.mockReset();
  session.sessionState.mockImplementation(() => state);
  session.sessionError.mockImplementation(() => error);
  session.subscribeSession.mockImplementation((listener) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((l) => l !== listener);
      unsubscribe();
    };
  });
  // The store's own start/stop: off -> listening on start (error cleared),
  // a live state -> off on stop (error cleared).
  session.startSession.mockImplementation(() => {
    error = null;
    setState('listening');
  });
  session.stopSession.mockImplementation(() => {
    error = null;
    setState('off');
  });
  ({ VoiceSessionButton } = await import('../src/VoiceSessionButton'));
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('VoiceSessionButton', () => {
  it('renders the start button, unpressed, with its icon and the hint', async () => {
    const el = await renderButton();
    const start = button(el);
    expect(start).toBeTruthy();
    expect(start?.type).toBe('button');
    expect(start?.className).toBe('voice-session-button');
    expect(start?.getAttribute('aria-pressed')).toBe('false');
    expect(start?.getAttribute('aria-label')).toBe('Start voice-to-voice session');
    expect(label(el)).toBe('Start voice-to-voice session');
    expect(el.querySelectorAll('svg')).toHaveLength(1);
    expect(el.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(hint(el)).toBe(HINT);
    // Mounting subscribes to the session; it neither starts nor stops one.
    expect(session.subscribeSession).toHaveBeenCalledTimes(1);
    expect(session.startSession).not.toHaveBeenCalled();
    expect(session.stopSession).not.toHaveBeenCalled();
  });

  it('clicking Start calls startSession and shows Listening… as pressed', async () => {
    const el = await renderButton();
    await act(async () => button(el)?.click());
    expect(session.startSession).toHaveBeenCalledTimes(1);
    expect(session.stopSession).not.toHaveBeenCalled();
    expect(button(el)?.getAttribute('aria-pressed')).toBe('true');
    expect(button(el)?.getAttribute('aria-label')).toBe('Stop voice-to-voice session');
    expect(label(el)).toBe('Listening… (stop)');
    // The hint stays up under the button while the session runs.
    expect(hint(el)).toBe(HINT);
  });

  it('shows each session state its own label through the subscription', async () => {
    const el = await renderButton();
    const expected: [SessionState, string][] = [
      ['listening', 'Listening… (stop)'],
      ['hearing', 'Hearing…'],
      ['thinking', 'Thinking…'],
      ['speaking', 'Speaking…'],
      ['off', 'Start voice-to-voice session'],
    ];
    for (const [next, text] of expected) {
      await act(async () => setState(next));
      expect(label(el)).toBe(text);
      const active = next !== 'off';
      expect(button(el)?.getAttribute('aria-pressed')).toBe(String(active));
      expect(button(el)?.getAttribute('aria-label')).toBe(
        active ? 'Stop voice-to-voice session' : 'Start voice-to-voice session',
      );
    }
  });

  it('clicking while listening calls stopSession and returns to Start', async () => {
    state = 'listening';
    const el = await renderButton();
    expect(label(el)).toBe('Listening… (stop)');
    expect(button(el)?.getAttribute('aria-pressed')).toBe('true');

    await act(async () => button(el)?.click());
    expect(session.stopSession).toHaveBeenCalledTimes(1);
    expect(session.startSession).not.toHaveBeenCalled();
    expect(button(el)?.getAttribute('aria-pressed')).toBe('false');
    expect(button(el)?.getAttribute('aria-label')).toBe('Start voice-to-voice session');
    expect(label(el)).toBe('Start voice-to-voice session');
  });

  it('clicking in thinking stops the session too', async () => {
    state = 'thinking';
    const el = await renderButton();
    await act(async () => button(el)?.click());
    expect(session.stopSession).toHaveBeenCalledTimes(1);
    expect(session.startSession).not.toHaveBeenCalled();
  });

  it('unsubscribes on unmount', async () => {
    await renderButton();
    expect(session.subscribeSession).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(1);
    expect(unsubscribe).not.toHaveBeenCalled();

    await unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
  });

  it('shows nothing under the button when the last session did not fail', async () => {
    const el = await renderButton();
    expect(errorLine(el)).toBeNull();
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('shows the ear error line under the button while off', async () => {
    error = 'ear';
    const el = await renderButton();
    const line = errorLine(el);
    expect(line).toBeTruthy();
    expect(line?.getAttribute('role')).toBe('status');
    expect(line?.textContent).toBe(EAR_ERROR);
    expect(line?.style.fontSize).toBe('11px');
    // The button is back to Start; the hint still sits under it too.
    expect(label(el)).toBe('Start voice-to-voice session');
    expect(button(el)?.getAttribute('aria-pressed')).toBe('false');
    expect(hint(el)).toBe(HINT);
  });

  it('shows the mic error line under the button while off', async () => {
    error = 'mic';
    const el = await renderButton();
    expect(errorLine(el)?.getAttribute('role')).toBe('status');
    expect(errorLine(el)?.textContent).toBe(MIC_ERROR);
  });

  it('maps every failure to its own status line and clears it when the error goes', async () => {
    const el = await renderButton();
    const expected: [SessionError, string][] = [
      ['mic', MIC_ERROR],
      ['ear', EAR_ERROR],
      ['send', SEND_ERROR],
      ['error', UNKNOWN_ERROR],
    ];
    for (const [cause, text] of expected) {
      await act(async () => setError(cause));
      expect(errorLine(el)?.getAttribute('role')).toBe('status');
      expect(errorLine(el)?.textContent).toBe(text);
      expect(label(el)).toBe('Start voice-to-voice session');
    }
    await act(async () => setError(null));
    expect(errorLine(el)).toBeNull();
  });

  it('hides the error line while a session is live', async () => {
    state = 'listening';
    error = 'ear';
    const el = await renderButton();
    expect(label(el)).toBe('Listening… (stop)');
    expect(errorLine(el)).toBeNull();
    // Once that session lands back on off, the error shows again.
    await act(async () => setState('off'));
    expect(errorLine(el)?.textContent).toBe(EAR_ERROR);
  });

  it('starting the session clears the error line', async () => {
    error = 'mic';
    const el = await renderButton();
    expect(errorLine(el)?.textContent).toBe(MIC_ERROR);

    await act(async () => button(el)?.click());
    expect(session.startSession).toHaveBeenCalledTimes(1);
    expect(label(el)).toBe('Listening… (stop)');
    expect(errorLine(el)).toBeNull();

    // Stopping a session that did not fail leaves no error behind either.
    await act(async () => button(el)?.click());
    expect(session.stopSession).toHaveBeenCalledTimes(1);
    expect(label(el)).toBe('Start voice-to-voice session');
    expect(errorLine(el)).toBeNull();
  });
});
