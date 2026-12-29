import { isLoopbackUrl } from './voiceState';

/**
 * Voice for River Pilot: imported personas and voice cards. A persona or voice
 * card is a small JSON file the owner picks from Settings → Voice; it is
 * checked here and kept on this device (localStorage, beside the voice
 * settings), never fetched from the network. Built-in personas stay in
 * voicePersonas.ts; their ids are listed here instead of importing that
 * module, which is this module's consumer.
 */
export interface ImportedPersona {
  id: string;
  name: string;
  tag: string;
  description: string;
  register: string;
  internal?: boolean;
}

export interface ImportedVoice {
  id: string;
  name: string;
  mouth: string;
  voice: string;
  url: string;
}

interface ImportResult {
  ok: boolean;
  error?: string;
}

/** Stored shape: `{ personas: ImportedPersona[], voices: ImportedVoice[] }`. */
const STORAGE_KEY = 'riverPilot.voice.imports.v1';
const MAX_BYTES = 64 * 1024;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BUILT_IN_PERSONA_IDS = ['galion-one'];
const MAX_NAME = 80;
const MAX_TAG = 80;
const MAX_DESCRIPTION = 280;
const MAX_REGISTER = 1200;
const MAX_VOICE = 120;
const MOUTHS = ['piper', 'chatterbox'];

type Parsed<T> = { value: T } | { error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read an own property only, so an inherited name can never stand in for a field. */
function readField(raw: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(raw, key) ? raw[key] : undefined;
}

/** UTF-8 byte length of `text`, stopping early once it passes `limit`. */
function utf8Bytes(text: string, limit: number): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) return bytes;
  }
  return bytes;
}

function parseJson(text: string, notA: string): Parsed<Record<string, unknown>> {
  if (typeof text !== 'string') {
    return { error: `${notA}: expected JSON text.` };
  }
  if (utf8Bytes(text, MAX_BYTES) > MAX_BYTES) {
    return { error: 'File too large: the limit is 64 KiB.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { error: `${notA}: not valid JSON.` };
  }
  if (!isRecord(parsed)) {
    return { error: `${notA}: expected a JSON object.` };
  }
  return { value: parsed };
}

function validatePersona(raw: unknown): Parsed<ImportedPersona> {
  if (!isRecord(raw)) return { error: 'Not a persona file: expected a JSON object.' };

  const rawId = readField(raw, 'id');
  if (typeof rawId !== 'string' || rawId.trim() === '') {
    return { error: 'Not a persona file: missing id.' };
  }
  const id = rawId.trim();
  if (!ID_PATTERN.test(id)) {
    return {
      error:
        'Not a persona file: id must be lowercase letters, digits and dashes, ' +
        'starting with a letter or digit (at most 40 characters).',
    };
  }
  if (BUILT_IN_PERSONA_IDS.includes(id)) {
    return { error: `Not a persona file: ${id} is a built-in persona id.` };
  }

  const rawName = readField(raw, 'name');
  if (typeof rawName !== 'string' || rawName.trim() === '') {
    return { error: 'Not a persona file: missing name.' };
  }
  const name = rawName.trim();
  if (name.length > MAX_NAME) {
    return { error: `Not a persona file: name is longer than ${MAX_NAME} characters.` };
  }

  const rawRegister = readField(raw, 'register');
  if (typeof rawRegister !== 'string' || rawRegister.trim() === '') {
    return { error: 'Not a persona file: missing register.' };
  }
  const register = rawRegister.trim();
  if (register.length > MAX_REGISTER) {
    return { error: `Not a persona file: register is longer than ${MAX_REGISTER} characters.` };
  }

  const rawTag = readField(raw, 'tag');
  if (rawTag !== undefined && rawTag !== null && typeof rawTag !== 'string') {
    return { error: 'Not a persona file: tag must be text.' };
  }
  const tag = typeof rawTag === 'string' ? rawTag.trim() : '';
  if (tag.length > MAX_TAG) {
    return { error: `Not a persona file: tag is longer than ${MAX_TAG} characters.` };
  }

  const rawDescription = readField(raw, 'description');
  if (
    rawDescription !== undefined &&
    rawDescription !== null &&
    typeof rawDescription !== 'string'
  ) {
    return { error: 'Not a persona file: description must be text.' };
  }
  const description = typeof rawDescription === 'string' ? rawDescription.trim() : '';
  if (description.length > MAX_DESCRIPTION) {
    return {
      error: `Not a persona file: description is longer than ${MAX_DESCRIPTION} characters.`,
    };
  }

  const rawInternal = readField(raw, 'internal');
  if (rawInternal !== undefined && rawInternal !== null && typeof rawInternal !== 'boolean') {
    return { error: 'Not a persona file: internal must be true or false.' };
  }
  const internal = rawInternal === true;

  return { value: { id, name, tag, description, register, internal } };
}

/** A lowercase dashed id made from a voice name, at most 40 characters. */
function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

function validateVoice(raw: unknown): Parsed<ImportedVoice> {
  if (!isRecord(raw)) return { error: 'Not a voice card: expected a JSON object.' };

  const rawName = readField(raw, 'name');
  if (typeof rawName !== 'string' || rawName.trim() === '') {
    return { error: 'Not a voice card: missing name.' };
  }
  const name = rawName.trim();
  if (name.length > MAX_NAME) {
    return { error: `Not a voice card: name is longer than ${MAX_NAME} characters.` };
  }

  const rawUrl = readField(raw, 'url');
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    return { error: 'Not a voice card: missing url.' };
  }
  const url = rawUrl.trim();
  if (!isLoopbackUrl(url)) {
    return {
      error: 'Not a voice card: url must be a loopback http URL such as http://127.0.0.1:7891.',
    };
  }

  const rawMouth = readField(raw, 'mouth');
  if (rawMouth !== undefined && rawMouth !== null && typeof rawMouth !== 'string') {
    return { error: 'Not a voice card: mouth must be "piper" or "chatterbox".' };
  }
  const mouth = typeof rawMouth === 'string' ? rawMouth.trim() : 'piper';
  if (!MOUTHS.includes(mouth)) {
    return { error: 'Not a voice card: mouth must be "piper" or "chatterbox".' };
  }

  const rawVoice = readField(raw, 'voice');
  if (rawVoice !== undefined && rawVoice !== null && typeof rawVoice !== 'string') {
    return { error: 'Not a voice card: voice must be text.' };
  }
  const voice = typeof rawVoice === 'string' ? rawVoice.trim() : '';
  if (voice.length > MAX_VOICE) {
    return { error: `Not a voice card: voice is longer than ${MAX_VOICE} characters.` };
  }

  const rawId = readField(raw, 'id');
  let id: string;
  if (rawId === undefined || rawId === null || (typeof rawId === 'string' && rawId.trim() === '')) {
    id = slugify(name);
    if (!id) {
      return {
        error: 'Not a voice card: cannot make an id from the name; add an "id" such as "my-voice".',
      };
    }
  } else if (typeof rawId !== 'string') {
    return { error: 'Not a voice card: id must be text.' };
  } else {
    id = rawId.trim();
    if (!ID_PATTERN.test(id)) {
      return {
        error:
          'Not a voice card: id must be lowercase letters, digits and dashes, ' +
          'starting with a letter or digit (at most 40 characters).',
      };
    }
  }

  return { value: { id, name, mouth, voice, url } };
}

/** Check a persona JSON text; returns the cleaned persona or a clear error. */
export function parsePersona(text: string): { persona: ImportedPersona } | { error: string } {
  const json = parseJson(text, 'Not a persona file');
  if ('error' in json) return { error: json.error };
  const checked = validatePersona(json.value);
  if ('error' in checked) return { error: checked.error };
  return { persona: checked.value };
}

/** Check a voice card JSON text; returns the cleaned voice or a clear error. */
export function parseVoiceCard(text: string): { voice: ImportedVoice } | { error: string } {
  const json = parseJson(text, 'Not a voice card');
  if ('error' in json) return { error: json.error };
  const checked = validateVoice(json.value);
  if ('error' in checked) return { error: checked.error };
  return { voice: checked.value };
}

interface ImportState {
  personas: ImportedPersona[];
  voices: ImportedVoice[];
}

function emptyState(): ImportState {
  return { personas: [], voices: [] };
}

/** Keep the entries that validate, drop the rest, and keep the first of a repeated id. */
function keepValid<T extends { id: string }>(
  raw: unknown,
  validate: (value: unknown) => Parsed<T>,
): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const item of raw) {
    const checked = validate(item);
    if ('error' in checked) continue;
    if (seen.has(checked.value.id)) continue;
    seen.add(checked.value.id);
    kept.push(checked.value);
  }
  return kept;
}

function readStored(): ImportState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyState();
    return {
      personas: keepValid(readField(parsed, 'personas'), validatePersona),
      voices: keepValid(readField(parsed, 'voices'), validateVoice),
    };
  } catch {
    return emptyState();
  }
}

function persist(next: ImportState): boolean {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ personas: next.personas, voices: next.voices }),
    );
    return true;
  } catch {
    // Storage may be full or unavailable; the import is not kept, and the caller says so.
    return false;
  }
}

/**
 * The imports are read from localStorage on first use, kept in a module cache
 * (so the list identity is stable between changes, fit for
 * useSyncExternalStore), and replaced on every add or remove.
 */
let state: ImportState | null = null;
const listeners = new Set<() => void>();

function loadState(): ImportState {
  if (!state) state = readStored();
  return state;
}

function commit(next: ImportState): boolean {
  const saved = persist(next);
  if (!saved) return false;
  state = next;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One failing listener must not stop the others or fail the import.
    }
  }
  return true;
}

export function importedPersonas(): ImportedPersona[] {
  return loadState().personas;
}

export function importedVoices(): ImportedVoice[] {
  return loadState().voices;
}

export function addImportedPersona(p: ImportedPersona): ImportResult {
  const checked = validatePersona(p);
  if ('error' in checked) return { ok: false, error: checked.error };
  const current = loadState();
  if (current.personas.some((item) => item.id === checked.value.id)) {
    return { ok: false, error: 'A persona with this id is already imported.' };
  }
  if (!commit({ personas: [...current.personas, checked.value], voices: current.voices })) {
    return { ok: false, error: 'Could not save the import on this device.' };
  }
  return { ok: true };
}

export function removeImportedPersona(id: string): void {
  const current = loadState();
  const personas = current.personas.filter((item) => item.id !== id);
  if (personas.length === current.personas.length) return;
  commit({ personas, voices: current.voices });
}

export function addImportedVoice(v: ImportedVoice): ImportResult {
  const checked = validateVoice(v);
  if ('error' in checked) return { ok: false, error: checked.error };
  const current = loadState();
  if (current.voices.some((item) => item.id === checked.value.id)) {
    return { ok: false, error: 'A voice with this id is already imported.' };
  }
  if (!commit({ personas: current.personas, voices: [...current.voices, checked.value] })) {
    return { ok: false, error: 'Could not save the import on this device.' };
  }
  return { ok: true };
}

export function removeImportedVoice(id: string): void {
  const current = loadState();
  const voices = current.voices.filter((item) => item.id !== id);
  if (voices.length === current.voices.length) return;
  commit({ personas: current.personas, voices });
}

export function subscribeImports(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
