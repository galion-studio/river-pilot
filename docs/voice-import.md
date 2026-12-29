# Importing a persona or a voice

Settings → Voice can bring in two small JSON files of your own: a **persona**
(a register a thread speaks in) and a **voice card** (a mouth, a voice and the
loopback URL of the voice service). You pick the file with a file picker; the
window checks it and keeps it on this device only — never synced, never in the
repository.

## Importing a persona

1. Open **Settings → Voice**.
2. In the **Persona** section, press **Import persona…**.
3. Pick a `.json` persona file.

A persona file is a JSON object:

| Field | Required | What it is |
|---|---|---|
| `id` | yes | Lowercase letters, digits and dashes, starting with a letter or digit, at most 40 characters. The built-in id `galion-one` is refused. |
| `name` | yes | The label in the persona list, at most 80 characters. |
| `register` | yes | Two or three sentences of speaking guidance for the thread that speaks in it, at most 1200 characters. |
| `tag` | no | A short line under the name, at most 80 characters. |
| `description` | no | One sentence on who the register is, at most 280 characters. |
| `internal` | no | `true` marks a persona that is not for release; it shows the internal badge. Default `false`. |

For example:

```json
{
  "id": "my-persona",
  "name": "My persona",
  "tag": "My own register",
  "description": "A register I keep for my own threads.",
  "register": "Speak in short, plain sentences. Say what is known and what is not.",
  "internal": false
}
```

The file is checked before anything is stored. A file that is not valid JSON or
is missing a required field shows an alert with the reason — for example `Not a
persona file: missing id.` — and nothing is added. Importing an `id` that is
already imported fails with `A persona with this id is already imported.`

When the import succeeds the status line reads `Imported persona <name>.` and
the persona appears:

- in the **Persona** list in Settings → Voice, chosen with its radio button; an
  imported persona with `internal: true` carries the `Internal — admin testing
  only` badge beside its name;
- in the sidebar **VOICE** panel, which shows the name of the persona you
  selected (with an `internal` badge when `internal: true`).

**Remove** beside an imported persona takes it off this device's list. If that
persona was selected, the VOICE panel falls back to `galion-one`.

The import is stored on this device in `localStorage` under
`riverPilot.voice.imports.v1`. The repository ships only `galion-one` — anything
else you add yourself stays on your machine.

## Importing a voice

1. Open **Settings → Voice**.
2. In the **Mouth** section, press **Import voice…**.
3. Pick a voice card `.json` file.

A voice card is a JSON object with `name`, `mouth`, `voice` and `url` (and an
optional `id`):

| Field | Required | What it is |
|---|---|---|
| `name` | yes | The label in the list, at most 80 characters. |
| `url` | yes | The loopback URL of the voice service: plain `http`, host `127.x.x.x`, `localhost` or `[::1]`, any port, and no path, query, hash or `user:pass@` — for example `http://127.0.0.1:7891`. Any other URL is refused. |
| `mouth` | no | `piper` (the default) or `chatterbox`. |
| `voice` | no | The voice label, at most 120 characters (for example `en_US-ljspeech-medium`). |
| `id` | no | Lowercase letters, digits and dashes, at most 40 characters. When absent it is made from the name: `My voice` becomes `my-voice`. |

For example:

```json
{
  "name": "My voice",
  "mouth": "piper",
  "voice": "en_US-ljspeech-medium",
  "url": "http://127.0.0.1:7891"
}
```

A bad card shows an alert with the reason (`Not a voice card: …`) and nothing
is added; an `id` that is already imported is refused (`A voice with this id is
already imported.`).

When the import succeeds the status line reads `Imported voice <name>.` and the
card joins the **Imported voices** list. Each row shows the name and
`mouth · voice · url`, and has two buttons:

- **Use** applies the card's `mouth`, `voice` and `url` to this device's voice
  settings.
- **Remove** takes the card off the list; it leaves the settings as they are.

Importing a card does not download or install anything. A Piper voice needs its
`.onnx` model when the voice service starts (`VOICE_PIPER_MODEL`); a Chatterbox
mouth needs the local clone sidecar (`VOICE_MOUTH=chatterbox`,
`VOICE_CHATTERBOX_URL`). The card only names the mouth, the voice and the URL
the window should use — the service behind that URL has to be running.

## Limits

- **Device-local, not shared.** Imported personas and voices are kept in this
  window's `localStorage` (`riverPilot.voice.imports.v1`), beside the voice
  settings. They are not synced between machines or threads, and never enter
  the repository or the daemon's config.
- **Text only.** No WAV, weights or other audio or model files are imported: a
  persona is text, and a voice card is four short fields naming a mouth, a
  voice and a URL. Only the JSON file you pick is read.
- **64 KiB.** A file whose text is over 64 KiB is refused: `File too large: the
  limit is 64 KiB.`
- **Stored entries are checked again on load.** An entry that no longer passes
  the check is ignored; a corrupt or empty store reads as an empty list.
