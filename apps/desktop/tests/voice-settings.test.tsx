// @vitest-environment jsdom
// Settings → Voice, rendered against a stubbed loopback voice service. `fetch`
// is stubbed so the real 127.0.0.1:7891 daemon is never contacted. `voiceState`
// reads localStorage when it is first imported, so each test clears storage,
// resets the module cache and imports the page fresh, like a newly opened
// window.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HearHealth } from '../src/hearClient';

const STORAGE_KEY = 'riverPilot.voice.v1';

// The ear health poll: hearHealth is stubbed so nothing contacts 127.0.0.1:7895.
const hearApi = vi.hoisted(() => ({
  hearHealth: vi.fn<(url: string) => Promise<HearHealth | null>>(),
}));

vi.mock('../src/hearClient', () => ({
  hearHealth: hearApi.hearHealth,
}));

// The bench cards have their own tests; here they stand in as plain elements
// that record the props the page hands them.
vi.mock('../src/VoiceFlowDiagram', () => ({
  VoiceFlowDiagram: (props: { mic: string; ear: string; mouth: string; voice: string }) => (
    <div
      data-testid="voice-flow-diagram"
      data-mic={props.mic}
      data-ear={props.ear}
      data-mouth={props.mouth}
      data-voice={props.voice}
    />
  ),
}));

vi.mock('../src/VoiceTestSay', () => ({
  VoiceTestSay: (props: { url: string; mouth: string; voice: string }) => (
    <div
      data-testid="voice-test-say"
      data-url={props.url}
      data-mouth={props.mouth}
      data-voice={props.voice}
    />
  ),
}));

vi.mock('../src/VoiceTestMic', () => ({
  VoiceTestMic: (props: { hearUrl: string }) => (
    <div data-testid="voice-test-mic" data-hear-url={props.hearUrl} />
  ),
}));

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A stand-in for a response from the loopback voice service. */
function reply(ok: boolean, body: unknown = {}): Response {
  return {
    ok,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

let container: HTMLDivElement;
let root: Root;
let state: typeof import('../src/voiceState');
let imports: typeof import('../src/voiceImports');
let VoiceSettings: typeof import('../src/VoiceSettings').VoiceSettings;
let fetchCalls: { url: string; init?: RequestInit }[];
let onHealth: () => Promise<Response>;
let onMic: () => Promise<Response>;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  localStorage.clear();
  fetchCalls = [];
  onHealth = async () => reply(true, { ok: true, service: 'voice-serve' });
  onMic = async () => reply(true, {});
  hearApi.hearHealth.mockReset();
  hearApi.hearHealth.mockResolvedValue({ ok: true });
  const fetchStub: Fetch = (url, init) => {
    fetchCalls.push({ url, init });
    if (url.endsWith('/health')) return onHealth();
    if (url.endsWith('/mic')) return onMic();
    throw new Error(`unexpected fetch: ${url}`);
  };
  vi.stubGlobal('fetch', fetchStub);
  vi.resetModules();
  state = await import('../src/voiceState');
  imports = await import('../src/voiceImports');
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

async function mount() {
  await act(async () => root.render(<VoiceSettings />));
}

/** Let the stubbed fetch promises and the state updates they cause finish. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const status = () => container.querySelector<HTMLElement>('[role="status"]')!;
const alert = () => container.querySelector<HTMLElement>('[role="alert"]');
const urlInput = () => container.querySelector<HTMLInputElement>('input[inputmode="url"]')!;
const micButton = () => container.querySelector<HTMLButtonElement>('.voice-mic button')!;
const checkbox = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const diagram = () => container.querySelector<HTMLElement>('[data-testid="voice-flow-diagram"]')!;
const sayCard = () => container.querySelector<HTMLElement>('[data-testid="voice-test-say"]')!;
const micCard = () => container.querySelector<HTMLElement>('[data-testid="voice-test-mic"]')!;

function radio(group: 'voice-persona' | 'voice-mouth', label: string): HTMLInputElement {
  const found = [...container.querySelectorAll<HTMLInputElement>(`input[name="${group}"]`)].find(
    (input) => input.closest('label')?.textContent?.includes(label),
  );
  if (!found) throw new Error(`no ${group} radio labelled ${label}`);
  return found;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function blur(input: HTMLInputElement) {
  await act(async () => {
    input.focus();
    input.blur();
  });
}

describe('VoiceSettings', () => {
  it('shows it is checking, then ready with what the service reports', async () => {
    const health = deferred<Response>();
    onHealth = () => health.promise;
    await mount();
    expect(status().textContent).toBe('Checking the voice service…');
    expect(fetchCalls.map((call) => call.url)).toEqual(['http://127.0.0.1:7891/health']);

    health.resolve(
      reply(true, { ok: true, service: 'voice-serve', version: '0.2.0', mouth: 'piper' }),
    );
    await settle();
    expect(status().textContent).toBe('Voice service ready · version 0.2.0 · mouth piper');
  });

  it('shows the service offline when health is null', async () => {
    onHealth = async () => {
      throw new TypeError('connection refused');
    };
    await mount();
    await settle();
    expect(status().textContent).toBe('Voice service offline');
  });

  it('lists the product persona radio checked and no other persona', async () => {
    await mount();
    await settle();
    expect(state.voiceStore.get().persona).toBe('galion-one');
    expect(radio('voice-persona', 'Galion One').checked).toBe(true);
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(1);
  });

  it('selects Chatterbox from the mouth radio and checks it', async () => {
    await mount();
    await settle();
    expect(state.voiceStore.get().mouth).toBe('piper');
    expect(radio('voice-mouth', 'Piper').checked).toBe(true);
    expect(radio('voice-mouth', 'Chatterbox').checked).toBe(false);

    await act(async () => radio('voice-mouth', 'Chatterbox').click());
    expect(state.voiceStore.get().mouth).toBe('chatterbox');
    expect(radio('voice-mouth', 'Chatterbox').checked).toBe(true);
    expect(radio('voice-mouth', 'Piper').checked).toBe(false);
  });

  it('rejects an https URL inline and never saves it', async () => {
    await mount();
    await settle();
    expect(urlInput().value).toBe('http://127.0.0.1:7891');
    expect(alert()).toBeNull();

    await type(urlInput(), 'https://127.0.0.1:7892');
    expect(urlInput().value).toBe('https://127.0.0.1:7892');
    expect(urlInput().getAttribute('aria-invalid')).toBe('true');
    expect(alert()?.textContent).toBe('Enter a loopback address, such as http://127.0.0.1:7891.');
    expect(state.voiceStore.get().url).toBe('http://127.0.0.1:7891');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(fetchCalls.every((call) => call.url.startsWith('http://127.0.0.1:7891/'))).toBe(true);

    await blur(urlInput());
    expect(urlInput().value).toBe('http://127.0.0.1:7891');
    expect(alert()).toBeNull();
    expect(state.voiceStore.get().url).toBe('http://127.0.0.1:7891');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('saves a loopback http URL and settles the field on blur', async () => {
    await mount();
    await settle();
    const input = urlInput();
    await type(input, 'https://127.0.0.1:7892');
    expect(alert()).not.toBeNull();

    await type(input, 'http://127.0.0.1:7892');
    expect(alert()).toBeNull();
    expect(urlInput().value).toBe('http://127.0.0.1:7892');
    await blur(urlInput());
    expect(state.voiceStore.get().url).toBe('http://127.0.0.1:7892');
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as {
      url?: string;
    };
    expect(saved.url).toBe('http://127.0.0.1:7892');
  });

  it('holds a typed loopback URL as a draft until blur, never saving a prefix', async () => {
    await mount();
    await settle();
    const input = urlInput();
    for (const prefix of ['http://127.0.0.1:789', 'http://127.0.0.1:7893']) {
      await type(input, prefix);
      expect(state.voiceStore.get().url).toBe('http://127.0.0.1:7891');
    }
    expect(fetchCalls.every((call) => call.url.startsWith('http://127.0.0.1:7891/'))).toBe(true);
    await blur(urlInput());
    expect(state.voiceStore.get().url).toBe('http://127.0.0.1:7893');
  });

  it('toggles muted from the mic button and POSTs the flag to the service', async () => {
    await mount();
    await settle();
    expect(state.voiceStore.get().muted).toBe(true);
    expect(micButton().textContent).toBe('Unmute mic');
    expect(micButton().getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('microphone is muted');

    await act(async () => micButton().click());
    await settle();
    expect(state.voiceStore.get().muted).toBe(false);
    expect(micButton().textContent).toBe('Mute mic');
    expect(micButton().getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).toContain('listens through the microphone');

    await act(async () => micButton().click());
    await settle();
    expect(state.voiceStore.get().muted).toBe(true);
    expect(micButton().textContent).toBe('Unmute mic');
    expect(micButton().getAttribute('aria-pressed')).toBe('true');

    const micCalls = fetchCalls.filter((call) => call.url === 'http://127.0.0.1:7891/mic');
    expect(micCalls).toHaveLength(2);
    expect(micCalls.every((call) => call.init?.method === 'POST')).toBe(true);
    expect(micCalls.map((call) => call.init?.body)).toEqual([
      JSON.stringify({ muted: false }),
      JSON.stringify({ muted: true }),
    ]);
  });

  it('sets autoSpeak from its checkbox', async () => {
    await mount();
    await settle();
    expect(state.voiceStore.get().autoSpeak).toBe(false);
    expect(checkbox().checked).toBe(false);
    expect(checkbox().closest('label')?.textContent).toContain('Speak replies aloud');

    await act(async () => checkbox().click());
    expect(state.voiceStore.get().autoSpeak).toBe(true);
    expect(checkbox().checked).toBe(true);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as {
      autoSpeak?: boolean;
    };
    expect(saved.autoSpeak).toBe(true);

    await act(async () => checkbox().click());
    expect(state.voiceStore.get().autoSpeak).toBe(false);
    expect(checkbox().checked).toBe(false);
  });

  it('renders the test bench between the status line and the service URL field', async () => {
    await mount();
    await settle();
    const title = container.querySelector<HTMLElement>('.voice-test-title')!;
    expect(title.textContent).toBe('Test the voice');
    expect(status().compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      title.compareDocumentPosition(urlInput()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelector('.voice-bench .voice-tests')).not.toBeNull();
    expect(diagram()).not.toBeNull();
    expect(sayCard()).not.toBeNull();
    expect(micCard()).not.toBeNull();
    expect(container.textContent).toContain(
      'Ear on http://127.0.0.1:7895 — start it with voice\\start-hear.ps1.',
    );
  });

  it('feeds the diagram and the test cards from the service and ear health', async () => {
    const health = deferred<Response>();
    onHealth = () => health.promise;
    const ear = deferred<HearHealth | null>();
    hearApi.hearHealth.mockImplementation(() => ear.promise);
    await mount();
    await settle();

    // Before either poll has answered: mouth off, ear unknown, mic unknown.
    expect(diagram().dataset.mic).toBe('unknown');
    expect(diagram().dataset.ear).toBe('unknown');
    expect(diagram().dataset.mouth).toBe('off');
    expect(diagram().dataset.voice).toBe('en_US-ljspeech-medium');
    expect(hearApi.hearHealth).toHaveBeenCalledWith('http://127.0.0.1:7895');

    health.resolve(reply(true, { ok: true, mouth: 'piper', voice: 'en_US-amy-medium' }));
    ear.resolve({ ok: true, service: 'river-pilot-hear' });
    await settle();

    expect(diagram().dataset.mic).toBe('unknown');
    expect(diagram().dataset.ear).toBe('ready');
    expect(diagram().dataset.mouth).toBe('piper');
    expect(diagram().dataset.voice).toBe('en_US-amy-medium');
    expect(sayCard().dataset.url).toBe('http://127.0.0.1:7891');
    expect(sayCard().dataset.mouth).toBe('piper');
    expect(sayCard().dataset.voice).toBe('en_US-amy-medium');
    expect(micCard().dataset.hearUrl).toBe('http://127.0.0.1:7895');
  });

  it('shows Chatterbox when the service says chatterbox and the ear off when it is null', async () => {
    onHealth = async () => reply(true, { ok: true, mouth: 'chatterbox', voice: 'chatterbox' });
    hearApi.hearHealth.mockResolvedValue(null);
    await mount();
    await settle();
    expect(diagram().dataset.mouth).toBe('chatterbox');
    expect(diagram().dataset.ear).toBe('off');
    expect(diagram().dataset.voice).toBe('chatterbox');
    expect(sayCard().dataset.mouth).toBe('chatterbox');
    expect(sayCard().dataset.voice).toBe('chatterbox');
  });

  it('polls the ear health every 5 s while the page shows', async () => {
    await mount();
    await settle();
    expect(hearApi.hearHealth).toHaveBeenCalledTimes(1);
    expect(diagram().dataset.ear).toBe('ready');

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await settle();
    expect(hearApi.hearHealth).toHaveBeenCalledTimes(2);
    expect(hearApi.hearHealth).toHaveBeenLastCalledWith('http://127.0.0.1:7895');
  });

  it('shows an imported persona as a radio option and selects it', async () => {
    expect(
      imports.addImportedPersona({
        id: 'imported-one',
        name: 'Imported One',
        tag: 'Imported register',
        description: 'A persona imported on this device.',
        register: 'Speak briefly.',
        internal: true,
      }),
    ).toEqual({ ok: true });
    await mount();
    await settle();

    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(2);
    const imported = radio('voice-persona', 'Imported One');
    expect(imported.value).toBe('imported-one');
    expect(imported.checked).toBe(false);
    const label = imported.closest('label')!;
    expect(label.textContent).toContain('Imported register');
    expect(label.textContent).toContain('A persona imported on this device.');
    expect(label.textContent).toContain('Internal — admin testing only');
    expect(radio('voice-persona', 'Galion One').closest('label')?.textContent).not.toContain(
      'Internal — admin testing only',
    );

    await act(async () => radio('voice-persona', 'Imported One').click());
    expect(state.voiceStore.get().persona).toBe('imported-one');
    expect(radio('voice-persona', 'Imported One').checked).toBe(true);
    expect(radio('voice-persona', 'Galion One').checked).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')).toMatchObject({
      persona: 'imported-one',
    });
  });

  it('adds and removes persona radios as imports change while the page shows', async () => {
    await mount();
    await settle();
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(1);

    await act(async () => {
      imports.addImportedPersona({
        id: 'imported-two',
        name: 'Imported Two',
        tag: 'Second register',
        description: 'Added while the page shows.',
        register: 'Speak warmly.',
      });
    });
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(2);
    const added = radio('voice-persona', 'Imported Two');
    expect(added.closest('label')?.textContent).not.toContain('Internal — admin testing only');

    await act(async () => {
      imports.removeImportedPersona('imported-two');
    });
    expect(container.querySelectorAll('input[name="voice-persona"]')).toHaveLength(1);
    expect(radio('voice-persona', 'Galion One').checked).toBe(true);
  });

  it('mounts Import persona under the persona radios and Import voice under the mouth radios', async () => {
    await mount();
    await settle();
    const personaButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Import persona…"]',
    );
    const voiceButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Import voice…"]',
    );
    expect(personaButton?.textContent).toBe('Import persona…');
    expect(voiceButton?.textContent).toBe('Import voice…');
    expect(container.querySelector('.voice-persona-import')).not.toBeNull();
    expect(container.querySelector('.voice-import-card')).not.toBeNull();

    const personaGroup = container.querySelector('[role="radiogroup"][aria-label="Persona"]')!;
    const mouthGroup = container.querySelector('[role="radiogroup"][aria-label="Mouth"]')!;
    expect(personaGroup.closest('.voice-field')?.contains(personaButton!)).toBe(true);
    expect(mouthGroup.closest('.voice-field')?.contains(voiceButton!)).toBe(true);
    expect(
      personaGroup.compareDocumentPosition(personaButton!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      mouthGroup.compareDocumentPosition(voiceButton!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      personaButton!.compareDocumentPosition(mouthGroup) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the "What is spoken" explainer closed until its summary is clicked', async () => {
    await mount();
    await settle();
    const details = container.querySelector<HTMLDetailsElement>('details')!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    const summary = details.querySelector('summary')!;
    expect(summary.textContent).toBe('What is spoken');
    const text = details.textContent ?? '';
    expect(text).toContain('Only replies that finish in the thread you are viewing');
    expect(text).toContain('Never history on screen, never your own messages');
    expect(text).toContain('600 characters at a sentence end');
    expect(text).toContain('30 s for Piper and 600 s on Chatterbox');
    expect(text).toContain('Stops when you send, switch thread, mute');
    expect(text).toContain('mic button in the composer dictates');

    await act(async () => summary.click());
    expect(details.open).toBe(true);
  });
});
