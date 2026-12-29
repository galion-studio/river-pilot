# Voice personas — Voice for River Pilot

A **voice persona** is the register a River Pilot thread speaks in: its tone,
pace and habits of speech. It is not a different mouth. The mouth stays
**Piper** on the CPU by default; **Chatterbox** is opt-in and never the
default. Picking a persona changes how the thread talks, not the speech stack
behind it.

The list lives in
[`apps/desktop/src/voicePersonas.ts`](../apps/desktop/src/voicePersonas.ts),
which exports `VoicePersona`, `VOICE_PERSONAS` and `voicePersona(id)`. Each
entry carries:

- `id` — stable key saved in the voice settings.
- `name` and `tag` — the label shown in the UI, with the tag under the name.
- `description` — one sentence on who the register is.
- `register` — 2–3 sentences of speaking guidance for the thread that speaks
  in it.
- `internal` — `true` marks an entry that is not for release; it shows an `internal`
  badge in the UI.

## Personas

| id | Name | Tag | `internal` | What it is |
|---|---|---|---|---|
| `galion-one` | Galion One | Product voice | `false` | The calm, warm product register: brief, plain, and says "I don't know." when it does not know. This is the product voice. |

`galion-one` is the default (`VOICE_DEFAULTS.persona` in
[`voiceState.ts`](../apps/desktop/src/voiceState.ts)), and `voicePersona(id)`
falls back to it for an unknown id.

## Where the UI shows them

- **Sidebar VOICE panel** — the thread's current persona by name, with an
  `internal` badge when `internal: true`.
- **Settings → Voice** — the voice settings page, where the persona is chosen
  from `VOICE_PERSONAS`; each entry's name, tag and description are shown.

The exported list is the single source for both surfaces, so a persona added
to `VOICE_PERSONAS` appears in both.

## Adding a persona

`galion-one` is the only persona in the list this repository ships. Adding a
second entry to `VOICE_PERSONAS` is enough for it to appear in both surfaces;
an entry marked `internal: true` shows an `internal` badge.

The mouth itself is described in
[`voice-for-river-pilot.md`](voice-for-river-pilot.md).
