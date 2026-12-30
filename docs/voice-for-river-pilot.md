# Voice for River Pilot

A voice add-on for River Pilot: a small loopback text-to-speech **service**
(`crates/river-pilot-voice`), a `voice` **skill** (`skills/voice`), and the
desktop pieces that drive them — a sidebar VOICE panel and a Settings → Voice
page. A River Pilot thread gains a mouth — one line of text becomes a 24 kHz
mono WAV — without touching the daemon, the model providers or the live
Galion stack on `127.0.0.1:7881`.

First make it work, then make it beautiful. This is the working part.

## What is here

| Path | What it is |
|---|---|
| `crates/river-pilot-voice/` | Rust crate: service (`voice-serve`), client (`voice-cli`), bench (`voice-bench`) — std only, no new dependencies |
| `skills/voice/SKILL.md` | the skill a River Pilot thread loads to speak a line |
| `apps/desktop/src/VoicePanel.tsx`, `voice.css` | the sidebar VOICE panel, anchored always above the Backlog section |
| `apps/desktop/src/VoiceSettings.tsx` | the Settings → Voice page (page id `voice`, group "Voice") |
| `apps/desktop/src/voiceApi.ts`, `voiceState.ts`, `voicePersonas.ts` | the loopback service client, the device-local settings, the persona list |
| `docs/voice-personas.md` | the persona list and how a persona reaches the UI |

### Status (checked 2026-12-29)

Everything described here is on branch `voice` in the fork, a stack of commits over
upstream `main` — `85c83ea` the crate, skill and bench; `258beaa` the sidebar VOICE
panel, the Settings Voice page, personas, the mic flag, `voice-cli mic` and the
opt-in Chatterbox mouth; `0b93385` generic Piper discovery and final docs;
`caa16b9` the 413 drain fix; `9416b61` CORS for the app window, preflight and
busy `/health` fields; `1f1ede1` README, status hashes and the voice-store tests;
`dc35d70` the run-locally guide; `f86b8d0` speak-replies-aloud and the live mouth
in the panel; `b1122e4` docs polish after wave 4; `c11b8f4`
wave 5 — parser fixes, the 600 s read budget, barge-in, the clone wait, live
mouth tests and docs; `846e9ae` the wave-5 review fixes — abort an in-flight
`/say` on stop, release the blob on a refused play, bare-origin loopback URLs;
`4f3b05e` docs to the final wave-5 state; `0537e09` a docs hygiene pass; and the
tip of the branch, which drops the private persona entries and the private
reference docs from this public tree.

- **In the tree:** the loopback service with `GET /health` (including
  `mic`), `POST /say`, `POST /mic` and `VOICE_MOUTH=chatterbox`
  (`crates/river-pilot-voice`); `voice-cli` with `health`, `say` and
  `mic mute|open|status`; the sidebar VOICE panel (`VoicePanel.tsx`,
  `voice.css`, mounted in `App.tsx` and imported in `mount.tsx`); the
  Settings → Voice page (`VoiceSettings.tsx`, registered in `settingsIndex.ts`
  and rendered by `Settings.tsx`); the shared client/state/personas
  (`voiceApi.ts`, `voiceState.ts`, `voicePersonas.ts`); the speak-replies-aloud
  hook (`voiceSpeak.ts`, wired in `App.tsx`); the loopback origins
  in the app CSP's `connect-src` (`tauri.conf.json`, both `devCsp` and
  `csp`); `docs/voice-personas.md`; and `src/chatterbox.rs`
  (`VOICE_MOUTH=chatterbox`).
- **Wave-5 changes (`c11b8f4`, review fixes `846e9ae`):** `src/json.rs` D2 (a key
  is read only at a member position, and a string value must end at `}` or
  `,`) and D3 (`\u` surrogate pairs combine into one code point; a lone
  surrogate becomes `U+FFFD`); `src/clause.rs` D4 (a full stop after a digit is
  a clause boundary — `It is 42. Next.` is two clauses, `3.14` and versions
  stay one); `src/chatterbox.rs` and `src/bin/voice-cli.rs` read timeout
  120 s → 600 s (a 300–600-char clone line measured 183–292 s of synthesis);
  `apps/desktop/src/voiceSpeak.ts` and `App.tsx`: the spoken reply stops when
  the mic is muted, `autoSpeak` is turned off (or the URL stops being
  loopback), the user sends a message in the active thread or the selected
  thread changes, and a reply on the `chatterbox` mouth is awaited for 600 s
  (30 s otherwise); `skills/voice/SKILL.md` wording (call by path, 600
  characters inclusive, exit codes); `REUSE.toml` for the two new test files;
  `apps/desktop/src/VoiceSettings.tsx` D1 (typing holds only the URL draft —
  `changeUrl` no longer writes the store on every input; blur or Enter settles
  it, `settleUrl`); new `apps/desktop/tests/voice-panel.test.tsx` (6 tests) and
  `voice-settings.test.tsx` (8 → 9: the D1 draft regression),
  `voice-speak.test.ts` 29 → 33, crate tests 37 → 42.
- **Crate gates (wave 5):** `cargo fmt --all -- --check`, `clippy -D warnings`,
  `cargo test -p river-pilot-voice` (42 passed: lib 38, voice-serve 4),
  `cargo sort --workspace --check` and `cargo check` all pass
  (`W5-FINAL-RUST-GATES.md`). Against a real `voice-serve` on a scratch port:
  the D2 / D3 / D4 cases and 23/23 battery cases pass, 601 chars → `400
  text_too_long`, 413 three times out of three, `POST /mic` 200 and `GET /mic`
  405, and the 409 `busy` answer in 2/2 deterministic rounds plus 4 launch
  races (`W5-SERVICE-REGRESSION.md`).
- **Desktop gates (wave 5):** `tsc --noEmit`, ESLint and Prettier pass; the
  explicit voice tests passed 82/82 in 6 files (`voice-store` 26,
  `voice-speak` 32, `voice-panel` 6, `voice-settings` 8, `settings-index` 3,
  `usage` 7) (`W5-FINAL-FRONTEND-GATES.md`); the sidebar / App-mounting set
  passed 527/527 in 20 files (`W5-SIDEBAR-TESTS.md`). The full vitest run exits
  1 with 13 failing files / 37 failing tests, the wave-4 Windows-host set —
  none of them a voice file. The gate and hygiene reports ran on an earlier
  tree: after them the working tree gained the 600 s read timeout
  (`chatterbox.rs`, `voice-cli.rs`), `sayWaitMs` / `CLONE_WAIT_MS` in
  `voiceSpeak.ts` and its `voice-speak.test.ts` tests (now 33), the D1 fix in
  `VoiceSettings.tsx` and its test (`voice-settings.test.tsx` now 9), the
  `SKILL.md` wording and `REUSE.toml`. None of those later edits was re-run
  in a report (`W5-SUMMARY.md`, "Tree drift"), so the green numbers prove the
  intermediate tree, not the tree that would be committed. After those edits
  the lead re-ran `tsc` (exit 0), ESLint (exit 0), Prettier (clean), the four
  voice suites (79/79: `voice-store` 30, `voice-speak` 34, `voice-panel` 6,
  `voice-settings` 9), `cargo test -p river-pilot-voice` (42/42),
  `cargo fmt --check` and `cargo clippy -D warnings` (both exit 0), and the
  live long-line run below; committed at `c11b8f4` and `846e9ae`, tree clean.
- **Run live in wave 5** (bench notes in `voice\bench\W5-*.md`, local, not in
  git): the sidebar panel and the Settings → Voice page in the UI lab — every
  control writes the device-local store, the persona radio moves the panel,
  the mic button flips `/health` `mic` over CORS (`W5-SETTINGS-LAB.md`); the
  real, isolated fork window on the Chatterbox mouth — **Voice ready**,
  `chatterbox · chatterbox`, the panel's mic button flips `/health` `mic`
  `muted → open → muted`, and `voice-cli say "Hi. I'm here."` answers in
  10.61 s with a 1.60 s WAV (`W5-WINDOW-CHATTERBOX.md`); autoSpeak in the
  fork's real app code in the UI lab against a real Piper `voice-serve` —
  `/health` `requests` 0 → 2 with `autoSpeak:true`, 0 → 0 with
  `autoSpeak:false`, 2 → 2 with `muted:true` and 2 → 2 on the static history
  (`W5-AUTOSPEAK-LIVE.md`; a browser page on the lab's fake host, not a Tauri
  window); every command in `SKILL.md` works (15/15, `W5-SKILL-DRYRUN.md`);
  the Piper quiet bench 10 lines × 10 runs on a machine that was not idle —
  median first audio 80 ms, p95 144 ms, median RTF 0.0838, cold 1,087 ms
  (`W5-BENCH-QUIET.md`); REUSE lint and secret scans pass
  (`W5-REUSE-HYGIENE.md`).
- **Measured outside this repository:** the Chatterbox POC, the end-to-end
  run through `voice-serve` and the wave-5 bench notes are local, not in git;
  the numbers are quoted under "The opt-in Chatterbox mouth" and above.
- **Still open:** see "What is not verified" below. The bench notes are kept
  outside this repository; the work recorded here is committed on the `voice` branch.

## Run it

```sh
# build and start the service (127.0.0.1:7891, loopback only)
cargo run --release -p river-pilot-voice --bin voice-serve

# in another shell: check it, then say a line
cargo run --release -p river-pilot-voice --bin voice-cli -- health
cargo run --release -p river-pilot-voice --bin voice-cli -- say "Hi. I'm here." --out voice-out/hi.wav
```

Without settings, the service looks for `piper` / `piper.exe` beside its own executable and then on `PATH`, and for `en_US-ljspeech-medium.onnx` (with its `.json`) beside the executable, in a `voices/`, `models/` or `var/voices/` folder there, or in the current folder. Anything else goes in the environment:

| Env var | Default |
|---|---|
| `VOICE_ADDR` | `127.0.0.1:7891` (a non-loopback address is refused) |
| `VOICE_PIPER_EXE` | `piper` / `piper.exe` beside the service, else on `PATH` |
| `VOICE_PIPER_MODEL` | `en_US-ljspeech-medium.onnx` beside the service (`voices/`, `models/`, `var/voices/`) or in the current folder |
| `VOICE_PIPER_CONFIG` | `<model>.json` |
| `VOICE_NOISE_SCALE` / `VOICE_NOISE_W` / `VOICE_LENGTH_SCALE` | `0.667` / `0.8` / `1.0` |
| `VOICE_MOUTH` | `piper` (the default). `chatterbox` selects the opt-in local clone sidecar |
| `VOICE_CHATTERBOX_URL` | `http://127.0.0.1:7886/say` (loopback only; used with `VOICE_MOUTH=chatterbox`) |

### Service contract

| Route | Body | Answer |
|---|---|---|
| `GET /health` | — | JSON: `ok`, `service`, `version`, `state`, `mouth`, `mic` (`muted`\|`open`, default `muted`), `voice`, `sample_rate`, `requests`, `uptime_s` |
| `POST /say` | `{"text":"..."}` | `audio/wav`, 24 kHz mono s16le. Headers: `X-Sample-Rate`, `X-Voice`, `X-Clauses`, `X-Synth-Ms`, `X-First-Audio-Ms` |
| `POST /mic` | `{"muted": true\|false}` | `200` JSON `{"ok":true,"mic":"muted"\|"open"}`; `400 bad_json` on a bad body, `405` on other methods |

Errors: `400 empty_text` / `bad_json` / `text_too_long` (over 600 chars),
`409 busy` while another line is being synthesized, `413 too_large` (body over
16 KiB), `503 engine_error` when the mouth fails (Piper, or Chatterbox: busy
409, unreachable, non-WAV or another sample rate). One speech call at a time;
`POST /mic` waits for a running `/say` rather than failing.

One warm Piper child serves every call: the model loads once at startup. Text
is split into clauses (the 8-word / punctuation rule Galion's voice stack uses)
and synthesized clause by clause, joined with a 40 ms gap, resampled
22050 → 24000 Hz (linear). With `VOICE_MOUTH=chatterbox` there is no Piper
child: each `/say` becomes one whole-utterance request to the local sidecar
(see "The opt-in Chatterbox mouth").

### The bench

```sh
cargo run --release -p river-pilot-voice --bin voice-bench -- --runs 3 --out bench/results.json
```

It spawns the same warm Piper child, speaks a fixed 10-line corpus three times
and records per clause: submit → first PCM byte, submit → done, samples, and
Piper's own real-time factor.

## Measured (2026-12-28, CPU-only laptop)

Real runs of `voice-bench`, 10 lines × 3 runs, CPU-only as always.

| Metric | Measured | Gate (`DEVELOPMENT-PLAN.md`) |
|---|---:|---|
| Cold spawn → first PCM (model load, once) | **5,018 ms** | — |
| First audio, warm, median over 10 lines | **60 ms** (36–108 ms) | < 200 ms — **pass** |
| Real-time factor, median | **0.077** | < 0.3 target, < 1 required — **pass** |
| Synth per line, median | 60–168 ms | — |

| Line | first audio (ms, median) | synth (ms, median) | RTF (median) |
|---|---:|---:|---:|
| Hi. I'm here. | 47 | 123 | 0.098 |
| I'm listening. | 61 | 76 | 0.086 |
| Done. The file is saved. | 46 | 155 | 0.079 |
| I don't know. | 56 | 60 | 0.075 |
| Let me check that for you. | 104 | 108 | 0.059 |
| That sounds good to me. | 88 | 92 | 0.058 |
| Take your time, I'll wait. | 72 | 168 | 0.097 |
| I'm sorry, I didn't catch that. | 59 | 153 | 0.066 |
| It's ten past four. | 103 | 107 | 0.066 |
| Talk soon. | 56 | 75 | 0.079 |

These numbers are for the Piper mouth only. The Chatterbox sidecar has its
own POC numbers below (not through this crate). A wave-5 10 × 10 run on a
machine that was not idle (3–5 of 16 logical cores busy) measured median first
audio 80 ms (p95 144 ms, max 311 ms), median RTF 0.0838 and cold spawn
1,087 ms (`W5-BENCH-QUIET.md`) — slower than this 10 × 3 baseline on a busy
machine, still well inside the gates. Not measured yet: the gap p50 (needs a
mic loop) and a live microphone path.

## The desktop app

### Sidebar VOICE panel

`apps/desktop/src/VoicePanel.tsx` (styled by `voice.css`, which `mount.tsx`
imports) is mounted in `App.tsx` directly above the Backlog section toggle and
is always shown: unlike Backlog and Retired it does not fold.

- Heading `VOICE` with a status dot and label: **Voice ready** when
  `GET /health` answers on the configured URL (default
  `http://127.0.0.1:7891`), **Voice offline** when it does not. Health is
  polled every 3 s, and the poll stops on unmount.
- The current persona's name, with an `internal` badge when the persona is
  internal-only.
- The mouth and voice label, e.g. `piper · en_US-ljspeech-medium`.
- **Mute mic / Unmute mic**: flips `muted` in the device-local settings and
  sends `POST /mic` best effort. When the service is off, the switch still
  holds locally.
- **Voice settings**: opens Settings on the `voice` page.

The panel and Settings → Voice share one store, `voiceStore` in
`apps/desktop/src/voiceState.ts`, kept device-local (`localStorage`, key
`riverPilot.voice.v1`) like the other display preferences. Its fields:
`muted` (default `true`), `persona` (`galion-one`), `mouth` (`piper`),
`voice` (`en_US-ljspeech-medium`), `autoSpeak` (`false`), `url`
(`http://127.0.0.1:7891`).

The window calls the service directly (`apps/desktop/src/voiceApi.ts`:
`voiceHealth`, `voiceSay`, `voiceSetMic`; 1.5 s health timeout, 30 s speech
timeout, which the caller can override — the speak-replies-aloud hook waits
600 s on the `chatterbox` mouth, `sayWaitMs` / `CLONE_WAIT_MS` in
`voiceSpeak.ts`), so the app's CSP allows loopback origins in `connect-src` —
`http://127.0.0.1:*`, `http://localhost:*` and `http://[::1]:*` (any loopback
port) — in `apps/desktop/src-tauri/tauri.conf.json`, both `devCsp` and `csp`.

### Settings → Voice

`apps/desktop/src/VoiceSettings.tsx`, page id `voice`, group "Voice" (a
`SettingsGroup` titled "Voice"):

- **Service status** — the same `/health` poll as the panel, every 3 s while
  the page shows: `Voice service ready · version <v> · mouth <mouth>`,
  `Voice service offline`, or `Checking the voice service…` before the first
  answer.
- **Test the voice** (wave 6) — the **Voice flow** diagram, the **Speaker
  test** and the **Microphone test** cards, and a hint naming the ear URL;
  described in [Testing the voice](voice-testing.md) and below.
- **Service URL** — a text field that only takes a loopback address
  (`localhost`, `127.x.x.x` or `::1`); a bad value is flagged and the saved
  URL falls back to the last good one. Saved on this device.
- **Persona** — a radio group over `VOICE_PERSONAS`, each option with the
  name, tag and description; an internal persona carries the badge
  `Internal - admin testing only`.
- **Mouth** — a radio group: Piper ("CPU voice, the default") or Chatterbox
  ("GPU sidecar, opt-in"), with the **Voice** label text field under it.
- **Microphone** — the Mute mic / Unmute mic button and a line saying whether
  the voice interface listens; the same switch as the sidebar panel.
- **Speak replies aloud** — the `autoSpeak` checkbox, off by default, with a
  closed **What is spoken** explainer under it (the same text as the block
  below).

Everything on the page is written to the device-local `voiceStore`; nothing
here is written to River Pilot's config or to the daemon.

The page is registered: `settingsIndex.ts` lists `{ page: 'voice', label:
'Voice', groups: ['Voice'], also: 'voice tts speech persona mouth mic mute' }`,
`Settings.tsx` carries `['voice', 'Voice']` in its page list and renders
`<VoiceSettings />` on that page, so the panel's **Voice settings** button
opens it.

The mouth the service really speaks with is chosen when `voice-serve` starts
(`VOICE_MOUTH`); the mouth picker records the label the UI shows, and
`/health` reports the mouth that is actually speaking.

### Speak replies aloud

`apps/desktop/src/voiceSpeak.ts`, wired in `App.tsx`. When `autoSpeak` is on,
the mic is not muted and the service URL is loopback, a finished assistant
reply in the selected thread is spoken through the service: `followReplies`
speaks once per new reply and treats a thread's existing replies as already
handled, so old history and the user's own messages are never spoken. The text
is flattened and cut to `SPEAK_LIMIT` (600) characters at a sentence end.
`voiceSay` runs with its default 30 s timeout, or 600 s when `mouth` is
`chatterbox` (`sayWaitMs`, `CLONE_WAIT_MS`); the WAV plays from a blob URL and
a reply already playing stops before the next starts.

**What is spoken.** With **Speak replies aloud** ON (Settings → Voice), every
assistant reply that **finishes** in the thread you are viewing is sent to
`/say` and played once: the text is cut to 600 characters at a sentence end,
whitespace flattened, `[tags]` stripped. Never history on screen, never your
own messages, never background prose. Stopped when you send, switch thread,
mute the mic, turn the checkbox off, or press Stop — the per-reply **Stop
speaking** button, or **Stop voice-to-voice session** while a session runs.
Waits 30 s for Piper, 600 s on the Chatterbox mouth. The
microphone mute flag alone records nothing: the voice service has no ear.
Microphone capture exists only in the test bench, the composer's dictate
button and the voice-to-voice session (which needs the Vosk ear sidecar).

The reply being played stops when the mic is muted, when `autoSpeak` is
turned off (or the URL stops being loopback), when the user sends a message in
the active thread, and when the selected thread changes (wave 5, uncommitted
on top of `b1122e4`). In the UI lab against a real Piper service the service's
`/health` `requests` counter went 0 → 2 with `autoSpeak` on, 0 → 0 with it
off, 2 → 2 with the mic muted and 2 → 2 on the thread's old history
(`W5-AUTOSPEAK-LIVE.md`; a browser page on the lab's fake host, not a Tauri
window).

### The voice test bench and talking to it

Wave 6 adds a test bench in Settings and three ways to talk to the voice from a
thread. The full user page is [Testing the voice](voice-testing.md); in short:

- **Settings → Voice → Test the voice** has three pieces:
  - the **Speaker test** — type a phrase or pick a preset, press **Play**:
    `POST /say` → a 24 kHz WAV → played in the window; the status line shows
    the WAV's duration, the mouth and voice, and the round-trip time in ms;
  - the **Microphone test** — press **Test the microphone** and speak (up to
    6 s): a live level bar, a verdict of **Speech detected** (peak above 5 %)
    or **Only silence or background noise**, and, when the ear is running,
    **Vosk heard: "…"**. With no ear the test still measures the level and
    reports silence or speech; only transcription needs the ear;
  - the **Voice flow** diagram — six boxes `Mic → VAD → Ear → Thread → Mouth →
    Speaker`, each with a status dot: green (`ok`) for a live stage, red
    (`off`) for one that is off, grey (`unknown`) before it is known. Ear
    follows the ear's `/health` (polled every 5 s), Thread is always green,
    Mouth and Speaker follow the voice service (the mouth box names `Piper` or
    `Chatterbox` with the voice label). Mic and VAD follow a microphone state
    the component accepts, but the Settings page passes it as unknown in this
    wave, so those two dots stay grey.
- **The speaker button after a reply** — a small button beside **Copy** on
  every finished assistant reply (aria-label **Speak this reply**); it speaks
  that reply once regardless of the **Speak replies aloud** checkbox; click
  again (**Stop speaking**) to stop.
- **The microphone button in the prompt field** (aria-label **Dictate with
  the microphone**) records 15 s or until clicked again, sends the clip to the
  ear, and **appends the transcript to the draft without sending it**.
- **Start voice-to-voice session** (beside the prompt field) runs the whole
  loop hands-free: listening (speech = level above 5 %) → 700 ms below 2 %
  ends the turn → ear → text sent to the active thread → the thread answers
  → the reply is spoken → listening again. A level above 8 % while the reply
  speaks stops it (barge-in) and listens again. Press the button again to
  stop. It needs the ear running and a thread open; at start it un-mutes the
  mic flag, and it speaks each reply itself with `speakNow` (so it works with
  the checkbox either way; `autoSpeak` is left as you set it).

The ear is a loopback Vosk sidecar in the nest, outside this repository:
`voice\hear\hear_server.py`, started by `voice\start-hear.ps1`, listening on
`127.0.0.1:7895` (`HEAR_ADDR` moves it; loopback only). `GET /health` reports
`{"ok":true,"service":"river-pilot-hear","state":"ready","model":"…"}` and
`POST /hear` with a WAV body answers `{"ok":true,"text":"…"}`. The app
reads its URL from the device-local settings (`hearUrl`, default
`http://127.0.0.1:7895`; a non-loopback value falls back to the default).

**What is spoken.** With **Speak replies aloud** ON (Settings → Voice), every
assistant reply that **finishes** in the thread you are viewing is sent to
`/say` and played once: the text is cut to 600 characters at a sentence end,
whitespace flattened, `[tags]` stripped. Never history on screen, never your
own messages, never background prose. Stopped when you send, switch thread,
mute the mic, turn the checkbox off, or press Stop — the per-reply **Stop
speaking** button, or **Stop voice-to-voice session** while a session runs.
Waits 30 s for Piper, 600 s on the Chatterbox mouth. The
microphone mute flag alone records nothing: the voice service has no ear.
Microphone capture exists only in the test bench, the composer's dictate
button and the voice-to-voice session (which needs the Vosk ear sidecar).

### Personas

The list lives in `apps/desktop/src/voicePersonas.ts` (`VOICE_PERSONAS`,
`voicePersona(id)`; an unknown id falls back to `galion-one`). The details and
the rules are in [`voice-personas.md`](voice-personas.md).

| id | Name | Tag | `internal` |
|---|---|---|---|
| `galion-one` | Galion One | Product voice | no |

A persona is a register — tone, pace, habits of speech — not a different
mouth; the mouth stays the same. The repository ships only `galion-one`, the
product voice callers get. Adding an entry to `VOICE_PERSONAS` is enough for
it to appear in the panel and in Settings → Voice; an entry marked
`internal: true` shows an `internal` badge.

### The mic: `POST /mic`

In this crate: the route in `src/bin/voice-serve.rs`, the flag in
`src/engine.rs`, the CLI in `src/bin/voice-cli.rs`.

- `POST /mic` with `{"muted": true}` or `{"muted": false}` sets the mic mute
  flag and answers `200` `{"ok":true,"mic":"muted"}` or
  `{"ok":true,"mic":"open"}`. Bad JSON is `400 bad_json`, other methods `405`.
  A `/mic` call waits for a running `/say` rather than failing, so a valid
  mute always lands.
- `GET /health` carries the flag as `"mic":"muted"` or `"mic":"open"` (the
  flag starts **muted** — the safe default).
- `voice-cli mic mute|open|status`: `mute` and `open` post `/mic` and print
  its JSON answer; `status` prints `muted` or `open` from `/health`. Exit code
  69 when the service is not reachable.
- Unit tests cover the flag's default, setting it, the labels and `/health`
  (`src/engine.rs`) and the `muted` JSON reader (`src/json.rs`). Wave 5 also
  ran it end to end against a real `voice-serve`: `POST /mic` open and mute
  answered `200`, `GET /mic` `405 method_not_allowed`
  (`W5-SERVICE-REGRESSION.md`), `voice-cli mic status|open|mute` printed
  `muted` / the JSON answers and exited 0 (`W5-SKILL-DRYRUN.md`), and the
  panel's button in the isolated dev window flipped `/health` `mic`
  `muted → open → muted` (`W5-WINDOW-CHATTERBOX.md`).

It is a state flag only: this service is the mouth, it has no ear and opens no
microphone. The sidebar toggle is its UI.

### The opt-in Chatterbox mouth

Warm Piper on the CPU stays the default mouth. `VOICE_MOUTH=chatterbox` on
`voice-serve` switches to the local Chatterbox clone sidecar:

- Every `/say` is sent whole (one request, after the text is cleaned) to
  `VOICE_CHATTERBOX_URL`, default `http://127.0.0.1:7886/say`; the URL must be
  loopback or it is refused at startup. The sidecar's 24 kHz mono WAV is
  returned as is; a non-WAV answer, another sample rate, HTTP 409 (busy) or an
  unreachable sidecar is a `503 engine_error`. The read budget for that answer
  is 600 s (`READ_TIMEOUT` in `src/chatterbox.rs` and in `voice-cli`; it was
  120 s before wave 5, which made every 300–600-char line time out).
- `/health` reports `"mouth":"chatterbox"` and `"voice":"chatterbox"`; no
  warm Piper child is started.
- The sidecar, its weights and the reference clip live outside this
  repository and are never committed.
- Be realistic about speed: the clone is slower than Piper, and warm Piper
  stays the default mouth. The POC measured on 2026-12-28 (Chatterbox 0.1.2,
  CUDA sidecar, our own reference, shared laptop GPU) took **126.74 s** wall
  from process start to `/health` ready (89.68 s model load + 10.65 s
  reference conditioning), and warm, over 5 lines, a median **RTF 1.771**
  (range 1.689–2.356): one whole WAV, 2.07 s for ~1.16 s of audio. Against
  Piper's 60 ms warm first audio and RTF 0.077 that is about 34× slower to
  first sound and about 23× the real-time factor, and it needs CUDA. The
  previous 2026-12-26 measurement (10.9 s load + 10.9 s conditioning, best
  warm RTF 0.983) was not conversational either. The POC's verdict: keep
  Piper as the mouth; Chatterbox is an opt-in POC only, not the live
  conversational voice.

## What is not verified

- **The ear end to end with a real microphone.** The microphone pieces talk to a
  loopback Vosk ear sidecar outside this repository (`GET /health`, `POST /hear` on
  `http://127.0.0.1:7895`; see `docs/voice-testing.md`). The ear path was measured
  with a Piper clip (1.22 s in 424 ms); the microphone test ran on a fake media
  device. A person speaking through dictation or a voice-to-voice session in the
  window has not been recorded.
- **The Chatterbox mouth — sound.** Nobody has listened to the clone's output
  and no ASR was run on it (the 5/5 Vosk check covers Piper lines only). No
  latency gate has passed for the clone (RTF above 1: 6.90–10.77 on the long
  lines).
- **The Chatterbox mouth — long text through the service.** The sidecar
  synthesizes 300–600-char texts whole without truncation (17.0 / 26.88 /
  31.6 s of audio in 183.1 / 185.4 / 292.0 s; EOS at 425 / 672 / 790 of 1000
  tokens; 601 chars refused `400 text_too_long` in 14.3 ms), but that run also
  showed every 300–600-char call dying on the then 120 s read timeout in
  `voice-serve` and `voice-cli` (`voice-cli` exit 69, no WAV, no reply JSON).
  The read budget is 600 s (`c11b8f4`) and was re-measured live on an idle
  machine on 2026-12-29 through `voice-serve` + `voice-cli` on the chatterbox
  mouth: the 300-char sample answered in 25.5 s with a 17.0 s WAV (816,044 B)
  and the 600-char sample in 34.6 s with a 30.9 s WAV (1,482,284 B),
  `requests: 2` — much faster than the loaded 183-292 s above. A long line also
  holds the single Chatterbox engine for minutes; a
  second `/say` in that time is `409 busy` (and a client that gives up early
  leaves the sidecar busy until it finishes, so an immediate retry is `409`).
  Word-level completeness was not checked either: the audio never reached the
  client and there was one sample per length. The sidecar's token cap
  (`max_new_tokens=1000`) is a silent 40 s audio ceiling — a denser 600-char
  text (~130–150 words) would be cut at 1000 tokens with HTTP 200 and no
  flag; the 600-char sample reached 790 of 1000 (79 %).
- **The Chatterbox mouth — cold start with the reference pins.** 19.46 s and
  25.99 s were warm-cache / warm-disk starts; 126.74 s cold is from the
  earlier POC run.
- **Bit-identity to the reference render.** A same-line, same-seed WAV differed
  in sha256 across processes.
- **The unreachable-sidecar `503`** path live: unit-tested only (the busy
  `409 → 503 engine_error` answer was seen live).
- **A release build and a packaged app.** Built in wave 5 (`W5-RELEASE-BUILD.md`):
  `tauri build --no-bundle` at `846e9ae` produced a self-contained release exe
  (118,914,560 B, embeds the frontend) in about 2 min warm; a plain
  `cargo build --release -p river-pilot` without the `tauri/custom-protocol`
  feature loads the dev URL and is not a release. Not launched (same app
  identifier as the installed app) and no installer/bundle was made (NSIS/WiX
  not attempted). Not done in the real window: a spoken reply
  through `autoSpeak` (seen only in the UI lab; the `/say` in the window check
  went through `voice-cli`), the Settings → Voice page (the UI lab covers
  it), a second dev window, the `tauri.localhost` origin, and live audio
  playback (the lab run used headless Audio).
- **The Service URL field (D1) — fixed in the working tree, not re-run in the
  lab.** `W5-SETTINGS-LAB.md` found that typing a URL committed intermediate
  loopback-looking prefixes to `voiceStore` (45 console errors and 54 failed
  requests during typing; a pasted URL caused none). The wave-5 change
  (`c11b8f4`) makes `changeUrl` draft-only and settles on
  blur or Enter; the regression test is in `voice-settings.test.tsx`. The lab
  run predates the fix and was not repeated after it.
- **An independent code review.** `W5-HOOK-REVIEW.md` (landed after the
  summary) reviewed `voiceSpeak.ts` + `App.tsx`, `VoicePanel.tsx`,
  `VoiceSettings.tsx` and the CORS and busy paths. Its defects at HEAD - the
  30 s autospeak wait and the missing `stopSpeaking` callers - are the fixes
  shipped in the tree; the lead then fixed its abort-on-stop, blob-on-refused-
  play and bare-origin URL items in `846e9ae`. Open from it: a second reply
  arriving while the first is still synthesising gets `409 busy` and both are
  lost (needs retry-on-busy), autoplay policy in the real WebView2 window,
  and rows-mode 1 KiB previews on hosts without `TRANSCRIPT_ROWS`.
- **Upstream.** Nothing has been opened against riverai-org/river-pilot: no
  issue and no PR are recorded (the drafted issue and PR text sit in the nest
  bench folder; upstream's contributing guide asks for an issue first and does
  not accept unsolicited PRs).
- **Installed app.** Copying the skill to `~/.config/river-pilot/skills/` is
  a write to the user's profile and is left to the owner.

## The skill in the installed app

River Pilot reads user skills from `~/.config/river-pilot/skills/<name>/SKILL.md`.
To let a thread in an installed River Pilot speak, copy `skills/voice` there.
A River Pilot built from this fork carries the skill already.

## Web search

River Pilot ships a `web_search` tool for agents: provider-hosted search
for OpenAI and Claude models, Serper with your own API key (**Settings →
Agent → Web search → Serper**), the River plan's own search where it is
offered, or **None** to switch it off. It is the host app's feature, not part
of the voice add-on: this fork carries River Pilot's web search as it is. See
[Web search](web-search.md) for the modes, limits and key.

## Credits

- **Piper** (`piper` CLI, `en_US-ljspeech-medium`) — MIT; the LJ Speech voice is
  public domain. Its CLI ships espeak-ng data (GPL-3.0) beside it; this
  repository does not redistribute that data.
- **ONNX Runtime** — MIT (shipped beside Piper, not in this repository).
- **Galion `voice-stack/tts-piper-stream`** (c) 2026 Galion Labs — Apache-2.0
  (relicensed from MIT by its author for this fork): the clause splitter
  (`src/clause.rs`) and the warm-Piper line protocol (`src/piper.rs`, the
  `Real-time factor:` boundary) are adapted from it.
- **Resemble AI Chatterbox** — MIT for the code (`resemble-ai/chatterbox`,
  copyright 2025 Resemble AI). Not vendored: the opt-in clone mouth only
  talks to a local sidecar that lives outside this repository.

## What this is not

- Not a film voice, and not a clone by default: the default mouth is a stock
  Piper voice on the CPU. The opt-in Chatterbox mouth speaks with our own
  reference only, stays local, and is never committed.
- Not HORBM, not a knowledge path, not the live port-7881 stack.
- Nothing leaves the machine: every listener binds `127.0.0.1` only, and the
  crate adds no dependencies beyond the workspace.
