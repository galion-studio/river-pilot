// @vitest-environment jsdom
// The voice-to-voice session toggle, rendered for real. voiceSession is mocked
// so nothing records, hears, sends or speaks: the tests drive its state and
// its listeners the way the live session store does.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../src/voiceSession';

const session = vi.hoisted(() => ({
  sessionState: vi.fn<() => SessionState>(),
  startSession: vi.fn<() => void>(),
  stopSession: vi.fn<() => void>(),
  subscribeSession: vi.fn<(listener: () => void) => () => void>(),
}));

vi.mock('../src/voiceSession', () => ({
  sessionState: session.sessionState,
  startSession: session.startSession,
  stopSession: session.stopSession,
  subscribeSession: session.subscribeSession,
}));

let VoiceSessionButton: (typeof import('../src/VoiceSessionButton'))['VoiceSessionButton'];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let state: SessionState = 'off';
let listeners: (() => void)[] = [];
const unsubscribe = vi.fn();

/** The live store's state change: a new value, then every subscriber told. */
function setState(next: SessionState) {
  state = next;
  for (const listener of [...listeners]) listener();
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
const hint = (el: HTMLElement) => el.querySelector('.voice-session-hint')?.textContent;

const HINT = 'Talk, pause; the ear writes it, the thread answers, the voice reads the reply.';

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetModules();
  state = 'off';
  listeners = [];
  unsubscribe.mockClear();
  for (const fn of Object.values(session)) fn.mockReset();
  session.sessionState.mockImplementation(() => state);
  session.subscribeSession.mockImplementation((listener) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((l) => l !== listener);
      unsubscribe();
    };
  });
  // The store's own start/stop: off -> listening on start, listening -> off on stop.
  session.startSession.mockImplementation(() => setState('listening'));
  session.stopSession.mockImplementation(() => setState('off'));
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
});
