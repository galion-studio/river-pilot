/**
 * Voice for River Pilot: the loopback voice service client (127.0.0.1:7891 by
 * default). The window calls it directly; the app's CSP allows this loopback
 * origin in connect-src (src-tauri/tauri.conf.json).
 */

export interface VoiceHealth {
  ok?: boolean;
  service?: string;
  version?: string;
  state?: string;
  mouth?: string;
  voice?: string;
  sample_rate?: number;
  /** 'open' | 'muted' when the service reports a mic state. */
  mic?: string;
  requests?: number;
  uptime_s?: number;
}

function base(url: string): string {
  return url.trim().replace(/\/+$/, '') || 'http://127.0.0.1:7891';
}

/** `GET /health`; null when the service is not reachable. */
export async function voiceHealth(url: string, timeoutMs = 1500): Promise<VoiceHealth | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${base(url)}/health`, { signal: ac.signal });
    if (!res.ok) return null;
    return (await res.json()) as VoiceHealth;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** `POST /say`; the WAV bytes, or null on any failure. `signal` aborts it from outside. */
export async function voiceSay(
  url: string,
  text: string,
  timeoutMs = 30000,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const relay = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', relay, { once: true });
  }
  try {
    const res = await fetch(`${base(url)}/say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}

/** `POST /mic` with `{ "muted": boolean }`; true when the service took it. */
export async function voiceSetMic(url: string, muted: boolean): Promise<boolean> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 1500);
  try {
    const res = await fetch(`${base(url)}/mic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ muted }),
      signal: ac.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
