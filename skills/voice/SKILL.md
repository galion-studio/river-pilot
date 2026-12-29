---
name: voice
description: Make a line audible with the local Voice for River Pilot service (Piper on the CPU, loopback only). Say a reply aloud by writing a WAV file the user can play, check the service, and mute or unmute its mic flag. Use when the user asks for a voice reply, a spoken line, audio output, or to mute/unmute the voice mic.
---

# Voice

The Voice for River Pilot service is a small loopback HTTP server that turns
text into a 24 kHz mono WAV with Piper. It runs on `http://127.0.0.1:7891`
(`voice-cli` reads `VOICE_URL` or `--url`; the service itself takes
`VOICE_ADDR`). `voice-cli` is the one command you need; the routes behind
it are listed under "The service behind it".

## Check the service

```sh
voice-cli health
```

A JSON line comes back, e.g.
`{"ok":true,"service":"river-pilot-voice","version":"0.1.0","state":"ready","mouth":"piper","mic":"muted","voice":"en_US-ljspeech-medium","sample_rate":24000,...}`.
Exit code 69 means it is not reachable: tell the user, and if `voice-serve` is
on this machine start it in the background and try once more. The binary lives
in the voice crate's release folder (`target/release/voice-serve`, `.exe` on
Windows); it needs a Piper binary and voice model, found via `VOICE_PIPER_EXE`
and `VOICE_PIPER_MODEL` or beside it / on `PATH` (see the crate docs), and it
binds `VOICE_ADDR` (default `127.0.0.1:7891`).

## Say a line

```sh
voice-cli say "Hi. I'm here." --out voice-out/hi.wav
```

The reply on stdout is one JSON line: `ok`, `out`, `bytes`, `sample_rate`,
`clauses`, `first_audio_ms`, `synth_ms`. The WAV is in the file you named.
Without `--out` the WAV bytes go to stdout instead; do not do that in a tool
call, always give `--out`. An API error (empty text, over 600 characters, a
busy or failed mouth) exits 1 and prints the service's JSON error on stderr;
69 means the service is not reachable; 64 means bad usage.

When `voice-cli` is not on `PATH` (a fresh shell usually does not have it),
build it from the repository root and call it by path — on Windows add `.exe`:

```sh
cargo build --release -p river-pilot-voice
# then: target/release/voice-cli   (voice-cli.exe on Windows)
```

If the shell exports `CARGO_TARGET_DIR`, the binaries land there instead of
the repository's `target`.

## Mute or open the mic flag

The service holds a microphone mute flag (muted at startup) that `/health`
reports as `mic`: `muted` or `open`.

```sh
voice-cli mic status   # prints "muted" or "open"
voice-cli mic open     # {"ok":true,"mic":"open"}
voice-cli mic mute     # {"ok":true,"mic":"muted"}
```

`mic mute` and `mic open` print the service's JSON answer; `mic status`
prints the flag from `GET /health`. Exit code 69 means the service is not
reachable. A `voice-cli` built before the flag prints its usage line and exits
64 instead: say the mic flag is not in that build and carry on. This is a
flag only: the service has no ear and records nothing.

## The service behind it

Loopback only. Three routes; `/health` and `/mic` answer JSON, `/say` answers
audio:

| Route | Body | Answer |
|---|---|---|
| `GET /health` | — | JSON: `ok`, `service`, `version`, `state`, `mouth`, `mic` (`muted` or `open`), `voice`, `sample_rate`, `requests`, `uptime_s` |
| `POST /say` | `{"text":"..."}` | `200 audio/wav`, 24 kHz mono s16le. Headers: `X-Sample-Rate`, `X-Voice`, `X-Clauses`, `X-Synth-Ms`, `X-First-Audio-Ms` |
| `POST /mic` | `{"muted": true\|false}` | `200 {"ok":true,"mic":"muted"\|"open"}` |

`/say` errors: `400 empty_text` / `bad_json` / `text_too_long` (over 600
characters), `409 busy` while another line is synthesizing, `413 too_large`
(body over 16 KiB), `503 engine_error` when the mouth fails. `/mic` answers
`400 bad_json` on a bad body and `405` on other methods. One speech call at a
time; `/mic` waits for a running `/say`. `voice-cli` handles all of this for
you.

## How a reply should sound

- Say what you would type, in one or two sentences. The mouth speaks the same
  words; it does not rewrite them.
- Keep a line to 600 characters or fewer; the service refuses longer text.
- Punctuation is the pacing: a full stop or comma is a clause boundary the
  mouth breathes at. An ellipsis is fine; a wall of text is not.
- Paralinguistic tags such as `[laugh]` are stripped before the text reaches
  the mouth. Do not rely on them.

## What you never say

- Secrets, keys, tokens, passwords, IP addresses or tunnel hostnames.
- A claim that the voice is a human, a film character, or anything other than
  a program speaking on this machine.
- Words the user did not ask to have said aloud in front of others.

## What this is not

The default mouth is a stock Piper voice on the CPU. A service started with
`VOICE_MOUTH=chatterbox` opts into a local clone sidecar instead; it is not
the default, and neither sidecar nor reference is in this repository. The mind
is the River Pilot thread you are in. Nothing leaves this machine; the
service binds `127.0.0.1` only.
