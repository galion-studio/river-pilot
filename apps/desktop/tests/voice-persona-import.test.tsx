// @vitest-environment jsdom
// Settings → Voice's persona import card, rendered for real against the
// device-local imports store. The picked file is a File-like stub whose
// text() answers the JSON a test hands it; nothing leaves jsdom.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoicePersonaImport } from '../src/VoicePersonaImport';
import {
  addImportedPersona,
  importedPersonas,
  parsePersona,
  removeImportedPersona,
} from '../src/voiceImports';

const spies = vi.hoisted(() => ({ unsubscribed: 0 }));

vi.mock('../src/voiceImports', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/voiceImports')>();
  return {
    ...actual,
    subscribeImports: (listener: () => void) => {
      const unsubscribe = actual.subscribeImports(listener);
      return () => {
        spies.unsubscribed += 1;
        unsubscribe();
      };
    },
  };
});

const PERSONA = {
  id: 'imported-one',
  name: 'Imported One',
  tag: 'Test persona',
  description: 'A persona for the import test.',
  register: 'Speak plainly in short sentences.',
};

const SECOND = {
  ...PERSONA,
  id: 'imported-two',
  name: 'Imported Two',
};

const PERSONA_JSON = JSON.stringify(PERSONA);

/** The error message `parsePersona` gives for `text`, failing when it parses. */
function parseError(text: string): string {
  const parsed = parsePersona(text) as { persona?: unknown; error?: string };
  if (parsed.persona !== undefined || typeof parsed.error !== 'string') {
    throw new Error('expected a parse error');
  }
  return parsed.error;
}

let container: HTMLDivElement;
let root: Root;
let rootMounted: boolean;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  spies.unsubscribed = 0;
  removeImportedPersona(PERSONA.id);
  removeImportedPersona(SECOND.id);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  rootMounted = true;
});

afterEach(async () => {
  if (rootMounted) await act(async () => root.unmount());
  rootMounted = false;
  container.remove();
  removeImportedPersona(PERSONA.id);
  removeImportedPersona(SECOND.id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<VoicePersonaImport />));
}

const button = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Import persona…"]')!;
const fileInput = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;
const status = () => container.querySelector<HTMLElement>('[role="status"]')!;
const alert = () => container.querySelector<HTMLElement>('[role="alert"]');
const removeButton = (name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!;
const rows = () => [...container.querySelectorAll<HTMLLIElement>('li')];

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Picks a file at the hidden input: a File-like whose text() answers `answer`. */
async function choose(input: HTMLInputElement, answer: string | Error) {
  const file = {
    name: 'persona.json',
    type: 'application/json',
    text: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

async function click(target: HTMLButtonElement) {
  await act(async () => target.click());
}

/** Records every write to the input's value, so the clear can be seen in jsdom. */
function trackValue(input: HTMLInputElement): string[] {
  const writes: string[] = [];
  let current = 'persona.json';
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => current,
    set: (next: string) => {
      writes.push(next);
      current = next;
    },
  });
  return writes;
}

describe('VoicePersonaImport', () => {
  it('renders the import button, a hidden JSON file input and an empty status', async () => {
    await mount();
    expect(button().textContent).toBe('Import persona…');
    expect(button().getAttribute('aria-label')).toBe('Import persona…');
    expect(button().getAttribute('type')).toBe('button');

    const input = fileInput();
    expect(input).toBeTruthy();
    expect(input.getAttribute('accept')).toBe('.json,application/json');
    expect(input.style.display).toBe('none');

    expect(status().textContent).toBe('');
    expect(alert()).toBeNull();
    expect(container.textContent).toContain('No imported personas.');
    expect(rows()).toHaveLength(0);
  });

  it('opens the file picker when "Import persona…" is clicked', async () => {
    await mount();
    const input = fileInput();
    const open = vi.spyOn(input, 'click').mockImplementation(() => {});
    await click(button());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('imports a persona file, shows the status, lists it and clears the input', async () => {
    await mount();
    const input = fileInput();
    const writes = trackValue(input);
    await choose(input, PERSONA_JSON);

    expect(status().textContent).toBe('Imported persona Imported One.');
    expect(alert()).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Imported One');
    expect(rows()[0].textContent).toContain('imported-one');
    expect(removeButton('Imported One').textContent).toBe('Remove');
    expect(container.textContent).not.toContain('No imported personas.');
    // The input is cleared so the same file can be picked again.
    expect(writes).toContain('');
    expect(input.value).toBe('');
    expect(importedPersonas().map((persona) => persona.id)).toContain('imported-one');
  });

  it('shows the parse error in an alert when the file is not valid JSON', async () => {
    await mount();
    await choose(fileInput(), 'not json at all');

    const line = alert();
    expect(line).toBeTruthy();
    expect(line!.textContent).toBe(parseError('not json at all'));
    expect(status().textContent).toBe('');
    expect(rows()).toHaveLength(0);
    expect(importedPersonas().map((persona) => persona.id)).not.toContain('imported-one');
  });

  it('shows the parse error for a JSON object that is not a persona', async () => {
    await mount();
    await choose(fileInput(), JSON.stringify({ hello: 'world' }));

    const line = alert();
    expect(line).toBeTruthy();
    expect(line!.textContent).toBe(parseError(JSON.stringify({ hello: 'world' })));
    expect(status().textContent).toBe('');
    expect(rows()).toHaveLength(0);
  });

  it('rejects a duplicate import with an alert and keeps one row', async () => {
    await mount();
    const input = fileInput();
    await choose(input, PERSONA_JSON);
    expect(status().textContent).toBe('Imported persona Imported One.');
    expect(alert()).toBeNull();

    await choose(input, PERSONA_JSON);
    expect(alert()?.textContent).toBe('A persona with this id is already imported.');
    expect(status().textContent).toBe('');
    expect(rows()).toHaveLength(1);
    expect(importedPersonas().filter((persona) => persona.id === 'imported-one')).toHaveLength(1);
  });

  it('removes an imported persona with its Remove button', async () => {
    await mount();
    await choose(fileInput(), PERSONA_JSON);
    expect(rows()).toHaveLength(1);

    await click(removeButton('Imported One'));
    expect(rows()).toHaveLength(0);
    expect(container.textContent).toContain('No imported personas.');
    expect(status().textContent).toBe('Removed persona Imported One.');
    expect(importedPersonas().map((persona) => persona.id)).not.toContain('imported-one');
  });

  it('shows an alert when the file cannot be read', async () => {
    await mount();
    await choose(fileInput(), new Error('unreadable'));

    expect(alert()?.textContent).toBe('Could not read the file.');
    expect(status().textContent).toBe('');
    expect(rows()).toHaveLength(0);
  });

  it('follows imports made elsewhere and unsubscribes on unmount', async () => {
    await mount();
    expect(rows()).toHaveLength(0);

    await act(async () => {
      addImportedPersona({ ...SECOND, internal: false });
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Imported Two');
    expect(spies.unsubscribed).toBe(0);

    await act(async () => root.unmount());
    rootMounted = false;
    expect(spies.unsubscribed).toBe(1);
    // A change after unmount is harmless: the card's listener is gone.
    expect(() => removeImportedPersona(SECOND.id)).not.toThrow();
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });
});
