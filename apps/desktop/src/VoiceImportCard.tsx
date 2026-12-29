import { useEffect, useRef, useState, type ChangeEvent, type JSX } from 'react';
import {
  addImportedVoice,
  importedVoices,
  parseVoiceCard,
  removeImportedVoice,
  subscribeImports,
  type ImportedVoice,
} from './voiceImports';
import { voiceStore } from './voiceState';

const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } as const;

/** A picked file larger than this is refused before it is read (same cap as the parser). */
const MAX_FILE_BYTES = 64 * 1024;

/**
 * Settings → Voice: import a voice card (a JSON file naming a mouth, a voice
 * and a loopback URL) and keep it on this device. Each imported voice can be
 * applied to the voice settings with Use, or taken off the list with Remove.
 * Nothing here reaches the network: the card is read from the file the owner
 * picks, kept in this device's storage, and applied to this window's
 * `voiceStore`.
 */
export function VoiceImportCard(): JSX.Element {
  const [voices, setVoices] = useState<ImportedVoice[]>(() => [...importedVoices()]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  // The list follows the imports store, including changes made elsewhere.
  useEffect(() => {
    const update = () => setVoices([...importedVoices()]);
    const unsubscribe = subscribeImports(update);
    update();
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
    const parsed = parseVoiceCard(text);
    if (!('voice' in parsed)) {
      input.value = '';
      setError(parsed.error);
      return;
    }
    const added = addImportedVoice(parsed.voice);
    if (!added.ok) {
      input.value = '';
      setError(added.error ?? 'Could not import this voice.');
      return;
    }
    // Cleared before anything else so the same file can be picked again.
    input.value = '';
    setVoices([...importedVoices()]);
    setStatus(`Imported voice ${parsed.voice.name}.`);
  };

  const applyVoice = (voice: ImportedVoice) => {
    voiceStore.set({ mouth: voice.mouth, voice: voice.voice, url: voice.url });
  };

  const remove = (voice: ImportedVoice) => {
    removeImportedVoice(voice.id);
    setVoices([...importedVoices()]);
    setStatus('');
    setError('');
  };

  return (
    <section
      className="voice-import-card"
      aria-label="Import voice"
      data-search="voice.import import voice card json mouth model"
      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      <div style={row}>
        <button type="button" aria-label="Import voice…" onClick={() => inputRef.current?.click()}>
          Import voice…
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          Pick a voice card .json file. Saved on this device only.
        </span>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        aria-label="Voice card file"
        tabIndex={-1}
        data-search="voice.import.file"
        style={{ display: 'none' }}
        onChange={(event) => void onFile(event)}
      />
      {error && (
        <p className="muted voice-import-error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <p className="muted" role="status" style={{ margin: 0 }}>
        {status}
      </p>
      {voices.length > 0 ? (
        <ul
          aria-label="Imported voices"
          style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}
        >
          {voices.map((voice) => (
            <li
              key={voice.id}
              className="voice-import-row"
              style={{ ...row, justifyContent: 'space-between' }}
            >
              <span style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                <strong>{voice.name}</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  {`${voice.mouth} · ${voice.voice} · ${voice.url}`}
                </span>
              </span>
              <span style={{ ...row, gap: 4 }}>
                <button
                  type="button"
                  aria-label={`Use ${voice.name}`}
                  onClick={() => applyVoice(voice)}
                >
                  Use
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${voice.name}`}
                  onClick={() => remove(voice)}
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 11 }}>
          No imported voices yet.
        </p>
      )}
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>
        A Piper voice needs its .onnx model when the voice service starts (VOICE_PIPER_MODEL); a
        Chatterbox voice needs the sidecar (VOICE_MOUTH=chatterbox).
      </p>
    </section>
  );
}
