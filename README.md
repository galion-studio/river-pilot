<p align="center">
  <img src="apps/desktop/src-tauri/icons/liquid-glass.png" width="96" height="96" alt="River Pilot icon" />
</p>

<h1 align="center">River Pilot — Galion Labs fork</h1>

<p align="center">River Pilot with a voice: it reads its replies aloud, and you can answer with yours.</p>

## What this is

This is the Galion Labs fork of [River Pilot](https://github.com/riverai-org/river-pilot), the
desktop app that runs teams of coding agents for you. Everything River Pilot already does works
the same. On top of it this fork adds a voice — so the app can speak, and you can talk back.

This fork is not affiliated with or endorsed by River AI Inc.

## What the voice brings

- **It speaks.** Any finished reply can be read aloud on your own machine: press the speaker next to
  that reply, or let the app speak every reply for you. You can also play a test phrase and check
  how it sounds in Settings → Voice.
- **It listens.** A microphone button in the prompt field writes what you say straight into your
  message — and a voice session lets you simply talk: it hears you, the thread answers, and the
  reply is spoken back to you.
- **It shows its work.** Settings → Voice has a small test bench: a simple diagram of how sound
  travels from the microphone to the voice, a speaker test, and a microphone test that tells you
  whether you were heard.
- **It stays on your computer.** The voice runs locally on your own machine; nothing leaves it.
  The default voice is light enough for a CPU, and an optional heavier cloned voice is there to try.
- **It is a test build.** The voice is young, so treat it as a preview — some corners still need a
  real microphone to be sure of.

## Where things are

The work lives on the **`voice`** branch of this fork.

- [Voice for River Pilot](docs/voice-for-river-pilot.md) — what the voice is and how it works
- [Testing the voice](docs/voice-testing.md) — the speaker test, the microphone test, the session
- [Importing a persona or a voice](docs/voice-import.md) — bringing your own persona or voice card into Settings → Voice, kept on your machine
- [The release build](docs/voice-release.md) — the Windows build with the voice inside
- [All docs](docs/README.md) — every guide in the tree

## Credits and licence

Open source under the [Apache License 2.0](LICENSE). River Pilot is Copyright 2026 River AI Inc.;
the voice additions are Copyright 2026 Galion Labs. [NOTICE](NOTICE) carries the attributions.
