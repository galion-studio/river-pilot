// @vitest-environment jsdom
// Imported personas and voice cards: parsing, validation caps, the device-local
// store and its change notifications. The module reads localStorage on first
// use and keeps the result in a module cache, so each test clears storage and
// loads a fresh copy of the module, the way a newly opened window reads it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ImportedPersona = import('../src/voiceImports').ImportedPersona;
type ImportedVoice = import('../src/voiceImports').ImportedVoice;

const STORAGE_KEY = 'riverPilot.voice.imports.v1';

const PERSONA = { id: 'imported-one', name: 'Imported One', register: 'Speak plainly.' };
const VOICE = { name: 'My Voice', url: 'http://127.0.0.1:7891' };

const PERSONA_ERROR_ID =
  'Not a persona file: id must be lowercase letters, digits and dashes, ' +
  'starting with a letter or digit (at most 40 characters).';
const VOICE_ERROR_ID =
  'Not a voice card: id must be lowercase letters, digits and dashes, ' +
  'starting with a letter or digit (at most 40 characters).';
const VOICE_ERROR_URL =
  'Not a voice card: url must be a loopback http URL such as http://127.0.0.1:7891.';
const VOICE_ERROR_MOUTH = 'Not a voice card: mouth must be "piper" or "chatterbox".';
const ERROR_TOO_LARGE = 'File too large: the limit is 64 KiB.';

let imports: typeof import('../src/voiceImports');

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  imports = await import('../src/voiceImports');
});

afterEach(() => {
  vi.restoreAllMocks();
});

function persona(overrides: Partial<ImportedPersona> = {}): ImportedPersona {
  return {
    id: 'imported-one',
    name: 'Imported One',
    tag: '',
    description: '',
    register: 'Speak plainly.',
    internal: false,
    ...overrides,
  };
}

function voice(overrides: Partial<ImportedVoice> = {}): ImportedVoice {
  return {
    id: 'my-voice',
    name: 'My Voice',
    mouth: 'piper',
    voice: '',
    url: 'http://127.0.0.1:7891',
    ...overrides,
  };
}

function savedState(): { personas: ImportedPersona[]; voices: ImportedVoice[] } {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as {
    personas: ImportedPersona[];
    voices: ImportedVoice[];
  };
}

describe('parsePersona', () => {
  it('reads a minimal persona and fills the defaults', () => {
    const result = imports.parsePersona(JSON.stringify(PERSONA));
    expect(result).toEqual({
      persona: {
        id: 'imported-one',
        name: 'Imported One',
        tag: '',
        description: '',
        register: 'Speak plainly.',
        internal: false,
      },
    });
  });

  it('reads a full persona, trims fields, keeps internal true and ignores unknown keys', () => {
    const result = imports.parsePersona(
      JSON.stringify({
        id: ' imported-two ',
        name: ' Imported Two ',
        tag: ' Test tag ',
        description: ' One line. ',
        register: ' Speak slowly. ',
        internal: true,
        notes: 'ignored',
      }),
    );
    expect(result).toEqual({
      persona: {
        id: 'imported-two',
        name: 'Imported Two',
        tag: 'Test tag',
        description: 'One line.',
        register: 'Speak slowly.',
        internal: true,
      },
    });
  });

  it('accepts fields at their length caps', () => {
    const result = imports.parsePersona(
      JSON.stringify({
        ...PERSONA,
        name: 'n'.repeat(80),
        tag: 't'.repeat(80),
        description: 'd'.repeat(280),
        register: 'r'.repeat(1200),
      }),
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.persona.name).toHaveLength(80);
    expect(result.persona.tag).toHaveLength(80);
    expect(result.persona.description).toHaveLength(280);
    expect(result.persona.register).toHaveLength(1200);
  });

  it.each([
    ['not JSON', 'not json', 'Not a persona file: not valid JSON.'],
    ['an array', JSON.stringify([PERSONA]), 'Not a persona file: expected a JSON object.'],
    ['null', 'null', 'Not a persona file: expected a JSON object.'],
    ['a number', '42', 'Not a persona file: expected a JSON object.'],
    ['an empty object', '{}', 'Not a persona file: missing id.'],
    [
      'a non-string id',
      JSON.stringify({ id: 42, name: 'Imported One', register: 'x' }),
      'Not a persona file: missing id.',
    ],
    ['an uppercase id', JSON.stringify({ ...PERSONA, id: 'Imported-One' }), PERSONA_ERROR_ID],
    ['an id with an underscore', JSON.stringify({ ...PERSONA, id: 'bad_id' }), PERSONA_ERROR_ID],
    ['an id starting with a dash', JSON.stringify({ ...PERSONA, id: '-dash' }), PERSONA_ERROR_ID],
    [
      'an id over 40 characters',
      JSON.stringify({ ...PERSONA, id: 'a'.repeat(41) }),
      PERSONA_ERROR_ID,
    ],
    [
      'the built-in id galion-one',
      JSON.stringify({ ...PERSONA, id: 'galion-one' }),
      'Not a persona file: galion-one is a built-in persona id.',
    ],
    [
      'a missing name',
      JSON.stringify({ id: 'imported-one', register: 'Speak plainly.' }),
      'Not a persona file: missing name.',
    ],
    [
      'a blank name',
      JSON.stringify({ ...PERSONA, name: '   ' }),
      'Not a persona file: missing name.',
    ],
    [
      'a missing register',
      JSON.stringify({ id: 'imported-one', name: 'Imported One' }),
      'Not a persona file: missing register.',
    ],
    [
      'a blank register',
      JSON.stringify({ ...PERSONA, register: '  ' }),
      'Not a persona file: missing register.',
    ],
    [
      'a numeric tag',
      JSON.stringify({ ...PERSONA, tag: 7 }),
      'Not a persona file: tag must be text.',
    ],
    [
      'an array description',
      JSON.stringify({ ...PERSONA, description: [] }),
      'Not a persona file: description must be text.',
    ],
    [
      'a non-boolean internal',
      JSON.stringify({ ...PERSONA, internal: 'yes' }),
      'Not a persona file: internal must be true or false.',
    ],
    [
      'a name over 80 characters',
      JSON.stringify({ ...PERSONA, name: 'n'.repeat(81) }),
      'Not a persona file: name is longer than 80 characters.',
    ],
    [
      'a tag over 80 characters',
      JSON.stringify({ ...PERSONA, tag: 't'.repeat(81) }),
      'Not a persona file: tag is longer than 80 characters.',
    ],
    [
      'a description over 280 characters',
      JSON.stringify({ ...PERSONA, description: 'd'.repeat(281) }),
      'Not a persona file: description is longer than 280 characters.',
    ],
    [
      'a register over 1200 characters',
      JSON.stringify({ ...PERSONA, register: 'r'.repeat(1201) }),
      'Not a persona file: register is longer than 1200 characters.',
    ],
  ])('rejects %s', (_label, text, error) => {
    expect(imports.parsePersona(text)).toEqual({ error });
  });

  it('accepts a persona file of exactly 64 KiB and rejects one byte more', () => {
    const body = JSON.stringify(PERSONA);
    const exact = body + ' '.repeat(64 * 1024 - body.length);
    expect(exact).toHaveLength(64 * 1024);
    expect(imports.parsePersona(exact)).toHaveProperty('persona');
    expect(imports.parsePersona(exact + ' ')).toEqual({ error: ERROR_TOO_LARGE });
  });

  it('counts UTF-8 bytes, not characters, for the 64 KiB cap', () => {
    // 33 000 two-byte characters: fewer than 64 Ki characters, more than 64 KiB.
    const text = JSON.stringify({ ...PERSONA, register: 'é'.repeat(33000) });
    expect(text.length).toBeLessThan(64 * 1024);
    expect(imports.parsePersona(text)).toEqual({ error: ERROR_TOO_LARGE });
  });

  it('rejects a huge register body before checking field caps', () => {
    const text = JSON.stringify({ ...PERSONA, register: 'x'.repeat(100 * 1024) });
    const result = imports.parsePersona(text);
    expect(result).toEqual({ error: ERROR_TOO_LARGE });
    if ('error' in result) expect(result.error).toContain('too large');
  });
});

describe('parseVoiceCard', () => {
  it('reads a minimal voice card, derives its id and fills the defaults', () => {
    const result = imports.parseVoiceCard(JSON.stringify(VOICE));
    expect(result).toEqual({
      voice: {
        id: 'my-voice',
        name: 'My Voice',
        mouth: 'piper',
        voice: '',
        url: 'http://127.0.0.1:7891',
      },
    });
  });

  it('reads a full voice card with an explicit id and trims the url', () => {
    const result = imports.parseVoiceCard(
      JSON.stringify({
        id: 'custom-voice',
        name: 'Custom Voice',
        mouth: 'chatterbox',
        voice: 'chatterbox',
        url: ' http://localhost:7892/ ',
      }),
    );
    expect(result).toEqual({
      voice: {
        id: 'custom-voice',
        name: 'Custom Voice',
        mouth: 'chatterbox',
        voice: 'chatterbox',
        url: 'http://localhost:7892/',
      },
    });
  });

  it('derives the id from the name as a lowercase slug of at most 40 characters', () => {
    const slugged = imports.parseVoiceCard(
      JSON.stringify({ name: 'Café  Voice 2!', url: 'http://127.0.0.1:7891' }),
    );
    expect(slugged).toEqual({
      voice: {
        id: 'cafe-voice-2',
        name: 'Café  Voice 2!',
        mouth: 'piper',
        voice: '',
        url: 'http://127.0.0.1:7891',
      },
    });

    const long = imports.parseVoiceCard(
      JSON.stringify({ name: 'A'.repeat(60), url: 'http://127.0.0.1:7891' }),
    );
    if ('error' in long) throw new Error(long.error);
    expect(long.voice.id).toBe('a'.repeat(40));
  });

  it('accepts the loopback URL forms isLoopbackUrl allows', () => {
    for (const url of ['http://127.0.0.1:7891', 'http://localhost:7891', 'http://[::1]:7891']) {
      const result = imports.parseVoiceCard(JSON.stringify({ name: 'My Voice', url }));
      expect(result).toHaveProperty('voice');
    }
  });

  it.each([
    ['not JSON', 'not json', 'Not a voice card: not valid JSON.'],
    ['an array', JSON.stringify([VOICE]), 'Not a voice card: expected a JSON object.'],
    ['a string', '"my-voice"', 'Not a voice card: expected a JSON object.'],
    ['an empty object', '{}', 'Not a voice card: missing name.'],
    [
      'a blank name',
      JSON.stringify({ name: '  ', url: 'http://127.0.0.1:7891' }),
      'Not a voice card: missing name.',
    ],
    ['a missing url', JSON.stringify({ name: 'My Voice' }), 'Not a voice card: missing url.'],
    [
      'a blank url',
      JSON.stringify({ name: 'My Voice', url: '   ' }),
      'Not a voice card: missing url.',
    ],
    [
      'a non-string url',
      JSON.stringify({ name: 'My Voice', url: 42 }),
      'Not a voice card: missing url.',
    ],
    ['an unknown mouth', JSON.stringify({ ...VOICE, mouth: 'espeak' }), VOICE_ERROR_MOUTH],
    ['a numeric mouth', JSON.stringify({ ...VOICE, mouth: 7 }), VOICE_ERROR_MOUTH],
    ['a blank mouth', JSON.stringify({ ...VOICE, mouth: ' ' }), VOICE_ERROR_MOUTH],
    ['an uppercase id', JSON.stringify({ ...VOICE, id: 'My-Voice' }), VOICE_ERROR_ID],
    ['an id over 40 characters', JSON.stringify({ ...VOICE, id: 'a'.repeat(41) }), VOICE_ERROR_ID],
    ['a numeric id', JSON.stringify({ ...VOICE, id: 9 }), 'Not a voice card: id must be text.'],
    [
      'a numeric voice',
      JSON.stringify({ ...VOICE, voice: 5 }),
      'Not a voice card: voice must be text.',
    ],
    [
      'a name over 80 characters',
      JSON.stringify({ ...VOICE, name: 'n'.repeat(81) }),
      'Not a voice card: name is longer than 80 characters.',
    ],
    [
      'a voice over 120 characters',
      JSON.stringify({ ...VOICE, voice: 'v'.repeat(121) }),
      'Not a voice card: voice is longer than 120 characters.',
    ],
    [
      'a name with no letters or digits',
      JSON.stringify({ name: '!!!', url: 'http://127.0.0.1:7891' }),
      'Not a voice card: cannot make an id from the name; add an "id" such as "my-voice".',
    ],
  ])('rejects %s', (_label, text, error) => {
    expect(imports.parseVoiceCard(text)).toEqual({ error });
  });

  it.each([
    'http://example.com:7891',
    'https://127.0.0.1:7891',
    'http://192.168.1.10:7891',
    'http://127.0.0.1:7891/say',
    'http://u:p@127.0.0.1:7891',
    'http://127.0.0.1:7891/?y=1',
    'not a url',
  ])('refuses the non-loopback url %s', (url) => {
    expect(imports.parseVoiceCard(JSON.stringify({ name: 'My Voice', url }))).toEqual({
      error: VOICE_ERROR_URL,
    });
  });

  it('rejects a voice card over 64 KiB', () => {
    const text = JSON.stringify({ ...VOICE, voice: 'x'.repeat(100 * 1024) });
    expect(imports.parseVoiceCard(text)).toEqual({ error: ERROR_TOO_LARGE });
  });
});

describe('importedPersonas and importedVoices', () => {
  it('starts empty when nothing is saved', () => {
    expect(imports.importedPersonas()).toEqual([]);
    expect(imports.importedVoices()).toEqual([]);
  });

  it('reads storage on first use, not at import time', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ personas: [PERSONA], voices: [VOICE] }));
    expect(imports.importedPersonas()).toEqual([persona()]);
    expect(imports.importedVoices()).toEqual([voice()]);
  });

  it('returns the same array until a change, then a new one for the changed list only', () => {
    const personas = imports.importedPersonas();
    const voices = imports.importedVoices();
    expect(imports.importedPersonas()).toBe(personas);
    expect(imports.importedVoices()).toBe(voices);

    imports.addImportedPersona(persona());
    expect(imports.importedPersonas()).not.toBe(personas);
    expect(imports.importedVoices()).toBe(voices);

    const afterPersona = imports.importedPersonas();
    imports.addImportedVoice(voice());
    expect(imports.importedPersonas()).toBe(afterPersona);
    expect(imports.importedVoices()).not.toBe(voices);

    const afterVoice = imports.importedVoices();
    imports.removeImportedPersona('imported-one');
    expect(imports.importedPersonas()).toEqual([]);
    expect(imports.importedVoices()).toBe(afterVoice);
  });
});

describe('add and remove', () => {
  it('adds a persona, persists it and refuses a duplicate id', () => {
    expect(imports.addImportedPersona(persona())).toEqual({ ok: true });
    expect(imports.importedPersonas()).toEqual([persona()]);

    expect(imports.addImportedPersona(persona())).toEqual({
      ok: false,
      error: 'A persona with this id is already imported.',
    });
    expect(imports.importedPersonas()).toHaveLength(1);
    expect(savedState().personas).toEqual([persona()]);
  });

  it('revalidates a persona handed to addImportedPersona', () => {
    expect(imports.addImportedPersona(persona({ id: 'Bad Id' }))).toEqual({
      ok: false,
      error: PERSONA_ERROR_ID,
    });
    expect(imports.addImportedPersona(persona({ id: 'galion-one' }))).toEqual({
      ok: false,
      error: 'Not a persona file: galion-one is a built-in persona id.',
    });
    expect(imports.addImportedPersona(persona({ name: ' ' }))).toEqual({
      ok: false,
      error: 'Not a persona file: missing name.',
    });
    expect(imports.importedPersonas()).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('adds a voice, persists it and refuses a duplicate id', () => {
    expect(imports.addImportedVoice(voice())).toEqual({ ok: true });
    expect(imports.importedVoices()).toEqual([voice()]);

    expect(imports.addImportedVoice(voice())).toEqual({
      ok: false,
      error: 'A voice with this id is already imported.',
    });
    expect(imports.importedVoices()).toHaveLength(1);
    expect(savedState().voices).toEqual([voice()]);
  });

  it('revalidates a voice handed to addImportedVoice and derives an empty id from the name', () => {
    expect(imports.addImportedVoice(voice({ url: 'http://example.com:7891' }))).toEqual({
      ok: false,
      error: VOICE_ERROR_URL,
    });
    expect(imports.addImportedVoice(voice({ mouth: 'espeak' }))).toEqual({
      ok: false,
      error: VOICE_ERROR_MOUTH,
    });
    expect(imports.addImportedVoice(voice({ name: ' ' }))).toEqual({
      ok: false,
      error: 'Not a voice card: missing name.',
    });
    expect(imports.importedVoices()).toEqual([]);

    expect(imports.addImportedVoice(voice({ id: '', name: 'Derived Voice' }))).toEqual({
      ok: true,
    });
    expect(imports.importedVoices().map((item) => item.id)).toEqual(['derived-voice']);
  });

  it('removes a persona and a voice, ignoring an unknown id', () => {
    const heard = vi.fn();
    imports.subscribeImports(heard);
    imports.addImportedPersona(persona({ id: 'persona-a' }));
    imports.addImportedPersona(persona({ id: 'persona-b' }));
    imports.addImportedVoice(voice({ id: 'voice-a' }));
    imports.addImportedVoice(voice({ id: 'voice-b' }));
    heard.mockClear();

    imports.removeImportedPersona('persona-a');
    expect(imports.importedPersonas().map((item) => item.id)).toEqual(['persona-b']);
    imports.removeImportedPersona('not-imported');
    imports.removeImportedVoice('voice-b');
    expect(imports.importedVoices().map((item) => item.id)).toEqual(['voice-a']);
    imports.removeImportedVoice('not-imported');
    expect(heard).toHaveBeenCalledTimes(2);

    expect(savedState().personas.map((item) => item.id)).toEqual(['persona-b']);
    expect(savedState().voices.map((item) => item.id)).toEqual(['voice-a']);
  });

  it('keeps insertion order across adds and removes', () => {
    for (const id of ['persona-a', 'persona-b', 'persona-c']) {
      expect(imports.addImportedPersona(persona({ id }))).toEqual({ ok: true });
    }
    expect(imports.importedPersonas().map((item) => item.id)).toEqual([
      'persona-a',
      'persona-b',
      'persona-c',
    ]);
    imports.removeImportedPersona('persona-b');
    expect(imports.addImportedPersona(persona({ id: 'persona-d' }))).toEqual({ ok: true });
    expect(imports.importedPersonas().map((item) => item.id)).toEqual([
      'persona-a',
      'persona-c',
      'persona-d',
    ]);

    for (const id of ['voice-a', 'voice-b']) {
      expect(imports.addImportedVoice(voice({ id }))).toEqual({ ok: true });
    }
    imports.removeImportedVoice('voice-a');
    expect(imports.addImportedVoice(voice({ id: 'voice-c' }))).toEqual({ ok: true });
    expect(imports.importedVoices().map((item) => item.id)).toEqual(['voice-b', 'voice-c']);
  });
});

describe('storage', () => {
  it('round-trips personas and voices into the next window load', async () => {
    imports.addImportedPersona(persona());
    imports.addImportedVoice(voice({ mouth: 'chatterbox', voice: 'chatterbox' }));

    expect(savedState()).toEqual({
      personas: [persona()],
      voices: [voice({ mouth: 'chatterbox', voice: 'chatterbox' })],
    });

    vi.resetModules();
    const reopened = await import('../src/voiceImports');
    expect(reopened.importedPersonas()).toEqual([persona()]);
    expect(reopened.importedVoices()).toEqual([
      voice({ mouth: 'chatterbox', voice: 'chatterbox' }),
    ]);
  });

  it.each(['{ not json', '[]', '"text"', 'null', '42'])(
    'treats corrupt stored value %s as empty',
    async (raw) => {
      localStorage.setItem(STORAGE_KEY, raw);
      vi.resetModules();
      const reopened = await import('../src/voiceImports');
      expect(reopened.importedPersonas()).toEqual([]);
      expect(reopened.importedVoices()).toEqual([]);
    },
  );

  it('keeps valid stored entries and drops invalid or repeated ones', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        personas: [
          { id: 'imported-one', name: ' Imported One ', register: 'Speak plainly.' },
          { id: 'Bad Id', name: 'Bad', register: 'x' },
          { id: 'imported-one', name: 'Repeated', register: 'x' },
          { id: 'galion-one', name: 'Built-in', register: 'x' },
          'not an object',
        ],
        voices: [
          { name: 'My Voice', url: 'http://127.0.0.1:7891' },
          { name: 'No url' },
          { id: 'my-voice', name: 'Repeated', url: 'http://127.0.0.1:7891' },
        ],
      }),
    );
    vi.resetModules();
    const reopened = await import('../src/voiceImports');
    expect(reopened.importedPersonas()).toEqual([persona()]);
    expect(reopened.importedVoices()).toEqual([voice()]);
  });

  it('reports a failed write when localStorage refuses it, and keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(imports.addImportedPersona(persona())).toEqual({
      ok: false,
      error: 'Could not save the import on this device.',
    });
    expect(imports.importedPersonas()).toEqual([]);
    expect(imports.addImportedVoice(voice())).toEqual({
      ok: false,
      error: 'Could not save the import on this device.',
    });
    expect(imports.importedVoices()).toEqual([]);
  });

  it('starts empty and never throws when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    expect(() => imports.importedPersonas()).not.toThrow();
    expect(imports.importedPersonas()).toEqual([]);
    expect(imports.importedVoices()).toEqual([]);
    expect(imports.addImportedPersona(persona())).toEqual({ ok: true });
  });
});

describe('subscribeImports', () => {
  it('notifies on every add and remove until unsubscribed', () => {
    const heard = vi.fn();
    const stop = imports.subscribeImports(heard);

    imports.addImportedPersona(persona());
    imports.addImportedPersona(persona());
    imports.addImportedVoice(voice());
    imports.removeImportedPersona('imported-one');
    imports.removeImportedPersona('not-imported');
    imports.removeImportedVoice('my-voice');
    expect(heard).toHaveBeenCalledTimes(4);

    stop();
    imports.addImportedPersona(persona());
    expect(heard).toHaveBeenCalledTimes(4);
  });

  it('notifies every listener and keeps going when one throws', () => {
    const bad = vi.fn(() => {
      throw new Error('listener failed');
    });
    const good = vi.fn();
    imports.subscribeImports(bad);
    imports.subscribeImports(good);

    expect(imports.addImportedPersona(persona())).toEqual({ ok: true });
    expect(bad).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1);
  });
});
