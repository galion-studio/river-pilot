// @vitest-environment jsdom
// The voice layer's pure logic and its loopback client. `fetch` is stubbed, so
// the real voice service on 127.0.0.1:7891 is never contacted. voiceState reads
// localStorage when it is first imported, so each test loads a fresh copy of
// the module after clearing storage, the way a newly opened window reads it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { voiceHealth, voiceSay, voiceSetMic } from '../src/voiceApi';
import { VOICE_PERSONAS, voicePersona } from '../src/voicePersonas';

const STORAGE_KEY = 'riverPilot.voice.v1';

/** Four bytes standing in for the WAV the service returns from /say. */
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

/** A stand-in for a response from the loopback voice service. */
function reply(ok: boolean, body: unknown = {}) {
  return {
    ok,
    json: async () => body,
    arrayBuffer: async () => WAV.slice(0),
  };
}

type Fetch = (url: string, init?: RequestInit) => Promise<ReturnType<typeof reply>>;

function stubFetch(handler: Fetch) {
  const fetch = vi.fn<Fetch>(handler);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

let state: typeof import('../src/voiceState');

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  state = await import('../src/voiceState');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('voicePersonas', () => {
  it('resolves each listed persona by its id', () => {
    for (const persona of VOICE_PERSONAS) expect(voicePersona(persona.id)).toBe(persona);
  });

  it('falls back to the product voice galion-one for an unknown id', () => {
    const fallback = voicePersona('not-a-persona');
    expect(fallback.id).toBe('galion-one');
    expect(fallback).toBe(VOICE_PERSONAS[0]);
    expect(fallback.internal).toBe(false);
  });

  it('ships only the public product voice', () => {
    expect(VOICE_PERSONAS.map((persona) => persona.id)).toEqual(['galion-one']);
    expect(VOICE_PERSONAS.every((persona) => !persona.internal)).toBe(true);
    expect(new Set(VOICE_PERSONAS.map((persona) => persona.id)).size).toBe(VOICE_PERSONAS.length);
  });

  it('lists only the built-ins when nothing is imported', async () => {
    const personas = await import('../src/voicePersonas');
    expect(personas.allPersonas()).toEqual(personas.VOICE_PERSONAS);
    expect(personas.allPersonas()[0]).toBe(personas.VOICE_PERSONAS[0]);
  });

  it('appends an imported persona after the built-ins and carries its internal flag', async () => {
    const imports = await import('../src/voiceImports');
    const personas = await import('../src/voicePersonas');
    const added = imports.addImportedPersona({
      id: 'imported-one',
      name: 'Imported One',
      tag: 'x',
      description: 'd',
      register: 'r',
      internal: true,
    });
    expect(added.ok).toBe(true);

    const all = personas.allPersonas();
    expect(all.map((persona) => persona.id)).toEqual(['galion-one', 'imported-one']);
    expect(all[0]).toBe(personas.VOICE_PERSONAS[0]);
    expect(all[1]).toEqual({
      id: 'imported-one',
      name: 'Imported One',
      tag: 'x',
      description: 'd',
      register: 'r',
      internal: true,
    });
  });

  it('resolves an imported persona by its id', async () => {
    const imports = await import('../src/voiceImports');
    const personas = await import('../src/voicePersonas');
    expect(
      imports.addImportedPersona({
        id: 'imported-one',
        name: 'Imported One',
        tag: 'x',
        description: 'd',
        register: 'r',
        internal: true,
      }).ok,
    ).toBe(true);

    expect(personas.voicePersona('imported-one')).toEqual({
      id: 'imported-one',
      name: 'Imported One',
      tag: 'x',
      description: 'd',
      register: 'r',
      internal: true,
    });
  });

  it('marks an imported persona without an internal flag as internal: false', async () => {
    const imports = await import('../src/voiceImports');
    const personas = await import('../src/voicePersonas');
    expect(
      imports.addImportedPersona({
        id: 'imported-one',
        name: 'Imported One',
        tag: 'x',
        description: 'd',
        register: 'r',
      }).ok,
    ).toBe(true);

    expect(personas.voicePersona('imported-one').internal).toBe(false);
    expect(personas.allPersonas()[1].internal).toBe(false);
  });

  it('still falls back to galion-one for an unknown id when personas are imported', async () => {
    const imports = await import('../src/voiceImports');
    const personas = await import('../src/voicePersonas');
    expect(
      imports.addImportedPersona({
        id: 'imported-one',
        name: 'Imported One',
        tag: 'x',
        description: 'd',
        register: 'r',
        internal: true,
      }).ok,
    ).toBe(true);

    const fallback = personas.voicePersona('not-a-persona');
    expect(fallback.id).toBe('galion-one');
    expect(fallback).toBe(personas.VOICE_PERSONAS[0]);
    expect(fallback.internal).toBe(false);
  });
});

describe('isLoopbackUrl', () => {
  it.each(['http://127.0.0.1:7891', 'http://localhost:7891', 'http://[::1]:7891'])(
    'accepts %s',
    (url) => {
      expect(state.isLoopbackUrl(url)).toBe(true);
    },
  );

  it.each([
    'https://127.0.0.1:7891',
    'http://127.999.1.1',
    'http://example.com',
    'http://192.168.1.10:7891',
    'http://localhost.example.com:7891',
    'http://u:p@127.0.0.1:7891',
    'http://127.0.0.1:7891/x',
    'http://127.0.0.1:7891/?y=1',
    'http://127.0.0.1:7891/#top',
    'not a url',
    '',
  ])('rejects %s', (url) => {
    expect(state.isLoopbackUrl(url)).toBe(false);
  });
});

describe('voiceUrl', () => {
  it('keeps a loopback URL, trimmed', () => {
    expect(state.voiceUrl('http://127.0.0.1:7999')).toBe('http://127.0.0.1:7999');
    expect(state.voiceUrl('  http://localhost:7891/  ')).toBe('http://localhost:7891/');
  });

  it('falls back to the default for a junk URL', () => {
    expect(state.VOICE_DEFAULTS.url).toBe('http://127.0.0.1:7891');
    expect(state.voiceUrl('http://example.com:7891')).toBe(state.VOICE_DEFAULTS.url);
    expect(state.voiceUrl('not a url')).toBe(state.VOICE_DEFAULTS.url);
    expect(state.voiceUrl('')).toBe(state.VOICE_DEFAULTS.url);
  });
});

describe('voiceHearUrl', () => {
  it('keeps a loopback URL, trimmed', () => {
    expect(state.voiceHearUrl('http://127.0.0.1:7995')).toBe('http://127.0.0.1:7995');
    expect(state.voiceHearUrl('  http://localhost:7895/  ')).toBe('http://localhost:7895/');
    expect(state.voiceHearUrl('http://[::1]:7895')).toBe('http://[::1]:7895');
  });

  it('falls back to the default for a junk URL', () => {
    expect(state.VOICE_DEFAULTS.hearUrl).toBe('http://127.0.0.1:7895');
    expect(state.voiceHearUrl('http://example.com:7895')).toBe(state.VOICE_DEFAULTS.hearUrl);
    expect(state.voiceHearUrl('not a url')).toBe(state.VOICE_DEFAULTS.hearUrl);
    expect(state.voiceHearUrl('')).toBe(state.VOICE_DEFAULTS.hearUrl);
  });
});

describe('voiceStore', () => {
  it('starts on the defaults when nothing is saved', () => {
    expect(state.voiceStore.get()).toEqual(state.VOICE_DEFAULTS);
    expect(state.voiceStore.get()).toMatchObject({
      muted: true,
      persona: 'galion-one',
      url: 'http://127.0.0.1:7891',
      hearUrl: 'http://127.0.0.1:7895',
    });
  });

  it('round-trips muted, persona and url, and tells subscribers until they stop', () => {
    const heard = vi.fn();
    const stop = state.voiceStore.subscribe(heard);

    state.voiceStore.set({ muted: false });
    state.voiceStore.set({ persona: 'another-persona' });
    state.voiceStore.set({ url: 'http://localhost:7891' });
    expect(state.voiceStore.get()).toMatchObject({
      muted: false,
      persona: 'another-persona',
      url: 'http://localhost:7891',
    });
    expect(heard).toHaveBeenCalledTimes(3);

    stop();
    state.voiceStore.set({ muted: true });
    expect(state.voiceStore.get().muted).toBe(true);
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it('keeps the value in memory when localStorage refuses the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(() => state.voiceStore.set({ muted: false })).not.toThrow();
    expect(state.voiceStore.get().muted).toBe(false);
  });

  it('persists to localStorage and restores the settings on the next window load', async () => {
    state.voiceStore.set({
      muted: false,
      persona: 'another-persona',
      url: 'http://localhost:7891',
    });
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown;
    expect(saved).toMatchObject({
      muted: false,
      persona: 'another-persona',
      url: 'http://localhost:7891',
    });

    vi.resetModules();
    const reopened = await import('../src/voiceState');
    expect(reopened.voiceStore.get()).toEqual(state.voiceStore.get());
  });

  it('fills a partial saved record with defaults and survives corrupt JSON', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ muted: false }));
    vi.resetModules();
    const partial = await import('../src/voiceState');
    expect(partial.voiceStore.get()).toEqual({ ...partial.VOICE_DEFAULTS, muted: false });

    localStorage.setItem(STORAGE_KEY, '{ not json');
    vi.resetModules();
    const corrupt = await import('../src/voiceState');
    expect(corrupt.voiceStore.get()).toEqual(corrupt.VOICE_DEFAULTS);
  });

  it('fills the default hearUrl for a saved record that predates the ear', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        muted: false,
        persona: 'another-persona',
        mouth: 'chatterbox',
        voice: 'en_US-ljspeech-medium',
        autoSpeak: true,
        url: 'http://localhost:7891',
      }),
    );
    vi.resetModules();
    const older = await import('../src/voiceState');
    expect(older.voiceStore.get()).toEqual({
      muted: false,
      persona: 'another-persona',
      mouth: 'chatterbox',
      voice: 'en_US-ljspeech-medium',
      autoSpeak: true,
      url: 'http://localhost:7891',
      hearUrl: 'http://127.0.0.1:7895',
    });
  });

  it('round-trips hearUrl and persists it beside the mouth URL', () => {
    state.voiceStore.set({ hearUrl: 'http://localhost:7895' });
    expect(state.voiceStore.get().hearUrl).toBe('http://localhost:7895');
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown;
    expect(saved).toMatchObject({
      url: 'http://127.0.0.1:7891',
      hearUrl: 'http://localhost:7895',
    });
  });
});

describe('voiceApi', () => {
  it('voiceHealth GETs /health and returns what the service reports', async () => {
    const health = { ok: true, service: 'voice-serve', mouth: 'piper', mic: 'muted' };
    const fetch = stubFetch(async () => reply(true, health));

    await expect(voiceHealth('http://127.0.0.1:7891')).resolves.toEqual(health);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7891/health');
    expect(init?.method).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('trims trailing slashes and falls back to the default base for a blank url', async () => {
    const fetch = stubFetch(async () => reply(true, {}));

    await voiceHealth('http://localhost:7891///');
    await voiceHealth('   ');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:7891/health',
      'http://127.0.0.1:7891/health',
    ]);
  });

  it('voiceHealth is null when the service answers an error or cannot be reached', async () => {
    stubFetch(async () => reply(false, {}));
    await expect(voiceHealth('http://127.0.0.1:7891')).resolves.toBeNull();

    stubFetch(async () => {
      throw new TypeError('connection refused');
    });
    await expect(voiceHealth('http://127.0.0.1:7891')).resolves.toBeNull();
  });

  it('voiceSay POSTs the text as JSON and returns the WAV bytes', async () => {
    const fetch = stubFetch(async () => reply(true));
    const bytes = await voiceSay('http://127.0.0.1:7891/', 'Hi. I am here.');

    expect(bytes).not.toBeNull();
    expect([...new Uint8Array(bytes!)]).toEqual([...new Uint8Array(WAV)]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7891/say');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hi. I am here.' }),
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('voiceSay is null on an error answer or a network failure', async () => {
    stubFetch(async () => reply(false));
    await expect(voiceSay('http://127.0.0.1:7891', 'hi')).resolves.toBeNull();

    stubFetch(async () => {
      throw new Error('socket closed');
    });
    await expect(voiceSay('http://127.0.0.1:7891', 'hi')).resolves.toBeNull();
  });

  it('voiceSetMic POSTs the muted flag and says whether the service took it', async () => {
    const fetch = stubFetch(async () => reply(true));
    await expect(voiceSetMic('http://127.0.0.1:7891', true)).resolves.toBe(true);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7891/mic');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ muted: true }),
      signal: expect.any(AbortSignal),
    });

    stubFetch(async () => reply(false));
    await expect(voiceSetMic('http://127.0.0.1:7891', false)).resolves.toBe(false);

    stubFetch(async () => {
      throw new Error('offline');
    });
    await expect(voiceSetMic('http://127.0.0.1:7891', false)).resolves.toBe(false);
  });
});
