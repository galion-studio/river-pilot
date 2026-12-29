import type { JSX } from 'react';

/**
 * Voice for River Pilot: the flow diagram shown in Settings -> Voice. Six
 * boxes in a row, from the microphone to the speaker, each with a status dot
 * that says whether that stage is live, and one line under the drawing that
 * says what a voice session does. Drawn as inline SVG only; the app's palette
 * variables carry both the dark and the light theme, so no stylesheet edit.
 */

/** The six stages of the chain, left to right. */
export type FlowStage = 'mic' | 'vad' | 'ear' | 'thread' | 'mouth' | 'speaker';

/** What a stage's status dot can say: live, off, or not known yet. */
export type FlowDotState = 'ok' | 'off' | 'unknown';

export interface VoiceFlowDiagramProps {
  /** Microphone: 'ready', 'none' (no device), 'denied' or 'unknown'. */
  mic: 'ready' | 'none' | 'denied' | 'unknown';
  /** The Vosk ear service on 127.0.0.1:7895: 'ready', 'off' or 'unknown'. */
  ear: 'ready' | 'off' | 'unknown';
  /** The mouth that turns text into a WAV: 'piper', 'chatterbox' or 'off'. */
  mouth: 'piper' | 'chatterbox' | 'off';
  /** The voice label, such as en_US-ljspeech-medium. */
  voice: string;
}

/** The legend line under the drawing: the whole chain in one sentence. */
const LEGEND =
  'In a voice session the mic hears you, the ear turns speech into text, the thread answers, the mouth speaks the reply.';

// The drawing is a 560 x 90 box: six 80-wide boxes with 14-wide gaps for the
// arrows, centred vertically (13 + 64 + 13 = 90).
const VIEW_W = 560;
const VIEW_H = 90;
const BOX_W = 80;
const BOX_H = 64;
const BOX_Y = 13;
const BOX_GAP = 14;
const BOX_X = 5;
/** Baseline of the caption's first line, relative to the box top. */
const CAPTION_Y = 34;
const CAPTION_LINE = 10;
/** Gap from the caption's last line down to the voice label's first line. */
const VOICE_GAP = 11;
const VOICE_LINE = 9;
/** Longest voice label chunk that fits the mouth box at 7.5px. */
const VOICE_CHARS = 16;

const STAGE_ORDER: FlowStage[] = ['mic', 'vad', 'ear', 'thread', 'mouth', 'speaker'];

const STAGE_TITLES: Record<FlowStage, string> = {
  mic: 'Mic',
  vad: 'VAD',
  ear: 'Ear',
  thread: 'Thread',
  mouth: 'Mouth',
  speaker: 'Speaker',
};

/**
 * The component's own tiny style block (voice.css is not touched). Every
 * colour is a theme variable with a light/dark neutral fallback, so the
 * diagram reads the same on a dark or a light window.
 */
const STYLE = `
.voice-flow .flow-box { fill: var(--surface, rgba(127, 127, 127, 0.08)); stroke: var(--border, currentColor); stroke-width: 1; }
.voice-flow .flow-title { fill: var(--text, currentColor); font-size: 10.5px; font-weight: 600; }
.voice-flow .flow-caption { fill: var(--muted, currentColor); font-size: 8px; }
.voice-flow .flow-voice { fill: var(--subtle, currentColor); font-size: 7.5px; }
.voice-flow .flow-arrow { fill: none; stroke: var(--control, currentColor); stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
.voice-flow .flow-dot.ok { fill: var(--success, #3a7d44); }
.voice-flow .flow-dot.off { fill: var(--error, #a04635); }
.voice-flow .flow-dot.unknown { fill: var(--control, #878785); }
.voice-flow .flow-legend { margin: 6px 0 0; color: var(--muted, currentColor); font-size: 12px; line-height: 1.4; }
`;

function micDot(mic: VoiceFlowDiagramProps['mic']): FlowDotState {
  if (mic === 'ready') return 'ok';
  if (mic === 'unknown') return 'unknown';
  return 'off';
}

function earDot(ear: VoiceFlowDiagramProps['ear']): FlowDotState {
  if (ear === 'ready') return 'ok';
  if (ear === 'off') return 'off';
  return 'unknown';
}

/**
 * Splits a label into lines no longer than `max` characters. A break after a
 * separator (-, _, / or space) is preferred; the pieces concatenate back to
 * the exact label, so the text content is the label itself.
 */
function wrapLabel(text: string, max: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = max;
    for (let i = max - 1; i >= Math.floor(max / 2); i--) {
      const ch = rest[i];
      if (ch === '-' || ch === '_' || ch === '/' || ch === ' ') {
        cut = i + 1;
        break;
      }
    }
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) lines.push(rest);
  return lines;
}

/** One stage's lines of caption text; the pieces concatenate to the caption. */
function captionLines(mouth: VoiceFlowDiagramProps['mouth']): string[] {
  if (mouth === 'piper') return ['Piper'];
  if (mouth === 'chatterbox') return ['Chatterbox'];
  return ['off — ', 'no voice service'];
}

/** The voice label, wrapped to fit the mouth box (two lines under the caption). */
function voiceLines(voice: string): string[] {
  const trimmed = voice.trim();
  if (!trimmed) return [];
  let text = trimmed.length > 31 ? `${trimmed.slice(0, 30)}…` : trimmed;
  let lines = wrapLabel(text, VOICE_CHARS);
  while (lines.length > 2 && text.length > 1) {
    const body = text.endsWith('…') ? text.slice(0, -1) : text;
    text = `${body.slice(0, -1)}…`;
    lines = wrapLabel(text, VOICE_CHARS);
  }
  return lines;
}

interface Stage {
  stage: FlowStage;
  dot: FlowDotState;
  /** The caption, split at word boundaries; pieces concatenate to the caption. */
  lines: string[];
  /** The voice label under the mouth caption, when the mouth is live. */
  voice: string[];
}

/**
 * The speaking/hearing chain as six boxes with arrows: Mic -> VAD -> Ear ->
 * Thread -> Mouth -> Speaker, each showing whether that stage is live; a live
 * mouth also names the voice it speaks with.
 */
export function VoiceFlowDiagram({ mic, ear, mouth, voice }: VoiceFlowDiagramProps): JSX.Element {
  const micState = micDot(mic);
  const mouthLive = mouth !== 'off';
  const mouthState: FlowDotState = mouthLive ? 'ok' : 'off';
  const stages: Stage[] = [
    {
      stage: 'mic',
      dot: micState,
      lines: ['microphone'],
      voice: [],
    },
    {
      stage: 'vad',
      dot: micState,
      lines: ['level / ', 'end of speech'],
      voice: [],
    },
    {
      stage: 'ear',
      dot: earDot(ear),
      lines: ['Vosk → text'],
      voice: [],
    },
    {
      stage: 'thread',
      dot: 'ok',
      lines: ['River Pilot ', 'replies'],
      voice: [],
    },
    {
      stage: 'mouth',
      dot: mouthState,
      lines: captionLines(mouth),
      voice: mouthLive ? voiceLines(voice) : [],
    },
    {
      stage: 'speaker',
      dot: mouthState,
      lines: ['plays the WAV'],
      voice: [],
    },
  ];

  return (
    <div className="voice-flow" style={{ display: 'block', width: '100%' }}>
      <style>{STYLE}</style>
      <svg
        role="img"
        aria-label="Voice flow"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ display: 'block', width: '100%', height: 'auto' }}
      >
        {stages.map((stage, index) => {
          const x = BOX_X + index * (BOX_W + BOX_GAP);
          const voiceY = BOX_Y + CAPTION_Y + (stage.lines.length - 1) * CAPTION_LINE + VOICE_GAP;
          return (
            <g key={stage.stage} data-stage={stage.stage}>
              <rect className="flow-box" x={x} y={BOX_Y} width={BOX_W} height={BOX_H} rx={9} />
              <circle className={`flow-dot ${stage.dot}`} cx={x + 12} cy={BOX_Y + 15} r={3.5} />
              <text className="flow-title" x={x + 21} y={BOX_Y + 19}>
                {STAGE_TITLES[stage.stage]}
              </text>
              <text className="flow-caption" x={x + 6} y={BOX_Y + CAPTION_Y}>
                {stage.lines.map((line, lineIndex) => (
                  <tspan key={lineIndex} x={x + 6} dy={lineIndex === 0 ? 0 : CAPTION_LINE}>
                    {line}
                  </tspan>
                ))}
              </text>
              {stage.voice.length > 0 && (
                <text className="flow-voice" x={x + 6} y={voiceY}>
                  {stage.voice.map((line, lineIndex) => (
                    <tspan key={lineIndex} x={x + 6} dy={lineIndex === 0 ? 0 : VOICE_LINE}>
                      {line}
                    </tspan>
                  ))}
                </text>
              )}
            </g>
          );
        })}
        {STAGE_ORDER.slice(0, -1).map((stage, index) => {
          const x = BOX_X + index * (BOX_W + BOX_GAP) + BOX_W;
          const y = BOX_Y + BOX_H / 2;
          return (
            <path
              key={`arrow-${stage}`}
              className="flow-arrow"
              d={`M ${x + 2} ${y} H ${x + 8} M ${x + 7.5} ${y - 3.5} L ${x + 12} ${y} L ${x + 7.5} ${y + 3.5}`}
            />
          );
        })}
      </svg>
      <p className="flow-legend">{LEGEND}</p>
    </div>
  );
}
