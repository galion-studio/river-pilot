/**
 * The bridge from the voice-to-voice session (voiceSession.ts) to a thread:
 * a transcribed prompt is submitted as the user's own message in the active
 * thread, through the outbox the composer's Send uses (outbox.ts `submit`).
 *
 * The composer's `submitComposer` (ThreadChat.tsx) sends the text of the
 * thread's draft and takes no text argument, so a voice prompt is not put
 * through it: doing so would overwrite whatever the user is typing. What a
 * send does with a message goes through `submit`, the same call made here
 * with no draft to clear, no attachments and no skills, as `localActions`
 * explains a question from outside the composer (hooks.ts).
 *
 * The focused composer registers itself while it is on screen, which names
 * the live thread. Without it (the chat is not the pane on view), the thread
 * the window has selected takes the prompt, as App.tsx saved it.
 */
import { launchCommitted } from './compose';
import { submit } from './outbox';
import { reportUnscoped } from './report';

/** Where App.tsx keeps the focused thread (written as the selection moves). */
const SELECTED_KEY = 'river-pilot-selected';

let handler: ((text: string) => boolean) | null = null;

/**
 * Installs the sender for the focused composer's thread (`ThreadChat.tsx`
 * registers on mount and unregisters on unmount); `null` clears it.
 */
export function registerSendPrompt(fn: ((text: string) => boolean) | null): void {
  handler = fn;
}

/** The focused thread's id as the window last saved it, or '' when none is selected. */
function activeThread(): string {
  try {
    return localStorage.getItem(SELECTED_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

/**
 * Submits `text` to `threadId` as the user's message, the way the composer's
 * Send does: the outbox shows it at once, keeps it durably, and hands it to
 * the thread's host (`outbox.ts` `submit` -> `compose_send`), which gives it
 * to the agent. Nothing of the composer draft is read or cleared, so text the
 * user is typing stays where it is. Returns false when the thread or the
 * text is blank.
 */
export function sendPromptTo(threadId: string, text: string): boolean {
  const thread = threadId.trim();
  const prompt = text.trim();
  if (!thread || !prompt) return false;
  // As `submitComposer` does before its `submit`: the outbox refuses a send
  // made while this launch can still be rolled back.
  void launchCommitted()
    .then(() =>
      submit(
        {
          id: crypto.randomUUID(),
          threadId: thread,
          prompt,
          skills: [],
          attachments: [],
          delivery: 'steer',
        },
        null,
      ),
    )
    .catch((error: unknown) => reportUnscoped(error));
  return true;
}

/**
 * Submits `text` as the user's message in the active thread, trimmed. The
 * focused composer's sender answers when one is registered (its thread is
 * the live one, and false means it would not take it); otherwise the thread
 * the window has selected takes it. False when the text is blank, when no
 * thread is active, or when the registered sender refused it.
 */
export function sendPrompt(text: string): boolean {
  const prompt = text.trim();
  if (!prompt) return false;
  if (handler) return handler(prompt);
  const thread = activeThread();
  return thread ? sendPromptTo(thread, prompt) : false;
}
