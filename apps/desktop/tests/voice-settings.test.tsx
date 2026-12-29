// @vitest-environment jsdom
// Settings → Voice, rendered against a stubbed loopback voice service. `fetch`
// is stubbed so the real 127.0.0.1:7891 daemon is never contacted. `voiceState`
// reads localStorage when it is first imported, so each test clears storage,
// resets the module cache and imports the page fresh, like a newly opened
// window.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'riverPilot.voice.v1';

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
  const fetchStub: Fetch = (url, init) => {
    fetchCalls.push({ url, init });
    if (url.endsWith('/health')) return onHealth();
    if (url.endsWith('/mic')) return onMic();
    throw new Error(`unexpected fetch: ${url}`);
  };
  vi.stubGlobal('fetch', fetchStub);
  vi.resetModules();
  state = await import('../src/voiceState');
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
});
