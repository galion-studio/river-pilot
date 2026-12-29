// @vitest-environment jsdom
// Settings → Voice import integration (W10): the real VoiceSettings page with
// the real VoicePersonaImport and VoiceImportCard mounted inside it, against
// the real device-local imports store, voice personas and voice settings.
// Only the loopback clients (voiceApi, hearClient) and the heavy bench
// children are stubbed, so nothing contacts 127.0.0.1:7891 or 7895 and any
// attempt to fetch fails the test. localStorage is cleared and the module
// cache reset per test, like a newly opened window.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HearHealth } from '../src/hearClient';
import type { VoiceHealth } from '../src/voiceApi';

const IMPORTS_KEY = 'riverPilot.voice.imports.v1';
const VOICE_KEY = 'riverPilot.voice.v1';

// The loopback clients are stubbed: the real 127.0.0.1:7891 and 7895 daemons
// are never contacted.
const voiceApi = vi.hoisted(() => ({
  voiceHealth: vi.fn<(url: string, timeoutMs?: number) => Promise<VoiceHealth | null>>(),
  voiceSetMic: vi.fn<(url: string, muted: boolean) => Promise<boolean>>(),
  voiceSay: vi.fn<(url: string, text: string) => Promise<ArrayBuffer | null>>(),
}));
const hearApi = vi.hoisted(() => ({
  hearHealth: vi.fn<(url: string, timeoutMs?: number) => Promise<HearHealth | null>>(),
}));

vi.mock('../src/voiceApi', () => ({
  voiceHealth: voiceApi.voiceHealth,
  voiceSetMic: voiceApi.voiceSetMic,
  voiceSay: voiceApi.voiceSay,
}));

vi.mock('../src/hearClient', () => ({
  hearHealth: hearApi.hearHealth,
}));

// The bench cards and diagram have their own tests; here they stand in as
// plain elements so the real import cards are what this page exercises.
vi.mock('../src/VoiceFlowDiagram', () => ({
  VoiceFlowDiagram: () => <div data-testid="voice-flow-diagram" />,
}));

vi.mock('../src/VoiceTestSay', () => ({
  VoiceTestSay: () => <div data-testid="voice-test-say" />,
}));

vi.mock('../src/VoiceTestMic', () => ({
  VoiceTestMic: () => <div data-testid="voice-test-mic" />,
}));

const PERSONA = {
  id: 'imported-one',
  name: 'Imported One',
  tag: 'Test persona',
  description: 'A persona for the import integration test.',
  register: 'Speak plainly, in short sentences.',
};

const VOICE = {
  name: 'My Voice',
  mouth: 'chatterbox',
  voice: 'chatterbox',
  url: 'http://127.0.0.1:7891',
};

let container: HTMLDivElement;
let root: Root;
let fetchCalls: string[];
let state: typeof import('../src/voiceState');
let imports: typeof import('../src/voiceImports');
let personas: typeof import('../src/voicePersonas');
let VoiceSettings: typeof import('../src/VoiceSettings').VoiceSettings;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  localStorage.clear();
  fetchCalls = [];
  vi.stubGlobal('fetch', (url: string) => {
    fetchCalls.push(String(url));
    throw new Error(`unexpected fetch: ${url}`);
  });
  voiceApi.voiceHealth.mockReset();
  voiceApi.voiceHealth.mockResolvedValue({ ok: true, service: 'voice-serve', mouth: 'piper' });
  voiceApi.voiceSetMic.mockReset();
  voiceApi.voiceSetMic.mockResolvedValue(true);
  voiceApi.voiceSay.mockReset();
  voiceApi.voiceSay.mockResolvedValue(null);
  hearApi.hearHealth.mockReset();
  hearApi.hearHealth.mockResolvedValue({ ok: true, service: 'river-pilot-hear' });
  vi.resetModules();
  state = await import('../src/voiceState');
  imports = await import('../src/voiceImports');
  personas = await import('../src/voicePersonas');
  ({ VoiceSettings } = await import('../src/VoiceSettings'));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount() {
  await act(async () => root.render(<VoiceSettings />));
  await settle();
}

async function click(target: HTMLButtonElement) {
  await act(async () => target.click());
}

/** Picks a file at the hidden input: a fake File whose text() answers `answer`. */
async function pick(input: HTMLInputElement, answer: string | Error, name = 'file.json') {
  const file = {
    name,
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

const personaSection = () => container.querySelector<HTMLElement>('section.voice-persona-import')!;
const voiceSection = () => container.querySelector<HTMLElement>('section.voice-import-card')!;
const personaInput = () => personaSection().querySelector<HTMLInputElement>('input[type="file"]')!;
const voiceInput = () => voiceSection().querySelector<HTMLInputElement>('input[type="file"]')!;
const personaStatus = () => personaSection().querySelector<HTMLElement>('[role="status"]')!;
const voiceStatus = () => voiceSection().querySelector<HTMLElement>('[role="status"]')!;
const personaAlert = () => personaSection().querySelector<HTMLElement>('[role="alert"]');
const voiceAlert = () => voiceSection().querySelector<HTMLElement>('[role="alert"]');
const personaRows = () => [...personaSection().querySelectorAll<HTMLLIElement>('li')];
const voiceRows = () => [...voiceSection().querySelectorAll<HTMLLIElement>('li')];

function rowButton(row: HTMLElement, text: string): HTMLButtonElement {
  const found = [...row.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no ${text} button in the row`);
  return found;
}

function personaRadio(value: string): HTMLInputElement {
  const found = [
    ...container.querySelectorAll<HTMLInputElement>('input[name="voice-persona"]'),
  ].find((input) => input.value === value);
  if (!found) throw new Error(`no persona radio for ${value}`);
  return found;
}

function personaParseError(text: string): string {
  const parsed = imports.parsePersona(text);
  if (!('error' in parsed)) throw new Error('expected a persona parse error');
  return parsed.error;
}

function voiceParseError(text: string): string {
  const parsed = imports.parseVoiceCard(text);
  if (!('error' in parsed)) throw new Error('expected a voice card parse error');
  return parsed.error;
}

describe('Settings → Voice import integration', () => {
  it('mounts the real import persona and import voice cards inside the settings page', async () => {
    await mount();

    expect(personaSection()).toBeTruthy();
    expect(voiceSection()).toBeTruthy();
    expect(personaSection().querySelector('button[aria-label="Import persona…"]')).not.toBeNull();
    expect(voiceSection().querySelector('button[aria-label="Import voice…"]')).not.toBeNull();
    expect(personaInput().getAttribute('accept')).toBe('.json,application/json');
    expect(voiceInput().getAttribute('accept')).toBe('.json,application/json');
    expect(personaStatus().textContent).toBe('');
    expect(voiceStatus().textContent).toBe('');
    expect(personaAlert()).toBeNull();
    expect(voiceAlert()).toBeNull();
    expect(personaSection().textContent).toContain('No imported personas.');
    expect(voiceSection().textContent).toContain('No imported voices yet.');
    expect(voiceSection().textContent).toContain('VOICE_PIPER_MODEL');
    expect(voiceApi.voiceHealth).toHaveBeenCalled();
    expect(fetchCalls).toEqual([]);
  });

  it('imports a persona through the file input, lists it, and resolves it in voicePersona and allPersonas', async () => {
    await mount();
    expect(personas.allPersonas().map((persona) => persona.id)).toEqual(['galion-one']);
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(1);
    expect(personas.voicePersona('imported-one').id).toBe('galion-one');

    await pick(personaInput(), JSON.stringify(PERSONA));

    expect(personaStatus().textContent).toBe('Imported persona Imported One.');
    expect(personaAlert()).toBeNull();
    const rows = personaRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Imported One');
    expect(rows[0].textContent).toContain('imported-one');
    expect(rowButton(rows[0], 'Remove').getAttribute('aria-label')).toBe('Remove Imported One');
    expect(personaInput().value).toBe('');
    expect(container.querySelectorAll('section.voice-persona-import li')).toHaveLength(1);

    const stored = JSON.parse(localStorage.getItem(IMPORTS_KEY) ?? 'null') as {
      personas: { id: string }[];
      voices: unknown[];
    };
    expect(stored.personas.map((persona) => persona.id)).toEqual(['imported-one']);
    expect(stored.voices).toEqual([]);

    // voicePersona resolves the imported persona; allPersonas appends it
    // after the built-in product persona.
    expect(imports.importedPersonas().map((persona) => persona.id)).toEqual(['imported-one']);
    expect(personas.voicePersona('imported-one')).toEqual({
      id: 'imported-one',
      name: 'Imported One',
      tag: 'Test persona',
      description: 'A persona for the import integration test.',
      register: 'Speak plainly, in short sentences.',
      internal: false,
    });
    expect(personas.allPersonas().map((persona) => persona.id)).toEqual([
      'galion-one',
      'imported-one',
    ]);

    // The real Settings persona radios follow the imports store live, and
    // selecting the imported persona saves it in the voice store.
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[name="voice-persona"]')];
    expect(radios.map((radio) => radio.value)).toEqual(['galion-one', 'imported-one']);
    const imported = personaRadio('imported-one');
    expect(imported.closest('label')?.textContent).toContain('Imported One');
    await act(async () => imported.click());
    expect(state.voiceStore.get().persona).toBe('imported-one');
  });

  it('carries an internal imported persona into the Settings radios with its badge', async () => {
    await mount();
    const internalPersona = {
      ...PERSONA,
      id: 'imported-internal',
      name: 'Imported Internal',
      internal: true,
    };

    await pick(personaInput(), JSON.stringify(internalPersona));

    expect(personaStatus().textContent).toBe('Imported persona Imported Internal.');
    const resolved = personas.voicePersona('imported-internal');
    expect(resolved.internal).toBe(true);
    expect(resolved.name).toBe('Imported Internal');
    expect(
      personas
        .allPersonas()
        .some((persona) => persona.id === 'imported-internal' && persona.internal),
    ).toBe(true);
    const label = personaRadio('imported-internal').closest('label')?.textContent ?? '';
    expect(label).toContain('Imported Internal');
    expect(label).toContain('Internal');
    expect(label).toContain('admin testing only');
  });

  it('imports a voice card through the file input, lists it, and Use changes mouth, voice and url', async () => {
    await mount();
    expect(state.voiceStore.get()).toMatchObject({
      mouth: 'piper',
      voice: 'en_US-ljspeech-medium',
      url: 'http://127.0.0.1:7891',
    });

    await pick(voiceInput(), JSON.stringify(VOICE));

    expect(voiceStatus().textContent).toBe('Imported voice My Voice.');
    expect(voiceAlert()).toBeNull();
    const rows = voiceRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('My Voice');
    expect(rows[0].textContent).toContain('chatterbox');
    expect(rows[0].textContent).toContain('http://127.0.0.1:7891');
    expect(rowButton(rows[0], 'Use').getAttribute('aria-label')).toBe('Use My Voice');
    expect(rowButton(rows[0], 'Remove').getAttribute('aria-label')).toBe('Remove My Voice');
    expect(voiceInput().value).toBe('');

    const storedVoices = imports.importedVoices();
    expect(storedVoices).toHaveLength(1);
    expect(storedVoices[0]).toMatchObject({
      id: 'my-voice',
      name: 'My Voice',
      mouth: 'chatterbox',
      voice: 'chatterbox',
      url: 'http://127.0.0.1:7891',
    });
    // Nothing is applied until Use is pressed.
    expect(state.voiceStore.get().mouth).toBe('piper');
    expect(state.voiceStore.get().voice).toBe('en_US-ljspeech-medium');

    await click(rowButton(rows[0], 'Use'));

    const applied = state.voiceStore.get();
    expect(applied.mouth).toBe('chatterbox');
    expect(applied.voice).toBe('chatterbox');
    expect(applied.url).toBe('http://127.0.0.1:7891');
    // Use changes only the voice fields; the rest of the settings stay.
    expect(applied.persona).toBe('galion-one');
    expect(applied.autoSpeak).toBe(false);
    expect(applied.muted).toBe(true);
    const mouthRadio = [
      ...container.querySelectorAll<HTMLInputElement>('input[name="voice-mouth"]'),
    ].find((radio) => radio.value === 'chatterbox')!;
    expect(mouthRadio.checked).toBe(true);
    const storedVoice = JSON.parse(localStorage.getItem(VOICE_KEY) ?? 'null') as {
      mouth?: string;
      voice?: string;
      url?: string;
    };
    expect(storedVoice).toMatchObject({
      mouth: 'chatterbox',
      voice: 'chatterbox',
      url: 'http://127.0.0.1:7891',
    });
  });

  it('removes both imported persona and voice and returns to the built-in fallback state', async () => {
    await mount();
    await pick(personaInput(), JSON.stringify(PERSONA));
    await pick(voiceInput(), JSON.stringify(VOICE));
    expect(personaRows()).toHaveLength(1);
    expect(voiceRows()).toHaveLength(1);
    expect(personas.allPersonas().map((persona) => persona.id)).toEqual([
      'galion-one',
      'imported-one',
    ]);
    const both = JSON.parse(localStorage.getItem(IMPORTS_KEY) ?? 'null') as {
      personas: { id: string }[];
      voices: { id: string }[];
    };
    expect(both.personas.map((persona) => persona.id)).toEqual(['imported-one']);
    expect(both.voices.map((voice) => voice.id)).toEqual(['my-voice']);

    await click(rowButton(personaRows()[0], 'Remove'));

    expect(personaRows()).toHaveLength(0);
    expect(personaStatus().textContent).toBe('Removed persona Imported One.');
    expect(personaAlert()).toBeNull();
    expect(personaSection().textContent).toContain('No imported personas.');
    expect(imports.importedPersonas()).toEqual([]);
    expect(personas.allPersonas().map((persona) => persona.id)).toEqual(['galion-one']);
    expect(personas.voicePersona('imported-one')).toMatchObject({
      id: 'galion-one',
      name: 'Galion One',
    });
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[name="voice-persona"]')];
    expect(radios.map((radio) => radio.value)).toEqual(['galion-one']);
    expect(radios[0].checked).toBe(true);

    await click(rowButton(voiceRows()[0], 'Remove'));

    expect(voiceRows()).toHaveLength(0);
    expect(voiceStatus().textContent).toBe('');
    expect(voiceAlert()).toBeNull();
    expect(voiceSection().textContent).toContain('No imported voices yet.');
    expect(imports.importedVoices()).toEqual([]);
    const stored = JSON.parse(localStorage.getItem(IMPORTS_KEY) ?? 'null') as {
      personas: unknown[];
      voices: unknown[];
    };
    expect(stored).toEqual({ personas: [], voices: [] });
  });

  it('shows alerts for bad persona files and stores nothing', async () => {
    await mount();
    const badTexts = [
      'not json at all',
      JSON.stringify({ hello: 'world' }),
      JSON.stringify({ ...PERSONA, id: 'galion-one' }),
      JSON.stringify({ ...PERSONA, id: 'Not An Id' }),
      JSON.stringify({ ...PERSONA, name: '' }),
      JSON.stringify({ ...PERSONA, register: '' }),
      JSON.stringify(PERSONA) + ' '.repeat(70 * 1024),
    ];

    for (const text of badTexts) {
      await pick(personaInput(), text);
      const line = personaAlert();
      expect(line).toBeTruthy();
      expect(line!.textContent).toBe(personaParseError(text));
      expect(line!.textContent!.length).toBeGreaterThan(0);
      expect(personaStatus().textContent).toBe('');
      expect(personaRows()).toHaveLength(0);
      expect(imports.importedPersonas()).toEqual([]);
      expect(localStorage.getItem(IMPORTS_KEY)).toBeNull();
    }

    // An unreadable file shows its alert too.
    await pick(personaInput(), new Error('disk error'));
    expect(personaAlert()?.textContent).toBe('Could not read the file.');
    expect(personaStatus().textContent).toBe('');
    expect(personaRows()).toHaveLength(0);
    expect(localStorage.getItem(IMPORTS_KEY)).toBeNull();

    expect(personas.allPersonas().map((persona) => persona.id)).toEqual(['galion-one']);
    expect(personas.voicePersona('imported-one').id).toBe('galion-one');
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(1);
  });

  it('shows alerts for bad voice cards and stores nothing', async () => {
    await mount();
    const badTexts = [
      'not json at all',
      JSON.stringify({ mouth: 'piper', url: 'http://127.0.0.1:7891' }),
      JSON.stringify({ name: 'No Url' }),
      JSON.stringify({ name: 'Elsewhere', mouth: 'piper', url: 'http://192.168.1.50:7891' }),
      JSON.stringify({ name: 'Https', mouth: 'piper', url: 'https://127.0.0.1:7891' }),
      JSON.stringify({ name: 'Bad Mouth', mouth: 'espeak', url: 'http://127.0.0.1:7891' }),
      JSON.stringify(VOICE) + ' '.repeat(70 * 1024),
    ];

    for (const text of badTexts) {
      await pick(voiceInput(), text);
      const line = voiceAlert();
      expect(line).toBeTruthy();
      expect(line!.textContent).toBe(voiceParseError(text));
      expect(line!.textContent!.length).toBeGreaterThan(0);
      expect(voiceStatus().textContent).toBe('');
      expect(voiceRows()).toHaveLength(0);
      expect(imports.importedVoices()).toEqual([]);
      expect(localStorage.getItem(IMPORTS_KEY)).toBeNull();
    }

    // An unreadable file shows its alert too.
    await pick(voiceInput(), new Error('disk error'));
    expect(voiceAlert()?.textContent).toBe('Could not read the file.');
    expect(voiceStatus().textContent).toBe('');
    expect(voiceRows()).toHaveLength(0);
    expect(localStorage.getItem(IMPORTS_KEY)).toBeNull();

    // The voice settings are untouched by a bad card.
    expect(state.voiceStore.get()).toMatchObject({
      mouth: 'piper',
      voice: 'en_US-ljspeech-medium',
      url: 'http://127.0.0.1:7891',
    });
    expect(fetchCalls).toEqual([]);
  });

  it('rejects importing the same persona or voice twice and keeps one entry each', async () => {
    await mount();
    await pick(personaInput(), JSON.stringify(PERSONA));
    await pick(personaInput(), JSON.stringify(PERSONA));
    expect(personaAlert()?.textContent).toBe('A persona with this id is already imported.');
    expect(personaStatus().textContent).toBe('');
    expect(personaRows()).toHaveLength(1);
    expect(imports.importedPersonas()).toHaveLength(1);

    await pick(voiceInput(), JSON.stringify(VOICE));
    await pick(voiceInput(), JSON.stringify(VOICE));
    expect(voiceAlert()?.textContent).toBe('A voice with this id is already imported.');
    expect(voiceStatus().textContent).toBe('');
    expect(voiceRows()).toHaveLength(1);
    expect(imports.importedVoices()).toHaveLength(1);

    const stored = JSON.parse(localStorage.getItem(IMPORTS_KEY) ?? 'null') as {
      personas: { id: string }[];
      voices: { id: string }[];
    };
    expect(stored.personas.map((persona) => persona.id)).toEqual(['imported-one']);
    expect(stored.voices.map((voice) => voice.id)).toEqual(['my-voice']);
  });
});
