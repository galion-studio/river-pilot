// @vitest-environment jsdom
// Settings → Voice's import-voice card, rendered for real against the
// device-local imports store. Nothing here reaches the network: a voice card
// is a JSON file picked through the hidden file input, parsed by voiceImports,
// kept in localStorage, and applied to voiceStore with Use.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceImportCard } from '../src/VoiceImportCard';
import { importedVoices, removeImportedVoice } from '../src/voiceImports';
import { VOICE_DEFAULTS, voiceStore } from '../src/voiceState';

const CARD = {
  name: 'My Voice',
  mouth: 'chatterbox',
  voice: 'chatterbox',
  url: 'http://127.0.0.1:7891',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // Whatever earlier tests left in the device-local stores is cleared first.
  for (const voice of importedVoices()) removeImportedVoice(voice.id);
  localStorage.clear();
  voiceStore.set({
    mouth: VOICE_DEFAULTS.mouth,
    voice: VOICE_DEFAULTS.voice,
    url: VOICE_DEFAULTS.url,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const voice of importedVoices()) removeImportedVoice(voice.id);
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<VoiceImportCard />));
}

const importButton = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Import voice…"]')!;
const fileInput = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;
const status = () => container.querySelector<HTMLElement>('[role="status"]')!;
const alertLine = () => container.querySelector<HTMLElement>('[role="alert"]');
const listItems = () => [
  ...container.querySelectorAll<HTMLLIElement>('ul[aria-label="Imported voices"] li'),
];
const buttonWithText = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === text,
  )!;

/** Picks a file in the hidden input, as the file dialog would. */
async function chooseFile(text: string, name = 'voice.json') {
  const input = fileInput();
  const file = new File([text], name, { type: 'application/json' });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Lets the file reads and the state updates they cause finish. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
}

describe('VoiceImportCard', () => {
  it('renders the import button, a hidden .json file input and the hint', async () => {
    await mount();

    expect(container.querySelector('section.voice-import-card')).toBeTruthy();
    expect(importButton().textContent).toBe('Import voice…');
    expect(fileInput().getAttribute('accept')).toContain('.json');
    expect(fileInput().style.display).toBe('none');
    expect(status().textContent).toBe('');
    expect(alertLine()).toBeNull();
    expect(container.textContent).toContain('VOICE_PIPER_MODEL');
    expect(container.textContent).toContain('VOICE_MOUTH=chatterbox');
    expect(importedVoices()).toEqual([]);
  });

  it('opens the hidden file input from the Import voice button', async () => {
    await mount();
    const open = vi.spyOn(fileInput(), 'click').mockImplementation(() => {});
    await click(importButton());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('imports a valid card through the file input and lists it', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();

    expect(status().textContent).toBe('Imported voice My Voice.');
    expect(alertLine()).toBeNull();
    expect(fileInput().value).toBe('');

    const stored = importedVoices();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      name: 'My Voice',
      mouth: 'chatterbox',
      voice: 'chatterbox',
      url: 'http://127.0.0.1:7891',
    });

    const items = listItems();
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('My Voice');
    expect(items[0].textContent).toContain('chatterbox · chatterbox · http://127.0.0.1:7891');
    expect(items[0].querySelector('button[aria-label="Use My Voice"]')?.textContent).toBe('Use');
    expect(items[0].querySelector('button[aria-label="Remove My Voice"]')?.textContent).toBe(
      'Remove',
    );
  });

  it('keeps an imported voice listed after the card is mounted again', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();

    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();

    expect(container.textContent).toContain('My Voice');
    expect(container.textContent).toContain('chatterbox · chatterbox · http://127.0.0.1:7891');
    // The status line belongs to the import that happened before the remount.
    expect(status().textContent).toBe('');
  });

  it('applies an imported voice to the voice settings with Use', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();
    // Something other than the card, so Use has something to replace.
    voiceStore.set({
      mouth: VOICE_DEFAULTS.mouth,
      voice: 'some-other-voice',
      url: 'http://127.0.0.1:7899',
      autoSpeak: true,
    });

    await click(buttonWithText('Use'));

    const applied = voiceStore.get();
    expect(applied.mouth).toBe('chatterbox');
    expect(applied.voice).toBe('chatterbox');
    expect(applied.url).toBe('http://127.0.0.1:7891');
    // Use changes the voice only; the rest of the settings are left alone.
    expect(applied.autoSpeak).toBe(true);
    expect(applied.persona).toBe(VOICE_DEFAULTS.persona);
    expect(applied.muted).toBe(VOICE_DEFAULTS.muted);
    expect(status().textContent).toBe('Imported voice My Voice.');
  });

  it('removes an imported voice with Remove', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();
    expect(container.textContent).toContain('My Voice');

    await click(buttonWithText('Remove'));

    expect(container.textContent).not.toContain('My Voice');
    expect(container.querySelector('ul[aria-label="Imported voices"]')).toBeNull();
    expect(importedVoices()).toEqual([]);
    expect(status().textContent).toBe('');
    expect(alertLine()).toBeNull();
  });

  it('shows an alert for text that is not JSON and adds nothing', async () => {
    await mount();
    await chooseFile('not json at all');
    await settle();

    const alert = alertLine();
    expect(alert).toBeTruthy();
    expect(alert!.textContent).toContain('Not a voice card');
    expect(status().textContent).toBe('');
    expect(importedVoices()).toEqual([]);
    expect(listItems()).toHaveLength(0);
  });

  it('shows an alert for a non-loopback url and adds nothing', async () => {
    await mount();
    await chooseFile(
      JSON.stringify({ name: 'Elsewhere Voice', mouth: 'piper', url: 'http://192.168.1.50:7891' }),
    );
    await settle();

    const alert = alertLine();
    expect(alert).toBeTruthy();
    expect(alert!.textContent).toContain('loopback');
    expect(status().textContent).toBe('');
    expect(importedVoices()).toEqual([]);
    expect(container.textContent).not.toContain('Elsewhere Voice');
  });

  it('shows an alert for a file that is not a voice card', async () => {
    await mount();
    await chooseFile(JSON.stringify({ name: 'No URL Voice' }));
    await settle();

    const alert = alertLine();
    expect(alert).toBeTruthy();
    expect(alert!.textContent).toContain('Not a voice card');
    expect(importedVoices()).toEqual([]);
  });

  it('shows an alert when the same voice is imported twice', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();
    expect(status().textContent).toBe('Imported voice My Voice.');

    await chooseFile(JSON.stringify(CARD), 'voice-again.json');
    await settle();

    const alert = alertLine();
    expect(alert).toBeTruthy();
    expect(alert!.textContent).toContain('already imported');
    expect(status().textContent).toBe('');
    expect(importedVoices()).toHaveLength(1);
    expect(listItems()).toHaveLength(1);
  });

  it('imports a second, different voice and applies that one with its own Use', async () => {
    await mount();
    await chooseFile(JSON.stringify(CARD));
    await settle();
    await chooseFile(
      JSON.stringify({
        name: 'Piper Stock',
        mouth: 'piper',
        voice: 'en_US-ljspeech-medium',
        url: 'http://127.0.0.1:7894',
      }),
      'piper.json',
    );
    await settle();

    expect(status().textContent).toBe('Imported voice Piper Stock.');
    expect(importedVoices()).toHaveLength(2);
    const items = listItems();
    expect(items).toHaveLength(2);
    expect(items[1].textContent).toContain('piper · en_US-ljspeech-medium · http://127.0.0.1:7894');

    await click(
      container.querySelector<HTMLButtonElement>('button[aria-label="Use Piper Stock"]')!,
    );

    const applied = voiceStore.get();
    expect(applied.mouth).toBe('piper');
    expect(applied.voice).toBe('en_US-ljspeech-medium');
    expect(applied.url).toBe('http://127.0.0.1:7894');
  });
});
