import { useEffect, useState, useSyncExternalStore } from 'react';
import { voiceHealth, voiceSetMic, type VoiceHealth } from './voiceApi';
import { importedPersonas, subscribeImports } from './voiceImports';
import { voicePersona } from './voicePersonas';
import { voiceStore, voiceUrl } from './voiceState';

/** How often the VOICE panel asks the loopback voice service whether it is up. */
const HEALTH_POLL_MS = 3000;

/**
 * The sidebar VOICE panel: the voice interface's microphone switch and its key
 * settings, always shown directly above the Backlog section. Readiness and the
 * live mouth/voice come from the loopback voice service's `/health` (polled,
 * cancelled on unmount); the settings themselves live in voiceStore.
 */
export function VoicePanel({ onOpenSettings }: { onOpenSettings: () => void }) {
  const settings = voiceStore.use();
  // Imported personas live on this device and an import can be added or
  // removed while the panel is open (Settings → Voice): the imported list is a
  // stable snapshot, replaced on every change, so subscribing to it re-renders
  // the panel and the persona below resolves against the current imports.
  useSyncExternalStore(subscribeImports, importedPersonas, importedPersonas);
  // undefined: not polled yet; null: service unreachable; object: its /health.
  const [health, setHealth] = useState<VoiceHealth | null | undefined>(undefined);
  const ready = health != null;
  // Loopback only: a saved URL that is not loopback never receives a request.
  const url = voiceUrl(settings.url);

  useEffect(() => {
    let live = true;
    const check = async () => {
      const result = await voiceHealth(url);
      if (live) setHealth(result);
    };
    void check();
    const timer = setInterval(() => void check(), HEALTH_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [url]);

  const persona = voicePersona(settings.persona);
  // The service's live mouth/voice when it reports one; settings otherwise.
  const mouth = health?.mouth?.trim() || settings.mouth;
  const voice = health?.voice?.trim() || settings.voice;
  const toggleMute = () => {
    const muted = !settings.muted;
    voiceStore.set({ muted });
    // Best effort: the service may be off, and the switch still holds locally.
    void voiceSetMic(url, muted);
  };

  return (
    <div className="voice-panel">
      <div className="voice-head">
        <span>VOICE</span>
        <span className="voice-state" role="status">
          <span className={ready ? 'status-dot connected' : 'status-dot'} aria-hidden="true" />
          {ready ? 'Voice ready' : 'Voice offline'}
        </span>
      </div>
      <div className="voice-persona">
        <span className="voice-persona-name">{persona.name}</span>
        {persona.internal && <span className="voice-internal">internal</span>}
      </div>
      <div className="voice-detail">
        {mouth} · {voice}
      </div>
      <div className="voice-actions">
        <button type="button" onClick={toggleMute}>
          {settings.muted ? 'Unmute mic' : 'Mute mic'}
        </button>
        <button type="button" onClick={onOpenSettings}>
          Voice settings
        </button>
      </div>
    </div>
  );
}
