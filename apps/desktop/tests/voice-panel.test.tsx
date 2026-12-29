// @vitest-environment jsdom
// The sidebar VOICE panel, rendered for real. voiceApi is mocked so nothing is
// ever sent to the loopback voice service on 127.0.0.1:7891, and voiceState is
// loaded fresh after clearing storage in each test, the way a newly opened
// window reads it.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceHealth } from '../src/voiceApi';

const api = vi.hoisted(() => ({
  voiceHealth: vi.fn<(url: string) => Promise<VoiceHealth | null>>(),
  voiceSetMic: vi.fn<(url: string, muted: boolean) => Promise<boolean>>(),
}));

vi.mock('../src/voiceApi', () => ({
  voiceHealth: api.voiceHealth,
  voiceSetMic: api.voiceSetMic,
}));

let VoicePanel: (typeof import('../src/VoicePanel'))['VoicePanel'];
let state: typeof import('../src/voiceState');
let imports: typeof import('../src/voiceImports');
let container: HTMLDivElement | null = null;
let root: Root | null = null;

/** Unmounts whatever the test rendered, so the 3 s health poll is cancelled. */
async function unmount() {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
}

async function renderPanel() {
  const onOpenSettings = vi.fn();
  const el = document.createElement('div');
  document.body.append(el);
  const mounted = createRoot(el);
  container = el;
  root = mounted;
  await act(async () => {
    mounted.render(<VoicePanel onOpenSettings={onOpenSettings} />);
  });
  return { el, onOpenSettings };
}

function button(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button labelled "${label}"`);
  return found;
}

const status = (el: HTMLElement) => el.querySelector('.voice-state')?.textContent;
const detail = (el: HTMLElement) => el.querySelector('.voice-detail')?.textContent;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  vi.resetModules();
  api.voiceHealth.mockReset();
  api.voiceSetMic.mockReset();
  api.voiceHealth.mockResolvedValue(null);
  api.voiceSetMic.mockResolvedValue(true);
  state = await import('../src/voiceState');
  imports = await import('../src/voiceImports');
  ({ VoicePanel } = await import('../src/VoicePanel'));
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('VoicePanel', () => {
  it('shows Voice ready and the live mouth/voice the service reports', async () => {
    api.voiceHealth.mockResolvedValue({ ok: true, mouth: 'chatterbox', voice: 'chatterbox' });
    const { el } = await renderPanel();
    // The settings still say piper; the live service's values win once /health lands.
    expect(state.voiceStore.get().mouth).toBe('piper');

    await vi.waitFor(() => expect(status(el)).toBe('Voice ready'));
    expect(detail(el)).toBe('chatterbox · chatterbox');
    expect(el.querySelector('.status-dot')?.className).toBe('status-dot connected');
    expect(api.voiceHealth).toHaveBeenCalledWith('http://127.0.0.1:7891');
  });

  it('shows Voice offline and falls back to the settings when health is null', async () => {
    let answer!: (health: VoiceHealth | null) => void;
    api.voiceHealth.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { el } = await renderPanel();
    expect(api.voiceHealth).toHaveBeenCalledTimes(1);
    // Before the first poll answers, the panel already reads as offline.
    expect(status(el)).toBe('Voice offline');
    expect(detail(el)).toBe('piper · en_US-ljspeech-medium');

    await act(async () => answer(null));
    expect(status(el)).toBe('Voice offline');
    expect(detail(el)).toBe('piper · en_US-ljspeech-medium');
    expect(el.querySelector('.status-dot')?.className).toBe('status-dot');
  });

  it('shows the persona from voiceStore and no internal badge on the product voice', async () => {
    api.voiceHealth.mockResolvedValue(null);
    const { el } = await renderPanel();

    expect(el.querySelector('.voice-persona-name')?.textContent).toBe('Galion One');
    expect(el.querySelector('.voice-internal')).toBeNull();

    // An unknown id falls back to the product voice.
    await act(async () => state.voiceStore.set({ persona: 'not-a-persona' }));
    expect(el.querySelector('.voice-persona-name')?.textContent).toBe('Galion One');
    expect(el.querySelector('.voice-internal')).toBeNull();
  });

  it('shows an imported persona with its internal badge and falls back once it is removed', async () => {
    api.voiceHealth.mockResolvedValue(null);
    const { el } = await renderPanel();
    expect(el.querySelector('.voice-persona-name')?.textContent).toBe('Galion One');

    let added: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      added = imports.addImportedPersona({
        id: 'imported-one',
        name: 'Imported One',
        tag: 't',
        description: 'd',
        register: 'r',
        internal: true,
      });
      state.voiceStore.set({ persona: 'imported-one' });
    });
    expect(added).toEqual({ ok: true });
    expect(el.querySelector('.voice-persona-name')?.textContent).toBe('Imported One');
    expect(el.querySelector('.voice-internal')?.textContent).toBe('internal');

    // The stored persona id still names the import; removing the import makes
    // voicePersona fall back to the product voice, and the panel follows.
    await act(async () => imports.removeImportedPersona('imported-one'));
    expect(state.voiceStore.get().persona).toBe('imported-one');
    expect(el.querySelector('.voice-persona-name')?.textContent).toBe('Galion One');
    expect(el.querySelector('.voice-internal')).toBeNull();
  });

  it('clicking the mic button flips muted in voiceStore and tells the service', async () => {
    api.voiceHealth.mockResolvedValue({ ok: true });
    const { el } = await renderPanel();
    expect(state.voiceStore.get().muted).toBe(true);

    // The button names the action it offers: muted shows "Unmute mic".
    await act(async () => button(el, 'Unmute mic').click());
    expect(state.voiceStore.get().muted).toBe(false);
    expect(api.voiceSetMic).toHaveBeenCalledTimes(1);
    expect(api.voiceSetMic).toHaveBeenLastCalledWith('http://127.0.0.1:7891', false);
    expect(button(el, 'Mute mic')).toBeTruthy();

    await act(async () => button(el, 'Mute mic').click());
    expect(state.voiceStore.get().muted).toBe(true);
    expect(api.voiceSetMic).toHaveBeenCalledTimes(2);
    expect(api.voiceSetMic).toHaveBeenLastCalledWith('http://127.0.0.1:7891', true);
    expect(button(el, 'Unmute mic')).toBeTruthy();
  });

  it('clicking Voice settings calls onOpenSettings', async () => {
    api.voiceHealth.mockResolvedValue(null);
    const { el, onOpenSettings } = await renderPanel();
    expect(onOpenSettings).not.toHaveBeenCalled();

    await act(async () => button(el, 'Voice settings').click());
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('polls /health every 3 s and stops polling on unmount', async () => {
    vi.useFakeTimers();
    api.voiceHealth.mockResolvedValue({ ok: true, mouth: 'chatterbox', voice: 'chatterbox' });
    const { el } = await renderPanel();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.voiceHealth).toHaveBeenCalledTimes(1);
    expect(status(el)).toBe('Voice ready');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(api.voiceHealth).toHaveBeenCalledTimes(2);

    await unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(api.voiceHealth).toHaveBeenCalledTimes(2);
  });
});
