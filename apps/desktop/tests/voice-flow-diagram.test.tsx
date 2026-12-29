// @vitest-environment jsdom
// VoiceFlowDiagram, rendered for real: the six-stage speaking/hearing chain
// shown in Settings -> Voice. Pure markup: no fetch, no media devices, no
// store, nothing to stub but React's act environment.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VoiceFlowDiagram,
  type FlowStage,
  type VoiceFlowDiagramProps,
} from '../src/VoiceFlowDiagram';

const STAGES: FlowStage[] = ['mic', 'vad', 'ear', 'thread', 'mouth', 'speaker'];

const BASE: VoiceFlowDiagramProps = {
  mic: 'ready',
  ear: 'ready',
  mouth: 'piper',
  voice: 'en_US-ljspeech-medium',
};

const LEGEND =
  'In a voice session the mic hears you, the ear turns speech into text, the thread answers, the mouth speaks the reply.';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** Renders the diagram with the given props over the live defaults. */
async function renderFlow(overrides: Partial<VoiceFlowDiagramProps> = {}): Promise<HTMLDivElement> {
  await act(async () => {
    root.render(<VoiceFlowDiagram {...BASE} {...overrides} />);
  });
  return container;
}

function stageBox(el: HTMLElement, stage: FlowStage): SVGGElement {
  const box = el.querySelector<SVGGElement>(`[data-stage="${stage}"]`);
  if (!box) throw new Error(`no stage "${stage}"`);
  return box;
}

/** The one state class (ok | off | unknown) on a stage's dot circle. */
function dotState(el: HTMLElement, stage: FlowStage): string {
  const dot = stageBox(el, stage).querySelector('circle.flow-dot');
  if (!dot) throw new Error(`no flow dot in "${stage}"`);
  const states = [...dot.classList].filter((name) => name !== 'flow-dot');
  expect(states).toHaveLength(1);
  return states[0];
}

const caption = (el: HTMLElement, stage: FlowStage) =>
  stageBox(el, stage).querySelector('.flow-caption')?.textContent;

const voiceLabel = (el: HTMLElement) =>
  stageBox(el, 'mouth').querySelector('.flow-voice')?.textContent;

describe('VoiceFlowDiagram', () => {
  it('renders the six stages in order, each a box with a title and one dot', async () => {
    const el = await renderFlow();
    const boxes = [...el.querySelectorAll('g[data-stage]')];
    expect(boxes.map((box) => box.getAttribute('data-stage'))).toEqual(STAGES);
    expect(boxes.map((box) => box.querySelector('.flow-title')?.textContent)).toEqual([
      'Mic',
      'VAD',
      'Ear',
      'Thread',
      'Mouth',
      'Speaker',
    ]);
    for (const stage of STAGES) {
      expect(stageBox(el, stage).querySelectorAll('circle.flow-dot')).toHaveLength(1);
      expect(stageBox(el, stage).querySelector('rect.flow-box')).not.toBeNull();
    }
    // Five arrows join the six boxes.
    expect(el.querySelectorAll('.flow-arrow')).toHaveLength(5);
  });

  it('is labelled "Voice flow" on a responsive inline SVG', async () => {
    const el = await renderFlow();
    const svg = el.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Voice flow');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 560 90');
    expect(svg?.style.display).toBe('block');
    expect(svg?.style.width).toBe('100%');
    expect(svg?.style.height).toBe('auto');
  });

  it('prints the legend line under the drawing', async () => {
    const el = await renderFlow();
    expect(el.querySelector('.flow-legend')?.textContent).toBe(LEGEND);
  });

  it('writes the captions under each box', async () => {
    const el = await renderFlow();
    expect(caption(el, 'mic')).toBe('microphone');
    expect(caption(el, 'vad')).toBe('level / end of speech');
    expect(caption(el, 'ear')).toBe('Vosk → text');
    expect(caption(el, 'thread')).toBe('River Pilot replies');
    expect(caption(el, 'speaker')).toBe('plays the WAV');
  });

  it('shows Mic and VAD live when the microphone is ready', async () => {
    const el = await renderFlow({ mic: 'ready' });
    expect(dotState(el, 'mic')).toBe('ok');
    expect(dotState(el, 'vad')).toBe('ok');
  });

  it('shows Mic and VAD off when the microphone is absent or denied', async () => {
    for (const mic of ['none', 'denied'] as const) {
      const el = await renderFlow({ mic });
      expect(dotState(el, 'mic')).toBe('off');
      expect(dotState(el, 'vad')).toBe('off');
    }
  });

  it('shows grey (unknown) dots while the microphone state is unknown', async () => {
    const el = await renderFlow({ mic: 'unknown' });
    expect(dotState(el, 'mic')).toBe('unknown');
    expect(dotState(el, 'vad')).toBe('unknown');
  });

  it('shows the Ear live only when the ear service is ready', async () => {
    expect(dotState(await renderFlow({ ear: 'ready' }), 'ear')).toBe('ok');
    expect(dotState(await renderFlow({ ear: 'off' }), 'ear')).toBe('off');
    expect(dotState(await renderFlow({ ear: 'unknown' }), 'ear')).toBe('unknown');
  });

  it('always shows the Thread live', async () => {
    const el = await renderFlow({ mic: 'denied', ear: 'off', mouth: 'off' });
    expect(dotState(el, 'thread')).toBe('ok');
  });

  it('shows Mouth and Speaker live with either mouth, off when the mouth is off', async () => {
    for (const mouth of ['piper', 'chatterbox'] as const) {
      const el = await renderFlow({ mouth });
      expect(dotState(el, 'mouth')).toBe('ok');
      expect(dotState(el, 'speaker')).toBe('ok');
    }
    const el = await renderFlow({ mouth: 'off' });
    expect(dotState(el, 'mouth')).toBe('off');
    expect(dotState(el, 'speaker')).toBe('off');
  });

  it('names Piper and the voice it speaks with in the Mouth box', async () => {
    const el = await renderFlow({ mouth: 'piper', voice: 'en_US-ljspeech-medium' });
    expect(caption(el, 'mouth')).toBe('Piper');
    expect(voiceLabel(el)).toBe('en_US-ljspeech-medium');
  });

  it('names Chatterbox in the Mouth box', async () => {
    const el = await renderFlow({ mouth: 'chatterbox', voice: 'chatterbox' });
    expect(caption(el, 'mouth')).toBe('Chatterbox');
    expect(voiceLabel(el)).toBe('chatterbox');
  });

  it('says the mouth is off, with no voice label, when the mouth is off', async () => {
    const el = await renderFlow({ mouth: 'off', voice: 'en_US-ljspeech-medium' });
    expect(caption(el, 'mouth')).toBe('off — no voice service');
    expect(voiceLabel(el)).toBeUndefined();
    expect(stageBox(el, 'mouth').querySelector('.flow-voice')).toBeNull();
  });

  it('omits the voice label when the voice string is blank', async () => {
    const el = await renderFlow({ mouth: 'piper', voice: '   ' });
    expect(stageBox(el, 'mouth').querySelector('.flow-voice')).toBeNull();
  });

  it('wraps a long voice label instead of dropping it', async () => {
    const el = await renderFlow({ mouth: 'piper', voice: 'en_US-libritts_r-medium' });
    expect(voiceLabel(el)).toBe('en_US-libritts_r-medium');
    // Longer than two lines fit: shortened with an ellipsis, never silently cut.
    const long = await renderFlow({
      mouth: 'piper',
      voice: 'en_US-libritts_r-medium-with-a-very-long-name',
    });
    expect(voiceLabel(long)).toMatch(/…$/);
  });
});
