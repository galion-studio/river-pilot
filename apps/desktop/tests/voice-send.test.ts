// @vitest-environment jsdom
// The prompt bridge: a voice prompt is submitted as the user's message in the
// active thread through the outbox the composer's Send uses. The outbox, the
// launch gate and the error report are stubs, so no host or daemon is
// contacted; localStorage is jsdom's own, cleared before each test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Submission } from '../src/outbox';

const stubs = vi.hoisted(() => ({
  submit: vi.fn<(submission: Submission, clearedRev: number | null) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  launchCommitted: vi.fn(() => Promise.resolve()),
  reportUnscoped: vi.fn(),
}));

vi.mock('../src/outbox', () => ({ submit: stubs.submit }));
vi.mock('../src/compose', () => ({ launchCommitted: stubs.launchCommitted }));
vi.mock('../src/report', () => ({ reportUnscoped: stubs.reportUnscoped }));

import { registerSendPrompt, sendPrompt, sendPromptTo } from '../src/voiceSend';

const SELECTED_KEY = 'river-pilot-selected';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The submission the bridge handed the outbox at `index`. */
function sent(index = 0): Submission {
  return stubs.submit.mock.calls[index][0];
}

beforeEach(() => {
  localStorage.clear();
  registerSendPrompt(null);
  stubs.submit.mockClear();
  stubs.launchCommitted.mockClear();
  stubs.reportUnscoped.mockClear();
});

afterEach(() => {
  registerSendPrompt(null);
});

describe('sendPrompt', () => {
  it('returns false when no sender is registered and no thread is selected', () => {
    expect(sendPrompt('hello')).toBe(false);
    expect(stubs.launchCommitted).not.toHaveBeenCalled();
    expect(stubs.submit).not.toHaveBeenCalled();
  });

  it('hands the trimmed text to the registered sender and returns what it says', () => {
    const sender = vi.fn(() => true);
    registerSendPrompt(sender);
    expect(sendPrompt('  hello there \n')).toBe(true);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender).toHaveBeenCalledWith('hello there');
  });

  it('returns false when the registered sender refuses the text', () => {
    registerSendPrompt(() => false);
    expect(sendPrompt('hello')).toBe(false);
  });

  it('returns false again once the sender is unregistered', () => {
    registerSendPrompt(() => true);
    expect(sendPrompt('hello')).toBe(true);
    registerSendPrompt(null);
    expect(sendPrompt('hello')).toBe(false);
  });

  it('rejects empty and whitespace-only text without calling the sender', () => {
    const sender = vi.fn(() => true);
    registerSendPrompt(sender);
    expect(sendPrompt('')).toBe(false);
    expect(sendPrompt('  \n\t ')).toBe(false);
    expect(sender).not.toHaveBeenCalled();
  });

  it('rejects blank text even when a thread is selected', async () => {
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    expect(sendPrompt('   ')).toBe(false);
    await Promise.resolve();
    expect(stubs.submit).not.toHaveBeenCalled();
  });

  it('submits through the outbox into the selected thread when no sender is registered', async () => {
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    expect(sendPrompt('  hello there  ')).toBe(true);
    await vi.waitFor(() => expect(stubs.submit).toHaveBeenCalledTimes(1));
    expect(stubs.launchCommitted).toHaveBeenCalledTimes(1);
    expect(stubs.launchCommitted.mock.invocationCallOrder[0]).toBeLessThan(
      stubs.submit.mock.invocationCallOrder[0],
    );
    expect(sent()).toEqual({
      id: expect.any(String),
      threadId: 'thread-1',
      prompt: 'hello there',
      skills: [],
      attachments: [],
      delivery: 'steer',
    });
    expect(sent().id).toMatch(UUID);
    expect(stubs.submit.mock.calls[0][1]).toBeNull();
  });

  it('gives each prompt its own id, as every send does', async () => {
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    expect(sendPrompt('first')).toBe(true);
    expect(sendPrompt('second')).toBe(true);
    await vi.waitFor(() => expect(stubs.submit).toHaveBeenCalledTimes(2));
    expect(sent(0).id).not.toBe(sent(1).id);
    expect([sent(0).prompt, sent(1).prompt]).toEqual(['first', 'second']);
  });

  it('lets the registered sender answer even when a thread is selected', async () => {
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    const sender = vi.fn(() => true);
    registerSendPrompt(sender);
    expect(sendPrompt('hello')).toBe(true);
    expect(sender).toHaveBeenCalledWith('hello');
    await Promise.resolve();
    await Promise.resolve();
    expect(stubs.submit).not.toHaveBeenCalled();
  });

  it('sends nothing when the saved thread is blank', async () => {
    localStorage.setItem(SELECTED_KEY, '   ');
    expect(sendPrompt('hello')).toBe(false);
    await Promise.resolve();
    expect(stubs.submit).not.toHaveBeenCalled();
  });

  it('reports a failed submission to the debug log, as the composer does', async () => {
    stubs.submit.mockImplementationOnce(() => Promise.reject(new Error('host is offline')));
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    expect(sendPrompt('hello')).toBe(true);
    await vi.waitFor(() => expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1));
    expect(stubs.reportUnscoped.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});

describe('sendPromptTo', () => {
  it('submits to the thread it is given', async () => {
    expect(sendPromptTo('thread-2', 'hi')).toBe(true);
    await vi.waitFor(() => expect(stubs.submit).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({ threadId: 'thread-2', prompt: 'hi' });
    expect(sent().id).toMatch(UUID);
    expect(stubs.submit.mock.calls[0][1]).toBeNull();
  });

  it('trims the thread id and the text', async () => {
    expect(sendPromptTo('  thread-2  ', '  hi  ')).toBe(true);
    await vi.waitFor(() => expect(stubs.submit).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({ threadId: 'thread-2', prompt: 'hi' });
  });

  it('refuses a blank thread id or blank text', async () => {
    expect(sendPromptTo('', 'hi')).toBe(false);
    expect(sendPromptTo('   ', 'hi')).toBe(false);
    expect(sendPromptTo('thread-2', '   ')).toBe(false);
    await Promise.resolve();
    expect(stubs.submit).not.toHaveBeenCalled();
  });
});
