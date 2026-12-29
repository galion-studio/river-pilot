// The loopback ear client. `fetch` is stubbed, so the real hear service on
// 127.0.0.1:7895 is never contacted; timeouts run on fake timers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEAR_DEFAULT_URL, hear, hearHealth } from '../src/hearClient';

/** Four bytes standing in for the WAV bytes recorded from the microphone. */
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;

/** A stand-in for a response from the loopback ear service. */
function reply(ok: boolean, body: unknown = {}) {
  return {
    ok,
    json: async () => body,
  };
}

type Fetch = (url: string, init?: RequestInit) => Promise<ReturnType<typeof reply>>;

function stubFetch(handler: Fetch) {
  const fetch = vi.fn<Fetch>(handler);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** A fetch that never answers, to prove the timeout settles the call itself. */
function stubHungFetch() {
  return stubFetch(() => new Promise<never>(() => {}));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('hearHealth', () => {
  it('GETs /health and returns what the ear service reports', async () => {
    const health = {
      ok: true,
      service: 'river-pilot-hear',
      state: 'ready',
      model: 'vosk-model-small-en-us-0.15',
      requests: 3,
      uptime_s: 12.5,
    };
    const fetch = stubFetch(async () => reply(true, health));

    await expect(hearHealth('http://127.0.0.1:7895')).resolves.toEqual(health);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7895/health');
    expect(init?.method).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('trims trailing slashes and falls back to the default base for a blank url', async () => {
    const fetch = stubFetch(async () => reply(true, {}));

    await hearHealth('http://localhost:7895///');
    await hearHealth('   ');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:7895/health',
      'http://127.0.0.1:7895/health',
    ]);
    expect(HEAR_DEFAULT_URL).toBe('http://127.0.0.1:7895');
  });

  it('is null when the service answers an error, cannot be reached, or answers bad JSON', async () => {
    stubFetch(async () => reply(false, { ok: true }));
    await expect(hearHealth('http://127.0.0.1:7895')).resolves.toBeNull();

    stubFetch(async () => {
      throw new TypeError('connection refused');
    });
    await expect(hearHealth('http://127.0.0.1:7895')).resolves.toBeNull();

    stubFetch(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }));
    await expect(hearHealth('http://127.0.0.1:7895')).resolves.toBeNull();

    stubFetch(async () => reply(true, null));
    await expect(hearHealth('http://127.0.0.1:7895')).resolves.toBeNull();
  });

  it('gives up after 1500 ms by default when the fetch never resolves', async () => {
    vi.useFakeTimers();
    const fetch = stubHungFetch();
    const pending = hearHealth('http://127.0.0.1:7895');
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(1499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBeNull();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

describe('hear', () => {
  it('POSTs the WAV bytes to /hear as audio/wav and returns the transcript', async () => {
    const fetch = stubFetch(async () => reply(true, { ok: true, text: 'hello there' }));

    await expect(hear('http://127.0.0.1:7895/', WAV)).resolves.toBe('hello there');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:7895/hear');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'audio/wav' });
    expect(init?.body).toBe(WAV);
    expect(init?.body).toBeInstanceOf(ArrayBuffer);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('falls back to the default base for a blank url', async () => {
    const fetch = stubFetch(async () => reply(true, { ok: true, text: 'hi' }));

    await hear('   ', WAV);
    expect(fetch.mock.calls[0][0]).toBe('http://127.0.0.1:7895/hear');
  });

  it("returns '' when the ear heard nothing", async () => {
    stubFetch(async () => reply(true, { ok: true, text: '' }));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBe('');
  });

  it('is null on a non-2xx answer or a network failure', async () => {
    stubFetch(async () => reply(false, { ok: true, text: 'ignored' }));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();

    stubFetch(async () => {
      throw new Error('socket closed');
    });
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();
  });

  it('is null on bad JSON, a refused answer, or a missing text', async () => {
    stubFetch(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();

    stubFetch(async () => reply(true, { ok: false, text: 'should not pass' }));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();

    stubFetch(async () => reply(true, { ok: true }));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();

    stubFetch(async () => reply(true, 'not an object'));
    await expect(hear('http://127.0.0.1:7895', WAV)).resolves.toBeNull();
  });

  it('gives up after 15000 ms by default when the fetch never resolves', async () => {
    vi.useFakeTimers();
    const fetch = stubHungFetch();
    const pending = hear('http://127.0.0.1:7895', WAV);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(14999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBeNull();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('takes a custom timeout', async () => {
    vi.useFakeTimers();
    stubHungFetch();
    const pending = hear('http://127.0.0.1:7895', WAV, 200);
    await vi.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toBeNull();
  });
});
