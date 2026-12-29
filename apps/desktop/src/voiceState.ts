import { useSyncExternalStore } from 'react';

/**
 * Voice for River Pilot: device-local voice settings, shared by the sidebar
 * VOICE panel (VoicePanel.tsx) and the Settings Voice page (VoiceSettings.tsx).
 * Kept on this device like the other display preferences; the voice service
 * itself stays on 127.0.0.1 and holds no settings.
 */
export interface VoiceSettings {
  /** The voice interface's mic is muted: it does not listen. */
  muted: boolean;
  /** Persona id, from voicePersonas.ts. */
  persona: string;
  /** Mouth id: 'piper' (CPU, default) or 'chatterbox' (GPU sidecar, opt-in). */
  mouth: string;
  /** Voice label shown in the UI. */
  voice: string;
  /** Speak each finished reply aloud. */
  autoSpeak: boolean;
  /** Loopback URL of the voice service. */
  url: string;
  /** Loopback URL of the hear (Vosk ear) service, default http://127.0.0.1:7895. */
  hearUrl: string;
}

export const VOICE_DEFAULTS: VoiceSettings = {
  muted: true,
  persona: 'galion-one',
  mouth: 'piper',
  voice: 'en_US-ljspeech-medium',
  autoSpeak: false,
  url: 'http://127.0.0.1:7891',
  hearUrl: 'http://127.0.0.1:7895',
};

const KEY = 'riverPilot.voice.v1';
const listeners = new Set<() => void>();

function read(): VoiceSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return VOICE_DEFAULTS;
    const saved = JSON.parse(raw) as Partial<VoiceSettings> | null;
    return { ...VOICE_DEFAULTS, ...(saved ?? {}) };
  } catch {
    return VOICE_DEFAULTS;
  }
}

let current: VoiceSettings = read();

export const voiceStore = {
  get: (): VoiceSettings => current,
  set(patch: Partial<VoiceSettings>): void {
    current = { ...current, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      // Storage may be unavailable; keep the value in memory for this window.
    }
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** React hook: the current settings, re-rendering on change. */
  use(): VoiceSettings {
    return useSyncExternalStore(voiceStore.subscribe, voiceStore.get, voiceStore.get);
  },
};

/**
 * Whether `value` is a loopback http URL the voice or hear service may be
 * reached at: http://localhost, http://[::1] or http://127.x.x.x, any port.
 * Plain http only: the app's CSP allows http loopback origins, not https.
 */
export function isLoopbackUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:') return false;
    // A bare origin only: no user:pass@, no path, no query or hash - /say is
    // appended to the origin, so anything else would reach the wrong route.
    if (parsed.username || parsed.password) return false;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return false;
    if (parsed.search || parsed.hash) return false;
    const host = parsed.hostname;
    if (host === 'localhost' || host === '[::1]' || host === '::1') return true;
    const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return false;
    return match.slice(1).every((part) => Number(part) <= 255);
  } catch {
    return false;
  }
}

/** The URL the window may call: the saved one when it is loopback, else the default. */
export function voiceUrl(url: string): string {
  return isLoopbackUrl(url) ? url.trim() : VOICE_DEFAULTS.url;
}

/** The hear (Vosk ear) URL the window may call: the saved one when it is loopback, else the default. */
export function voiceHearUrl(url: string): string {
  return isLoopbackUrl(url) ? url.trim() : VOICE_DEFAULTS.hearUrl;
}
