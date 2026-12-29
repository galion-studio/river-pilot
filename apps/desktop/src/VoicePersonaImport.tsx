import { useEffect, useRef, useState, type ChangeEvent, type JSX } from 'react';
import {
  addImportedPersona,
  importedPersonas,
  parsePersona,
  removeImportedPersona,
  subscribeImports,
  type ImportedPersona,
} from './voiceImports';
import { voiceStore } from './voiceState';

const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } as const;

/** A picked file larger than this is refused before it is read (same cap as the parser). */
const MAX_FILE_BYTES = 64 * 1024;

/**
 * Settings → Voice: import a persona from a JSON file picked on this device.
 * The file is read here with the web File API and parsed by `voiceImports`;
 * the imported personas stay in this device's storage until removed. Nothing
 * is sent anywhere.
 */
export function VoicePersonaImport(): JSX.Element {
  const [personas, setPersonas] = useState<ImportedPersona[]>(() => [...importedPersonas()]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const importButtonRef = useRef<HTMLButtonElement | null>(null);

  // The list follows the imports store, including changes made elsewhere.
  useEffect(() => {
    const unsubscribe = subscribeImports(() => setPersonas([...importedPersonas()]));
    return () => unsubscribe();
  }, []);

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setStatus('');
    setError('');
    if (file.size > MAX_FILE_BYTES) {
      input.value = '';
      setError('File too large: the limit is 64 KiB.');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      input.value = '';
      setError('Could not read the file.');
      return;
    }
    const parsed = parsePersona(text);
    if (!('persona' in parsed)) {
      input.value = '';
      setError(parsed.error);
      return;
    }
    const added = addImportedPersona(parsed.persona);
    if (!added.ok) {
      input.value = '';
      setError(added.error ?? 'Could not import this persona.');
      return;
    }
    input.value = '';
    setPersonas([...importedPersonas()]);
    setStatus(`Imported persona ${parsed.persona.name}.`);
  };

  const remove = (id: string) => {
    const name = importedPersonas().find((item) => item.id === id)?.name ?? id;
    removeImportedPersona(id);
    // A removed persona must not stay selected: fall back to the product voice.
    if (voiceStore.get().persona === id) voiceStore.set({ persona: 'galion-one' });
    setPersonas([...importedPersonas()]);
    setStatus(`Removed persona ${name}.`);
    setError('');
    importButtonRef.current?.focus();
  };

  return (
    <section
      className="voice-persona-import"
      aria-label="Import persona"
      data-search="voice.persona.import import persona json file"
      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      <div style={row}>
        <button
          ref={importButtonRef}
          type="button"
          aria-label="Import persona…"
          onClick={() => inputRef.current?.click()}
        >
          Import persona…
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          Pick a persona .json file. Saved on this device only.
        </span>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        aria-label="Persona file"
        tabIndex={-1}
        data-search="voice.persona.import.file"
        style={{ display: 'none' }}
        onChange={(event) => void onFile(event)}
      />
      {error && (
        <p className="muted voice-persona-import-error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <p className="muted" role="status" style={{ margin: 0 }}>
        {status}
      </p>
      {personas.length > 0 ? (
        <ul
          aria-label="Imported personas"
          style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}
        >
          {personas.map((persona) => (
            <li
              key={persona.id}
              className="voice-persona-import-row"
              style={{ ...row, justifyContent: 'space-between' }}
            >
              <span>
                <strong>{persona.name}</strong>{' '}
                <span className="muted" style={{ fontSize: 11 }}>
                  {persona.id}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${persona.name}`}
                onClick={() => remove(persona.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 11 }}>
          No imported personas.
        </p>
      )}
    </section>
  );
}
