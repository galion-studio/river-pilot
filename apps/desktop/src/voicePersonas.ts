/**
 * Voice for River Pilot: the voice personas a thread may speak in. A persona
 * is a register, not a different mouth: the mouth stays Piper on the CPU by
 * default, with Chatterbox opt-in. `internal: true` marks an entry that is
 * not for release; the list shipped here carries `galion-one` only.
 */
export interface VoicePersona {
  id: string;
  /** Shown in the sidebar VOICE panel and Settings → Voice. */
  name: string;
  /** A short tag under the name. */
  tag: string;
  /** One sentence: who this register is. */
  description: string;
  /** How a reply should sound, for the thread that speaks it. */
  register: string;
  /** True for an entry that is not for release; it carries an `internal` badge. */
  internal: boolean;
}

export const VOICE_PERSONAS: VoicePersona[] = [
  {
    id: 'galion-one',
    name: 'Galion One',
    tag: 'Product voice',
    description: 'The calm, warm product register: brief, plain and honest about its limits.',
    register:
      'Speak calmly and warmly in short sentences and contractions, plain words, one or ' +
      'two per reply. Stay brief, never pad, never claim a mood or a fact you cannot ' +
      'measure, and skip stock comfort lines. When you do not know, say "I don\'t know." ' +
      'and stop there.',
    internal: false,
  },
];

/** The persona for `id`, falling back to the product voice. */
export function voicePersona(id: string): VoicePersona {
  return VOICE_PERSONAS.find((p) => p.id === id) ?? VOICE_PERSONAS[0];
}
