import { useEffect, useReducer, useState } from 'react';
import { hearHealth, type HearHealth } from './hearClient';
import { SettingsGroup, SettingsMore } from './settingsSearch';
import { voiceHealth, voiceSetMic, type VoiceHealth } from './voiceApi';
import { VoiceFlowDiagram } from './VoiceFlowDiagram';
import { VoiceImportCard } from './VoiceImportCard';
import { subscribeImports } from './voiceImports';
import { VoicePersonaImport } from './VoicePersonaImport';
import { allPersonas } from './voicePersonas';
import { isLoopbackUrl, voiceHearUrl, voiceStore, voiceUrl } from './voiceState';
import { VoiceTestMic } from './VoiceTestMic';
import { VoiceTestSay } from './VoiceTestSay';

/** How often the page asks the loopback voice service whether it is up. */
const HEALTH_POLL_MS = 3000;

/** How often the page asks the loopback ear service (Vosk) whether it is up. */
const HEAR_POLL_MS = 5000;

/** The mouths Settings offers: Piper on the CPU by default, Chatterbox opt-in on a GPU sidecar. */
const MOUTHS: { value: string; name: string; detail: string }[] = [
  {
    value: 'piper',
    name: 'Piper',
    detail: 'CPU voice, the default. A stock Piper voice that runs on this computer.',
  },
  {
    value: 'chatterbox',
    name: 'Chatterbox',
    detail: 'GPU sidecar, opt-in. A larger voice that runs on a GPU sidecar beside the service.',
  },
];

/** The status line: ready or offline, with the version and mouth the service reports. */
function serviceLine(health: VoiceHealth | null | undefined): string {
  if (health === undefined) return 'Checking the voice service…';
  if (health === null) return 'Voice service offline';
  const parts = ['Voice service ready'];
  if (health.version) parts.push(`version ${health.version}`);
  if (health.mouth) parts.push(`mouth ${health.mouth}`);
  return parts.join(' · ');
}

/**
 * Settings → Voice: the loopback voice service the window speaks through and
 * the voice's device-local preferences. Everything here is kept on this device
 * by `voiceStore`; none of it is written to the daemon's config.
 */
export function VoiceSettings() {
  const settings = voiceStore.use();
  // A saved URL that is not loopback is not one the service may be reached at:
  // the page shows the default, and a field left shows it too.
  const url = voiceUrl(settings.url);
  const [health, setHealth] = useState<VoiceHealth | null | undefined>(undefined);
  // undefined: not asked yet; null: the ear is not reachable; object: its /health.
  const [earHealth, setEarHealth] = useState<HearHealth | null | undefined>(undefined);
  // What the URL field holds while it is being typed, and the saved URL it was
  // typed over: a URL saved elsewhere shows here in place of a stale draft.
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const urlDraft = draft !== null && draft.base === url ? draft.value : url;
  const hearUrl = voiceHearUrl(settings.hearUrl);
  // Imported personas and voices can change while the page shows (import,
  // remove): re-render when the imports store changes so the persona radios
  // read `allPersonas()` afresh.
  const [, bumpImports] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeImports(bumpImports), []);

  // Readiness is the service's `/health`, polled while the page shows.
  useEffect(() => {
    let live = true;
    const check = () => {
      void voiceHealth(url).then((answer) => {
        if (live) setHealth(answer);
      });
    };
    check();
    const timer = window.setInterval(check, HEALTH_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [url]);

  // The ear (Vosk sidecar) is polled the same way; nothing is known before its first answer.
  useEffect(() => {
    let live = true;
    const check = () => {
      void hearHealth(hearUrl).then((answer) => {
        if (live) setEarHealth(answer);
      });
    };
    check();
    const timer = window.setInterval(check, HEAR_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [hearUrl]);

  // What the flow diagram and the test cards show: the live service's mouth and
  // voice, the polled ear, and the microphone the test card asks for itself.
  const ear: 'ready' | 'off' | 'unknown' =
    earHealth === undefined ? 'unknown' : earHealth?.ok ? 'ready' : 'off';
  const mouth: 'piper' | 'chatterbox' | 'off' =
    health?.mouth === 'chatterbox' ? 'chatterbox' : health ? 'piper' : 'off';
  const voice = health?.voice ?? settings.voice;

  const urlOk = isLoopbackUrl(urlDraft);
  // Typing only holds the draft: saving each prefix of a URL as it is typed sent
  // the health poll to addresses that are not services yet.
  const changeUrl = (value: string) => {
    setDraft({ base: url, value });
  };
  const settleUrl = () => {
    const value = urlDraft.trim();
    setDraft(null);
    if (!isLoopbackUrl(value)) {
      // Not one the service may be reached at: show the loopback URL again.
      if (url !== settings.url) voiceStore.set({ url });
      return;
    }
    if (value !== settings.url) voiceStore.set({ url: value });
  };
  const toggleMic = () => {
    const muted = !settings.muted;
    voiceStore.set({ muted });
    // Best effort: the service may be off, and the switch still holds locally.
    void voiceSetMic(url, muted);
  };

  return (
    <SettingsGroup title="Voice" aria-label="Voice" className="voice-settings">
      <p className="muted voice-status" role="status" data-search="voice.status service health">
        {serviceLine(health)}
      </p>
      <div
        className="voice-bench"
        data-search="voice.test test the voice bench diagram speaker microphone say phrase"
      >
        <h3 className="voice-test-title" style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
          Test the voice
        </h3>
        <VoiceFlowDiagram mic="unknown" ear={ear} mouth={mouth} voice={voice} />
        <div className="voice-tests" style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <VoiceTestSay url={url} mouth={mouth} voice={voice} />
          </div>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <VoiceTestMic hearUrl={hearUrl} />
          </div>
        </div>
        <p className="muted voice-ear-hint" style={{ margin: 0, fontSize: 11 }}>
          Ear on {hearUrl} — start it with voice\start-hear.ps1.
        </p>
      </div>
      <label data-search="voice.url service url loopback">
        <span>Service URL</span>
        <input
          type="text"
          inputMode="url"
          spellCheck={false}
          aria-invalid={!urlOk}
          aria-describedby="voice-url-help"
          value={urlDraft}
          onChange={(event) => changeUrl(event.target.value)}
          onBlur={settleUrl}
          onKeyDown={(event) => {
            if (event.key === 'Enter') settleUrl();
          }}
        />
      </label>
      <p className="muted" id="voice-url-help">
        Loopback only, such as http://127.0.0.1:7891. Saved on this device.
      </p>
      {!urlOk && (
        <p className="muted voice-url-error" role="alert">
          Enter a loopback address, such as http://127.0.0.1:7891.
        </p>
      )}
      <div className="voice-field" data-search="voice.persona persona speech register">
        <span className="voice-field-label">Persona</span>
        <div role="radiogroup" aria-label="Persona" className="voice-options">
          {allPersonas().map((persona) => {
            const checked = settings.persona === persona.id;
            return (
              <label key={persona.id} className="voice-option">
                <input
                  type="radio"
                  name="voice-persona"
                  value={persona.id}
                  checked={checked}
                  onChange={() => voiceStore.set({ persona: persona.id })}
                />
                <span>
                  <strong>
                    <span>{persona.name}</span>
                    {persona.internal && (
                      <span className="settings-badge">Internal — admin testing only</span>
                    )}
                  </strong>
                  <span className="muted">{persona.tag}</span>
                  <span className="muted">{persona.description}</span>
                </span>
              </label>
            );
          })}
        </div>
        <VoicePersonaImport />
      </div>
      <div
        className="voice-field"
        data-search="voice.mouth voice.voice mouth voice piper chatterbox label"
      >
        <span className="voice-field-label">Mouth</span>
        <div role="radiogroup" aria-label="Mouth" className="voice-options">
          {MOUTHS.map((mouth) => {
            const checked = settings.mouth === mouth.value;
            return (
              <label key={mouth.value} className="voice-option">
                <input
                  type="radio"
                  name="voice-mouth"
                  value={mouth.value}
                  checked={checked}
                  onChange={() => voiceStore.set({ mouth: mouth.value })}
                />
                <span>
                  <strong>{mouth.name}</strong>
                  <span className="muted">{mouth.detail}</span>
                </span>
              </label>
            );
          })}
        </div>
        <label>
          <span>Voice</span>
          <input
            type="text"
            spellCheck={false}
            value={settings.voice}
            data-search="voice.voice voice label piper"
            onChange={(event) => voiceStore.set({ voice: event.target.value })}
          />
        </label>
        <VoiceImportCard />
      </div>
      <div className="settings-row voice-mic" data-search="voice.muted mic microphone mute">
        <span>Microphone</span>
        <button type="button" aria-pressed={settings.muted} onClick={toggleMic}>
          {settings.muted ? 'Unmute mic' : 'Mute mic'}
        </button>
      </div>
      <p className="muted">
        {settings.muted
          ? 'The voice interface’s microphone is muted: it does not listen.'
          : 'The voice interface listens through the microphone.'}
      </p>
      <label className="check" data-search="voice.autoSpeak spoken replies aloud auto speak">
        <input
          type="checkbox"
          checked={settings.autoSpeak}
          onChange={(event) => voiceStore.set({ autoSpeak: event.target.checked })}
        />
        <span>Speak replies aloud</span>
      </label>
      <p className="muted">
        Reads each finished reply through the voice service. Saved on this device.
      </p>
      <SettingsMore summary="What is spoken">
        <ul
          className="muted voice-spoken"
          style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}
        >
          <li>Only replies that finish in the thread you are viewing, each spoken once.</li>
          <li>Never history on screen, never your own messages, never background replies.</li>
          <li>
            Cut to 600 characters at a sentence end; [tags] are stripped and whitespace flattened.
          </li>
          <li>Waits 30 s for Piper and 600 s on Chatterbox.</li>
          <li>Stops when you send, switch thread, mute, untick this box, or press Stop.</li>
          <li>
            The mic button in the composer dictates; the session button there starts voice-to-voice.
          </li>
        </ul>
      </SettingsMore>
    </SettingsGroup>
  );
}
