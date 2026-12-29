# Run Voice locally, beside an installed River Pilot

Two ways to look at this fork's Voice pieces without fighting an installed River
Pilot app that may be running and hosting your session: the **UI lab** in a
browser (Route A), or the **fork's own desktop window**, isolated on disk
(Route B). A loopback voice service gives either one a mouth.

Everything below was read in the source or run on Windows; nothing here touches
the installed app, its data, or the live Galion stack on `127.0.0.1:7881`.

For the release exe of this branch (frontend embedded, no dev server on 1420),
see [The release build](voice-release.md) - what it is, how to build it, and
the identifier/profile note.

## What isolates a dev window, from the code

| Setting | What it really does |
|---|---|
| `RIVER_PILOT_DATA_DIR` | **Isolates.** The data root for the window's webview profile, drafts, outbox and usage, and for the daemon's store. Setting it also opts out of single-instance handoff: `apps/desktop/src-tauri/src/app.rs` leaves the single-instance plugin out when it (or `RIVER_PILOT_CONFIG_DIR` / `RIVER_PILOT_HOME` / `RIVER_PILOT_HUB_COMMAND`) is set (`explicit_profile_opt_out`). `docs/building.md`: "`RIVER_PILOT_DATA_DIR` bypasses the ordinary single-instance window handoff and keeps the webview, drafts, and outbox separate." |
| `RIVER_PILOT_CONFIG_DIR` | **Isolates.** `config.toml` (and `hosts.toml`) are read and written here instead of the platform config folder (`crates/core/src/config.rs`, `overridden_directory`). |
| dev identifier (`ai.river.pilot.dev`) | **Isolates the dev names.** `apps/desktop/scripts/dev.mjs` starts `tauri dev --config {"identifier":"ai.river.pilot.dev"}` (`DEV_IDENTIFIER`, `apps/desktop/scripts/cargo-app.mjs`); `dev_env` in `app.rs` sets `RIVER_PILOT_DEV=1` for that identity, and `river_pilot_core::config::folder(true)` is `river-pilot-dev`, not `river-pilot` (`crates/core/src/flavor.rs`). |
| `LOCALAPPDATA` | **Redirects the dev daemon's data, state and socket on Windows.** `crates/daemon/src/dirs.rs`: data root `%LOCALAPPDATA%\<folder>` (unless `RIVER_PILOT_DATA_DIR` is set), state `%LOCALAPPDATA%\<folder>\state` (`daemon.log`, `daemon.pid`, `daemon.sock`). |
| `RIVER_PILOT_DAEMON_DIR` | **Does not isolate at runtime.** Read only by `crates/daemon/src/install.rs` (`binaries()`, `bundled_builds_published()` - where the `river-pilot` launcher finds separately built `river-pilot-daemon` binaries) and by `crates/harness/src/fixture.rs`. The dev window starts its own daemon from its own executable (`daemon start`, `hub.rs::start_directly`), so this variable changes nothing in an isolated dev run; its directory stayed empty in the bench run. `just dev` and `just scratch` still set it. |
| `RIVER_PILOT_PORT` | **Does not exist.** Nothing in the sources reads it. The dev server port is fixed at 1420: `apps/desktop/vite.config.ts` (`server: { port: 1420, strictPort: true }` - strict, so a busy 1420 fails instead of moving) and `apps/desktop/src-tauri/tauri.conf.json` (`build.devUrl: http://127.0.0.1:1420`). The voice service's port is `VOICE_ADDR` (default `127.0.0.1:7891`). |

`RIVER_PILOT_HOME` also isolates (one folder for data, config and state;
`RIVER_PILOT_DATA_DIR` then means `<home>\data`); the block below uses the two
separate overrides.

### Where the installed app keeps its data (Windows)

- binaries: `%LOCALAPPDATA%\River Pilot` (`docs/install.md`)
- config: `%APPDATA%\river-pilot\config.toml` (`platform_directory` in
  `crates/core/src/config.rs`; `~/.config/river-pilot` on Unix)
- data: `%LOCALAPPDATA%\river-pilot`, with `daemon.log`, `daemon.pid`,
  `daemon.sock` under `%LOCALAPPDATA%\river-pilot\state`
  (`crates/daemon/src/dirs.rs`; `~/.local/share/river-pilot` and
  `~/.local/state/river-pilot` on Unix per XDG)

The isolated run below reads and writes none of these: everything it writes
lives under `$run`, and its daemon names everything `river-pilot-dev`.

## Route A - see it in seconds, zero risk (UI lab)

```powershell
cd apps\desktop
pnpm install --frozen-lockfile   # only if node_modules is missing (same as `just setup`)
pnpm run web                     # package.json "web": vite --host 127.0.0.1, port 1420
```

Open in a browser. Use a separate browser profile if you run other apps on that
origin: opening a scene clears its local and session storage.

- `http://127.0.0.1:1420/lab.html?scene=settings-voice` - Settings, Voice page
- `http://127.0.0.1:1420/lab.html?scene=threads` - the main window, with the
  sidebar VOICE panel (always shown, directly above Backlog) in every
  main-window scene; `populated` or `flight` also work

No daemon, no model, no app, no thread of yours: the lab is the real window on
a fake host (`apps/desktop/src/lab/host.ts`; `docs/internals/ui-lab.md`).
`apps/desktop/lab.html` is not a build input, so the lab never ships. The VOICE
panel polls the loopback voice service every 3 s and reads **Voice offline**
until it answers (see "The voice service" below); the lab origin
`http://127.0.0.1:1420` is one of the voice service's allowed origins
(`APP_ORIGINS` in `crates/river-pilot-voice/src/http.rs`), so the panel reads
**Voice ready** in the browser tab once the service is up. Stop with Ctrl+C in
that terminal.

## Route B - the fork's real desktop window, isolated

`apps/desktop/scripts/dev.mjs` (= `pnpm run dev`, the `dev` script in
`apps/desktop/package.json`) spawns `pnpm run web` (vite on 127.0.0.1:1420)
and `pnpm exec tauri dev --config '{"identifier":"ai.river.pilot.dev"}'`, and
kills vite when tauri exits. Point every writable location at a scratch folder
for this process tree only (nothing is written into the user or machine
environment; `<checkout>` and `<run>` are the two lines to edit):

```powershell
$fork = '<checkout>'          # this checkout of branch `voice`
$run  = '<scratch>\voice-run' # every writable location of this run

# River Pilot isolation (read by crates/core config.rs, crates/daemon dirs.rs, src-tauri app.rs)
$env:RIVER_PILOT_DATA_DIR   = "$run\data"
$env:RIVER_PILOT_CONFIG_DIR = "$run\config"
$env:RIVER_PILOT_DAEMON_DIR = "$run\daemon-dev"   # harness/justfile only; no runtime effect (see table)

# Rust build output (CARGO_HOME / RUSTUP_HOME stay as they are)
$env:CARGO_TARGET_DIR = "$run\fork-target"

# temp + shell folders, so node, pnpm, npm and the webview write here
$env:TEMP = "$run\tmp"
$env:TMP  = "$run\tmp"
$env:LOCALAPPDATA = "$run\localappdata"   # dev daemon state: $run\localappdata\river-pilot-dev\state
$env:APPDATA      = "$run\appdata"

# node / pnpm caches
$env:npm_config_cache     = "$run\npm-cache"
$env:npm_config_store_dir = "$run\pnpm-store"
$env:PNPM_HOME            = "$run\pnpm-home"
$env:COREPACK_HOME        = "$run\corepack"
$env:XDG_CACHE_HOME  = "$run\xdg-cache"
$env:XDG_CONFIG_HOME = "$run\xdg-config"
$env:XDG_DATA_HOME   = "$run\xdg-data"
$env:XDG_STATE_HOME  = "$run\xdg-state"

# scripts/dev.mjs calls spawn('pnpm'): put pnpm.exe on PATH for this run
$env:PATH = "$run\pnpm-exe\node_modules\@pnpm\exe;$env:PATH"

Set-Location "$fork\apps\desktop"
node scripts/dev.mjs
```

`pnpm` is not always on PATH. `apps/desktop/package.json` pins
`pnpm@10.34.5` (`packageManager`); unpack it once with
`npm i --prefix "$run\pnpm-exe" @pnpm/exe@10.34.5` (with the cache variables
above already set, so npm stays on your scratch folder), or drop the PATH line
if `pnpm` already resolves.

### Why it does not fight the installed app

- **Separate data.** `$run\data` holds the webview profile, drafts, outbox and
  the daemon's store. Because `RIVER_PILOT_DATA_DIR` is set, the window
  registers no single-instance listener at all (`explicit_profile_opt_out`),
  so neither window hands off to or is claimed by the other.
- **Separate config.** `$run\config\config.toml` instead of
  `%APPDATA%\river-pilot\config.toml`.
- **Separate daemon.** The dev window starts its own daemon from its own
  executable. The dev identifier makes it `river-pilot-dev`
  (`RIVER_PILOT_DEV=1`), and redirecting `LOCALAPPDATA` puts even its state
  and socket under `$run\localappdata\river-pilot-dev\state`.
- **Separate front end.** Vite on `127.0.0.1:1420`, which the dev window loads
  (`devUrl`). The installed app loads its bundled front end and runs no vite.

### What it needs

| | |
|---|---|
| Node | 22 or newer (`docs/building.md`; CI uses `.nvmrc`) |
| pnpm | 10.34.5 (`packageManager`); must resolve on PATH because `dev.mjs` spawns it |
| Rust | 1.97.1 through rustup - `rust-toolchain.toml` pins `channel = "1.97.1"` |
| MSVC | Visual Studio C++ build tools (x86/x64 VC tools); `cl` need not be on PATH, cargo finds the linker through vswhere |
| WebView2 | the Edge WebView2 runtime |

**Heavy on the first build.** A first debug build on Windows took **8 m 14 s**
and **6.74 GB** in `CARGO_TARGET_DIR`; it wrote `debug\river-pilot.exe` and
showed the window 896 ms after it started. Warm re-runs reuse that directory
and open in seconds.

The justfile has bash recipes that do the same on a Unix shell: `just setup`,
`just dev` and `just scratch <dir>` (`RIVER_PILOT_DATA_DIR` and
`RIVER_PILOT_CONFIG_DIR` under `<dir>`), plus `just scratch-background <dir>`
(also `RIVER_PILOT_BACKGROUND=1`). On Windows the block above is the record
that was run.

## The voice service

```powershell
# in the fork root, in another terminal
$env:VOICE_PIPER_EXE   = '<folder>\piper.exe'
$env:VOICE_PIPER_MODEL = '<folder>\en_US-ljspeech-medium.onnx'
cargo run --release -p river-pilot-voice --bin voice-serve
```

- Binds `127.0.0.1:7891` only; `VOICE_ADDR` overrides the address and a
  non-loopback address is refused (`voice-serve.rs`).
- Without the two variables, `crates/river-pilot-voice/src/piper.rs` looks for
  `piper.exe` beside the `voice-serve` executable and then on PATH, and for
  `en_US-ljspeech-medium.onnx` (with its `.json` beside it) beside the
  executable - also in `voices/`, `models/` or `var/voices/` there - then in
  the current folder. `VOICE_PIPER_CONFIG` defaults to `<model>.json`.
- Check it: `cargo run --release -p river-pilot-voice --bin voice-cli -- health`
  or `Invoke-RestMethod http://127.0.0.1:7891/health`; then say a line with
  `voice-cli say "Hi. I'm here." --out voice-out\hi.wav`.
- With the service answering `/health`, the VOICE panel's status dot reads
  **Voice ready** (`apps/desktop/src/VoicePanel.tsx`, polled every 3 s). In
  Route B that is the window's panel; in Route A it is the lab tab's panel.
- Ctrl+C stops it.

### Speak replies aloud (autoSpeak)

Settings → Voice has a **Speak replies aloud** checkbox (off by default;
`apps/desktop/src/voiceSpeak.ts`, wired in `App.tsx`). With it on, the mic not
muted (`Unmute mic`) and the service URL loopback, a finished assistant reply
in the selected thread is spoken through the service. It stops when the mic is
muted, when the checkbox goes off (or the URL stops being loopback), when you
send a message in the active thread, and when you switch threads. Only new
replies are spoken: a thread's existing history is not. The text is cut to 600
characters at a sentence end, and the wait matches the mouth: 30 s on Piper,
600 s on Chatterbox (`sayWaitMs` / `CLONE_WAIT_MS`). In the UI lab with a real
Piper service the service's `/health` `requests` counter went 0 → 2 with it
on, 0 → 0 with it off, 2 → 2 with the mic muted (`W5-AUTOSPEAK-LIVE.md`, a bench note kept outside this repository; a browser page on the lab's fake host, not a
Tauri window).

### Wave 6: what is new to try (working tree on top of `8394d9c`)

- **Settings → Voice → Test the voice**: the **Voice flow** diagram
  (`Mic → VAD → Ear → Thread → Mouth → Speaker`), the **Speaker test** (type or
  pick a phrase, **Play** → `POST /say` → the WAV plays; shows the duration,
  mouth, voice and round-trip ms) and the **Microphone test** (press **Test the
  microphone**, speak; live level bar, then **Speech detected** or **Only
  silence or background noise**, and **Vosk heard: "…"** when the ear is
  running). With no ear the mic test still measures the level; only
  transcription needs the ear. The full user page is
  [Testing the voice](voice-testing.md).
- **Speaker button on replies**: a finished assistant reply has a small speaker
  button beside **Copy** (aria-label "Speak this reply"); it speaks that reply
  once, whatever the **Speak replies aloud** checkbox says, and a second click
  stops it.
- **Dictate button in the prompt field**: the microphone button beside the
  composer records up to 15 s, sends the clip to the ear, and appends the text
  to the draft without sending it.
- **Voice-to-voice session**: the session button beside the prompt field runs
  the loop — listening, the ear, the active thread, the reply spoken (by the
  session itself, so it works with **Speak replies aloud** either way; starting
  a session un-mutes the mic flag) — until you press the button again. Talking
  over the reply (a level spike) stops it and the session listens again.
  Needs the ear running and a thread open.
- **The ear sidecar** (nest only; the fork keeps no machine path): a loopback
  Vosk HTTP ear on `127.0.0.1:7895` answering `GET /health` and `POST /hear`
  with a WAV body → `{"ok":true,"text":"…"}`. Start it from the nest:

  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<nest>\voice\start-hear.ps1"
  # -Status checks pid, tcp and the health JSON; -Stop stops the recorded pid
  ```

  `HEAR_ADDR` (or `start-hear.ps1 -Port <n>`) moves it; loopback only. The app
  reads the ear URL from the device-local voice settings (`hearUrl`, default
  `http://127.0.0.1:7895`). The voice service itself is unchanged: it still
  has no ear, and `POST /mic` is still only a mute flag.

## Stop everything you started

- **Route A:** Ctrl+C in the `pnpm run web` terminal, close the browser tab.
- **Route B:** Ctrl+C in the dev terminal, or
  `taskkill /PID <launcher-pid> /T /F` on the process tree you started (node
  `dev.mjs`, pnpm, tauri, cargo, vite, the window, and the dev daemon it
  started from `$run\fork-target\debug\river-pilot.exe`). Then check:
  `netstat -ano | findstr :1420` prints nothing.
- **Voice service:** Ctrl+C in its terminal.
- Never stop the installed app (processes from `%LOCALAPPDATA%\River Pilot\`)
  or anything on `127.0.0.1:7881`; neither belongs to this run.

Not tested for this page: two dev windows at once, audio playback through the
panel (the wave-5 window check spoke through `voice-cli`, not the window's
Speak replies aloud checkbox). A release exe was built (`tauri build --no-bundle`,
113.41 MB, embeds the frontend) but not launched (`W5-RELEASE-BUILD.md`); no
installer. What wave 5 did run live, in an isolated fork
window on the Chatterbox mouth: the sidebar panel read **Voice ready** and `chatterbox · chatterbox`,
and its mic button flipped `/health` `mic` from `muted` to `open` and back
(`W5-WINDOW-CHATTERBOX.md`). The opt-in Chatterbox mouth (`VOICE_MOUTH=chatterbox`) is described in
[voice-for-river-pilot.md](voice-for-river-pilot.md).
