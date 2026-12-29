// @vitest-environment jsdom
// The reply speaker in MessageMeta's action row: the real ReplySpeaker is
// rendered, voiceSpeak is stubbed so nothing reaches the loopback voice
// service. Only a finished assistant reply with text to say gets the button;
// a user message, a reply still running or a blank reply does not.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageMeta } from '../src/MessageMeta';
import type { Item } from '../src/types';

const speak = vi.hoisted(() => ({
  speakNow: vi.fn<(text: string) => Promise<void>>(),
  stopSpeaking: vi.fn<() => void>(),
  isSpeaking: vi.fn<() => boolean>(),
}));

vi.mock('../src/voiceSpeak', () => ({
  speakNow: speak.speakNow,
  stopSpeaking: speak.stopSpeaking,
  isSpeaking: speak.isSpeaking,
}));

const assistant: Item = {
  id: 'message',
  threadId: 'thread',
  kind: 'assistant',
  state: 'complete',
  text: 'Hi.',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  speak.speakNow.mockReset();
  speak.stopSpeaking.mockReset();
  speak.isSpeaking.mockReset();
  speak.speakNow.mockResolvedValue(undefined);
  speak.isSpeaking.mockReturnValue(false);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function renderMeta(item: Item, text?: string) {
  await act(async () => root.render(<MessageMeta item={item} text={text} fail={vi.fn()} />));
}

function speakers(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('button.reply-speaker')];
}

it('shows the reply speaker beside Copy for a finished assistant reply', async () => {
  await renderMeta(assistant, 'Hi.');

  const [button, ...rest] = speakers();
  expect(button).toBeDefined();
  expect(rest).toHaveLength(0);
  expect(button.getAttribute('aria-label')).toBe('Speak this reply');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  const row = container.querySelector('.message-meta');
  expect(row?.querySelector('.copy-message')).not.toBeNull();
  // In the same row as Copy, right after it.
  const buttons = [...row!.querySelectorAll('button')];
  expect(buttons.indexOf(button)).toBe(
    buttons.findIndex((b) => b.classList.contains('copy-message')) + 1,
  );
});

it('speaks the reply text through the real ReplySpeaker', async () => {
  await renderMeta(assistant, 'Hi.');

  await act(async () => speakers()[0].click());
  expect(speak.speakNow).toHaveBeenCalledExactlyOnceWith('Hi.');
});

it('has no reply speaker for a user message', async () => {
  await renderMeta({ ...assistant, kind: 'user', text: 'Hello.' });

  expect(speakers()).toHaveLength(0);
  expect(container.querySelector('.copy-message')).not.toBeNull();
});

it('has no reply speaker for a reply still running', async () => {
  await renderMeta({ ...assistant, state: 'running' });

  expect(speakers()).toHaveLength(0);
});

it('has no reply speaker for a finished reply with nothing to say', async () => {
  await renderMeta({ ...assistant, text: '   ' });

  expect(speakers()).toHaveLength(0);
});
