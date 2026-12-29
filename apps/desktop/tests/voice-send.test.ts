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
  stubs.submit.mockImplementation(() => Promise.resolve());
  stubs.launchCommitted.mockClear();
  stubs.launchCommitted.mockImplementation(() => Promise.resolve());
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

  it('stays false synchronously for blank text even with an async sender', () => {
    const sender = vi.fn(async () => true);
    registerSendPrompt(sender);
    expect(sendPrompt('')).toBe(false);
    expect(sendPrompt('   ')).toBe(false);
    expect(sender).not.toHaveBeenCalled();
  });

  it('returns the promise an async sender answers with', async () => {
    const sender = vi.fn(() => Promise.resolve(true));
    registerSendPrompt(sender);
    const answer = sendPrompt('  hello  ');
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).resolves.toBe(true);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender).toHaveBeenCalledWith('hello');
  });

  it('keeps an async sender refusal as a promise resolving false', async () => {
    const sender = vi.fn(async () => false);
    registerSendPrompt(sender);
    const answer = sendPrompt('hello');
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).resolves.toBe(false);
    expect(sender).toHaveBeenCalledWith('hello');
  });

  it('submits through the outbox into the selected thread when no sender is registered', async () => {
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    const answer = sendPrompt('  hello there  ');
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).resolves.toBe(true);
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
    const first = sendPrompt('first');
    const second = sendPrompt('second');
    expect(first).toBeInstanceOf(Promise);
    expect(second).toBeInstanceOf(Promise);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(stubs.submit).toHaveBeenCalledTimes(2);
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

  it('reports a failed submission and resolves false, as the composer does', async () => {
    const offline = new Error('host is offline');
    stubs.submit.mockImplementationOnce(() => Promise.reject(offline));
    localStorage.setItem(SELECTED_KEY, 'thread-1');
    await expect(sendPrompt('hello')).resolves.toBe(false);
    expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1);
    expect(stubs.reportUnscoped).toHaveBeenCalledWith(offline);
    expect(stubs.reportUnscoped.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});

describe('sendPromptTo', () => {
  it('submits to the thread it is given and resolves true once the outbox took it', async () => {
    const answer = sendPromptTo('thread-2', 'hi');
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).resolves.toBe(true);
    expect(stubs.launchCommitted).toHaveBeenCalledTimes(1);
    expect(stubs.launchCommitted.mock.invocationCallOrder[0]).toBeLessThan(
      stubs.submit.mock.invocationCallOrder[0],
    );
    expect(sent()).toMatchObject({ threadId: 'thread-2', prompt: 'hi' });
    expect(sent().id).toMatch(UUID);
    expect(stubs.submit.mock.calls[0][1]).toBeNull();
    expect(stubs.reportUnscoped).not.toHaveBeenCalled();
  });

  it('does not resolve until the outbox send settles', async () => {
    let finish!: () => void;
    stubs.submit.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const pending = sendPromptTo('thread-2', 'hi');
    let outcome: boolean | undefined;
    void pending.then((value) => (outcome = value));
    await vi.waitFor(() => expect(stubs.submit).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(outcome).toBeUndefined();
    finish();
    await expect(pending).resolves.toBe(true);
    expect(outcome).toBe(true);
  });

  it('trims the thread id and the text', async () => {
    await expect(sendPromptTo('  thread-2  ', '  hi  ')).resolves.toBe(true);
    expect(stubs.submit).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({ threadId: 'thread-2', prompt: 'hi' });
  });

  it('refuses a blank thread id or blank text with a false promise', async () => {
    const answers = [
      sendPromptTo('', 'hi'),
      sendPromptTo('   ', 'hi'),
      sendPromptTo('thread-2', '   '),
    ];
    for (const answer of answers) {
      expect(answer).toBeInstanceOf(Promise);
      await expect(answer).resolves.toBe(false);
    }
    expect(stubs.launchCommitted).not.toHaveBeenCalled();
    expect(stubs.submit).not.toHaveBeenCalled();
    expect(stubs.reportUnscoped).not.toHaveBeenCalled();
  });

  it('resolves false when the launch gate rejects', async () => {
    const rolledBack = new Error('launch rolled back');
    stubs.launchCommitted.mockRejectedValueOnce(rolledBack);
    await expect(sendPromptTo('thread-2', 'hi')).resolves.toBe(false);
    expect(stubs.submit).not.toHaveBeenCalled();
    expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1);
    expect(stubs.reportUnscoped).toHaveBeenCalledWith(rolledBack);
  });

  it('resolves false when the launch gate throws', async () => {
    const broken = new Error('no launch gate');
    stubs.launchCommitted.mockImplementationOnce(() => {
      throw broken;
    });
    await expect(sendPromptTo('thread-2', 'hi')).resolves.toBe(false);
    expect(stubs.submit).not.toHaveBeenCalled();
    expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1);
    expect(stubs.reportUnscoped).toHaveBeenCalledWith(broken);
  });

  it('resolves false and reports when the outbox send rejects', async () => {
    const refused = new Error('compose_send failed');
    stubs.submit.mockImplementationOnce(() => Promise.reject(refused));
    await expect(sendPromptTo('thread-2', 'hi')).resolves.toBe(false);
    expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1);
    expect(stubs.reportUnscoped).toHaveBeenCalledWith(refused);
  });

  it('resolves false and reports when the outbox send throws synchronously', async () => {
    const crashed = new Error('outbox is broken');
    stubs.submit.mockImplementationOnce(() => {
      throw crashed;
    });
    await expect(sendPromptTo('thread-2', 'hi')).resolves.toBe(false);
    expect(stubs.reportUnscoped).toHaveBeenCalledTimes(1);
    expect(stubs.reportUnscoped).toHaveBeenCalledWith(crashed);
  });
});
