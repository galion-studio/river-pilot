/**
 * Voice for River Pilot: the loopback ear service client (127.0.0.1:7895 by
 * default). The ear is the Vosk sidecar (voice/hear/hear_server.py in the
 * nest); the window posts microphone WAV bytes to it and gets a transcript
 * back. Nothing is stored and nothing leaves loopback.
 */

export interface HearHealth {
  ok?: boolean;
  service?: string;
  state?: string;
  model?: string;
  requests?: number;
  uptime_s?: number;
}

/** The default loopback address of the ear service. */
export const HEAR_DEFAULT_URL = 'http://127.0.0.1:7895';

function base(url: string): string {
  return url.trim().replace(/\/+$/, '') || HEAR_DEFAULT_URL;
}

/**
 * One request with a timeout. The abort signal cancels a real fetch, and the
 * raced timer settles the call with null even when a fetch implementation
 * ignores the signal and never resolves. Null on a network error or a timeout.
 */
async function request(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response | null> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetch(url, { ...init, signal: ac.signal }), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A JSON body that is a plain object, or null for anything else. */
function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** `GET /health`; null when the ear service is not reachable or answers badly. */
export async function hearHealth(url: string, timeoutMs = 1500): Promise<HearHealth | null> {
  const res = await request(`${base(url)}/health`, {}, timeoutMs);
  if (!res?.ok) return null;
  try {
    const body = plainObject(await res.json());
    return body as HearHealth | null;
  } catch {
    return null;
  }
}

/**
 * `POST /hear` with the WAV bytes as `Content-Type: audio/wav`; the transcript
 * ('' allowed), or null on any failure, a non-2xx answer, or bad JSON.
 */
export async function hear(
  url: string,
  wav: ArrayBuffer,
  timeoutMs = 15000,
): Promise<string | null> {
  const res = await request(
    `${base(url)}/hear`,
    { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav },
    timeoutMs,
  );
  if (!res?.ok) return null;
  try {
    const body = plainObject(await res.json());
    if (!body) return null;
    if (body.ok === false) return null;
    return typeof body.text === 'string' ? body.text : null;
  } catch {
    return null;
  }
}
