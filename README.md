<p align="center">
  <img src="apps/desktop/src-tauri/icons/liquid-glass.png" width="96" height="96" alt="River Pilot icon" />
</p>

<h1 align="center">River Pilot — Galion Labs fork</h1>

<p align="center">River Pilot with Voice for River Pilot: a local, loopback voice add-on for the desktop harness.</p>

## What this fork is

This is the Galion Labs fork of [River Pilot](https://github.com/riverai-org/river-pilot),
the desktop harness for teams of coding agents by River AI Inc. It lives at
[galion-studio/river-pilot](https://github.com/galion-studio/river-pilot) on branch
`voice`, branched from upstream `main` at `14b0231`, and adds one thing:
**Voice for River Pilot**, a local voice add-on.

Upstream River Pilot — daemon-owned threads, warps, delegation, hosts, the CLI,
providers, the phone apps — works as [upstream documents](https://github.com/riverai-org/river-pilot#readme);
this fork changes none of that, and the guides under `docs/` other than the voice pages
are upstream's. This fork is not affiliated with or endorsed by River AI Inc.

## What the voice add-on does

- **A loopback voice service and a `voice` skill** — `crates/river-pilot-voice`, a small
  Rust crate with no new third-party dependencies: `voice-serve` binds `127.0.0.1:7891`
  and answers `GET /health`, `POST /say` (text in, 24 kHz mono WAV out) and `POST /mic`
  (the microphone mute flag); `voice-cli` checks the service and says a line from a
  shell; `voice-bench` runs a fixed 10-line corpus; `skills/voice/SKILL.md` is the skill
  a thread loads to make a line audible.
- **A sidebar VOICE panel** — always shown above Backlog: service status (**Voice
  ready** / **Voice offline**, polled every 3 s), the persona, the mouth and voice, the
  mic toggle and a button to the settings page.
- **Settings → Voice** — the service status and URL (loopback only), the persona
  (`galion-one`, the product voice — a register, not a different mouth), the mouth
  (Piper on the CPU by default, or `VOICE_MOUTH=chatterbox` for a local clone sidecar
  on `127.0.0.1:7886`; sidecar, weights and reference clip are not in this repository),
  the mic flag, **Speak replies aloud** with its **What is spoken** explainer, and the
  **Test the voice** bench: the six-stage flow diagram (`Mic → VAD → Ear → Thread →
  Mouth → Speaker`), a **Speaker test** (a phrase goes to `/say` and plays; the card
  shows duration, mouth, voice and round trip) and a **Microphone test** (up to 6 s, a
  level meter, a speech/silence verdict, and a Vosk transcript when the ear runs).
- **Voice in a thread** — a speaker button on every finished reply (**Speak this reply**
  / **Stop speaking**), a dictate mic in the prompt field (up to 15 s, appended to the
  draft without sending), and **Start voice-to-voice session**: listen, ear, the
  focused thread answers, the reply is spoken, listen again; talking over the reply
  (barge-in) stops it. Dictation and voice-to-voice need the ear running.
- **An optional ear** — a loopback Vosk HTTP sidecar on `127.0.0.1:7895` (`GET /health`,
  `POST /hear` → text), outside this repository; without it the mouth still speaks and
  the microphone test still measures level.
- **Local by construction** — every listener binds `127.0.0.1` only, a non-loopback
  URL is ignored and the loopback default used, and voice settings live on the device (`localStorage`, key
  `riverPilot.voice.v1`), not in River Pilot's config or daemon. The add-on leaves the
  daemon and the model providers untouched.

## Numbers we measured

Runs of `voice-bench` on a CPU-only laptop, 2026-12-28 (Piper mouth, 10 lines × 3
runs), recorded in
[Voice for River Pilot](docs/voice-for-river-pilot.md#measured-2026-12-28-cpu-only-laptop):

| Piper mouth (default) | Measured |
| :-- | --: |
| Cold start: spawn to first PCM, once (model load) | 5,018 ms |
| First audio, warm, median over 10 lines | **60 ms** (36–108 ms) |
| Real-time factor, median | **0.077** |
| Synthesis per line, median | 60–168 ms |

On a busy machine (3–5 of 16 logical cores busy), a 10 × 10 run measured median first
audio **80 ms** (p95 144 ms, max 311 ms) and median RTF **0.0838** — inside the
add-on's gates (< 200 ms, < 0.3).

The opt-in Chatterbox clone mouth is not conversational: warm median RTF of **1.771**
over 5 lines (1.689–2.356) — about 23× Piper's RTF and 34× slower to first sound — a
126.74 s cold start to `/health` ready, and 300–600-character lines through the service
took 25.5 s and 34.6 s idle (183–292 s under load). Keep Piper as the mouth.

## Quick start

**The app** builds as upstream says: [Building River Pilot](docs/building.md)
(Node 22+, Rust 1.97.1 via `rust-toolchain.toml`, pinned `pnpm`); upstream's
[install guide](docs/install.md) covers downloads and requirements. No fork installers.

**The voice service.** From the repository root:

```sh
# the mouth: 127.0.0.1:7891, loopback only
cargo run --release -p river-pilot-voice --bin voice-serve

# in another shell: check it, say a line, then try the bench
cargo run --release -p river-pilot-voice --bin voice-cli -- health
cargo run --release -p river-pilot-voice --bin voice-cli -- say "Hi. I'm here." --out voice-out/hi.wav
cargo run --release -p river-pilot-voice --bin voice-bench -- --runs 3
```

It needs Piper (`piper` / `piper.exe`) and a voice model (`en_US-ljspeech-medium.onnx`
with its `.json`), found beside the service executable, on `PATH` or in the current
folder; `VOICE_PIPER_EXE`, `VOICE_PIPER_MODEL`, `VOICE_ADDR` and `VOICE_MOUTH` override
— table and contract in [Voice for River Pilot](docs/voice-for-river-pilot.md#run-it).

**The release build.** From `apps/desktop`, after the frontend is built,
`pnpm exec tauri build --no-bundle` produces one exe with the frontend embedded (~113 MB) — a
branch build, not the installed River Pilot: same app identifier, so launch it with its
own data folders. Recipe, checks and limits: [The release build](docs/voice-release.md).

**The ear.** The microphone pieces (the microphone test's transcript, the dictate mic,
the voice-to-voice session) need the loopback Vosk ear sidecar on `http://127.0.0.1:7895`,
outside this repository — see [Testing the voice](docs/voice-testing.md#the-ear).

## Docs

| Document | What it covers |
| :-- | :-- |
| [Voice for River Pilot](docs/voice-for-river-pilot.md) | The add-on: service contract and errors, environment variables, the Settings → Voice page, Speak replies aloud, the opt-in Chatterbox mouth, measured numbers, what is not verified, credits |
| [Testing the voice](docs/voice-testing.md) | Settings → Voice → Test the voice (speaker test, microphone test, the voice flow diagram), the reply speaker button, the dictate mic, the voice-to-voice session and the ear |
| [Run Voice locally](docs/run-voice-locally.md) | Trying the voice pieces beside an installed River Pilot: the UI lab in a browser, or the fork's own dev window isolated on disk |
| [The release build](docs/voice-release.md) | The branch's release exe: what it is, how to build it, what was checked in it, the profile it needs, and its limits |
| [Voice personas](docs/voice-personas.md) | The persona list (`galion-one` only) and how a persona reaches the UI |
| [All docs](docs/README.md) | The index of every guide in the tree, upstream's included ([upstream index](https://github.com/riverai-org/river-pilot/blob/main/docs/README.md)) |

## Scope and limits

- **Verified.** The voice test suites pass: `cargo test -p river-pilot-voice` 42/42,
  and the desktop voice suites 79/79 (82/82 explicit voice tests) as recorded in
  [Voice for River Pilot](docs/voice-for-river-pilot.md); `tsc --noEmit`, ESLint and
  Prettier are clean. In isolated profiles
  the release exe's window showed the bench, the composer controls and reply speaker
  buttons; the speaker test spoke through a real voice service and the microphone test
  ran on a fake media device ([The release build](docs/voice-release.md)).
- **Not verified: a real microphone end to end.** The ear path was measured with a Piper
  bench clip (1.22 s in 424 ms — see [Testing the voice](docs/voice-testing.md#the-ear))
  and the microphone test with a fake media device; a person speaking through
  dictation or a voice-to-voice session in the window has not been recorded.
- **Not verified: the clone mouth's sound or speed.** Nobody has listened to its output
  or run speech recognition on it; no latency gate has passed, and word-level
  completeness was not checked. A long line holds the single engine (a second `/say`
  answers `409 busy`), and the sidecar's token cap is a silent ~40 s audio ceiling.
- **Nothing private is in the repository.** No film voice, no clone weights and no
  reference clip are in this tree; the fork carries only the product persona,
  `galion-one`. The Chatterbox sidecar and the ear live outside the repository.
- **Windows so far, and a branch build.** The add-on was built and measured on Windows
  with Piper on the CPU (the clone POC used a CUDA sidecar), not on macOS or Linux.
  The release exe is unsigned (`version` `0.0.0-dev`), has no installer and shares the
  installed River Pilot's app identifier — read
  [The release build](docs/voice-release.md) before launching it.
- **Upstream belongs upstream.** Threads, warps, hosts, providers, the daemon and the
  phone apps are upstream's behaviour and unchanged here; report issues to
  [upstream](https://github.com/riverai-org/river-pilot/issues). The full upstream
  `vitest` run still reports its pre-existing Windows-host failures, none in a voice
  file.

## Credits & licence

River Pilot is licensed under the [Apache License, Version 2.0](LICENSE). Upstream
River Pilot is Copyright 2026 River AI Inc.; the fork's modifications are Copyright
2026 Galion Labs. [LICENSE](LICENSE) keeps upstream's copyright and the Apache-2.0
text; [NOTICE](NOTICE) carries upstream's attributions and the fork statement.

Third-party work the voice add-on uses or follows (exact scope in the credits of
[Voice for River Pilot](docs/voice-for-river-pilot.md#credits) and
[Testing the voice](docs/voice-testing.md#credits)):

- **Piper** — the `piper` CLI and the `en_US-ljspeech-medium` voice, MIT (the LJ Speech
  voice is public domain; Piper's espeak-ng data, GPL-3.0, ships beside it and is not
  redistributed here). **ONNX Runtime** (MIT) ships beside Piper, not in this repository.
- **Resemble AI Chatterbox** — MIT for the code; not vendored — the opt-in clone mouth
  only talks to a local sidecar outside this repository.
- **Vosk** — Apache-2.0 (Alpha Cephei, `libvosk`); the ear sidecar, outside this
  repository.
- **Galion `voice-stack/tts-piper-stream`** — Copyright 2026 Galion Labs, Apache-2.0:
  the clause splitter (`crates/river-pilot-voice/src/clause.rs`) and the warm-Piper
  line protocol (`src/piper.rs`) are adapted from it.

## Contributing

This is the Galion Labs fork (`galion-studio/river-pilot`, branch `voice`), not the
upstream project. Upstream's policy applies there: open a
[GitHub issue](https://github.com/riverai-org/river-pilot/issues) first, as
[CONTRIBUTING.md](CONTRIBUTING.md) explains; upstream does not accept unsolicited pull
requests. Report security issues privately as [SECURITY.md](SECURITY.md) describes.
Nothing from this fork has been proposed upstream yet.
