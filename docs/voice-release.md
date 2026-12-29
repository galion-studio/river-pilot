# The release build

The fork's River Pilot built as a release app: the desktop executable made by
`tauri build --no-bundle`, with the frontend **embedded in the binary**
(`apps/desktop/dist`, built by `vite build`). The webview loads the built
assets from the app itself; no dev server runs and `127.0.0.1:1420` does not
have to be open. This is the exe to test the voice pieces of this branch with,
and it is the one that carries the voice features of waves 6 and 7, plus the wave-10 import persona / import voice buttons.

It is not the installed River Pilot and not a packaged app: it is the branch's
own `river-pilot.exe`, carrying the same application identifier, so launch it
with its own data folders (see "The profile" below).

## What it is

| | |
|---|---|
| File | `river-pilot.exe`, 118,922,752 bytes (113.41 MB) |
| SHA-256 | `DC0BD7BC764178A7C3EDB3CDAE866D13F687993FB7EFCAC16AF01AFAF5EDB9D9` |
| Fork | branch `voice`, commit `c98cb3d` ("Voice for River Pilot: import persona and import voice in Settings -> Voice"); the exe was built from a clean tree at that commit |
| Built | 2026-12-30 00:16 local, `tauri build --no-bundle` with the frontend built by `vite build` |

- `apps/desktop/src-tauri/tauri.conf.json` sets `build.frontendDist` to
  `../dist` and `build.devUrl` to `http://127.0.0.1:1420`, and has no
  `beforeBuildCommand`, so the Tauri CLI does not build the frontend itself:
  `dist` must be built before the Tauri build and is the folder the binary
  embeds.
- The Tauri CLI (`@tauri-apps/cli` 2.12.0) runs
  `cargo build --bins --features tauri/custom-protocol --release`. The
  `custom-protocol` feature is what turns Tauri into production mode: the
  window serves the embedded assets (`http://tauri.localhost` on Windows)
  instead of fetching `devUrl`. The app's CSP (`csp` in `tauri.conf.json`)
  allows the loopback origins the voice service and the ear listen on.

## How to build it

Prerequisites are the desktop build's ([Building River Pilot](building.md)):
Node 22 or newer, the Windows C++ build tools and the WebView2 runtime; Rust
1.97.1 through rustup, pinned by `rust-toolchain.toml`. `pnpm` 10.34.5 is the
pinned package manager (`packageManager` in `apps/desktop/package.json`), but
node alone runs the same commands.

From `apps/desktop`:

```powershell
pnpm install --frozen-lockfile     # once, if node_modules is missing
pnpm run build                     # tsc --noEmit && vite build  ->  apps\desktop\dist
pnpm exec tauri build --no-bundle
```

Without pnpm:

```powershell
node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json   # what `build` runs first
node node_modules\vite\bin\vite.js build                          # -> apps\desktop\dist
node node_modules\@tauri-apps\cli\tauri.js build --no-bundle
```

- **Step 1 first, then step 2.** There is no `beforeBuildCommand`; the Tauri
  build embeds whatever is in `apps/desktop/dist` at that moment.
  `apps/desktop/dist` is gitignored build output. Point `CARGO_TARGET_DIR`
  somewhere outside the checkout (or accept `target\`), and remember the
  target folder is build output too - the release target held **3.34 GB** -
  and is not committed. `--no-bundle` writes no `bundle\` folder.
- **Where the exe lands:** `<CARGO_TARGET_DIR>\release\river-pilot.exe` (with
  `river_pilot.pdb`, `river-pilot.d` and the `.rlib` beside it).
- **Timing:** `vite build` about 7 s; `tauri build --no-bundle` about 2
  minutes warm (134 s measured with the target directory already holding the
  release dependencies). The cold estimate, never measured in one
  uninterrupted run, is about 15-16 minutes.
- **Run it in a shell that is allowed to finish:** a build launched from a
  shell that is killed at the end of the call takes its child `cargo` down
  with it; the target directory is incremental, so a re-run resumes.

### The trap: plain `cargo build --release -p river-pilot` is not a release

`cargo build --release -p river-pilot` from the fork root writes an exe to the
same `release\river-pilot.exe` path, but it does not enable
`tauri/custom-protocol` - not one of the `tauri` crate's default features.
Tauri's macros compile such a binary as **dev**
(`cfg!(not(feature = "custom-protocol"))`), so it is release-optimized and
still configured as a dev app: it loads `devUrl`
(`http://127.0.0.1:1420`) and needs a running Vite dev server. It does not
contain the embedded frontend. Only `tauri build`, which adds the feature,
produces the self-contained exe - and it overwrites the plain-cargo exe at the
same path.

A quick check that an exe is the real thing: a dist asset name such as
`index-<hash>.js` (from `apps\desktop\dist\assets`) is present in the exe's
bytes, and the build log says
`cargo build --bins --features tauri/custom-protocol --release` and
`Built [tauri_cli::build] application at: ...\release\river-pilot.exe`.

## What ends up in it

Everything the branch carries from wave 6, wave 7 and wave 10 is in the embedded
frontend, in the release webview where the dev window has it:

- **Settings -> Voice -> "Test the voice"** - the Voice flow diagram
  (`Mic -> VAD -> Ear -> Thread -> Mouth -> Speaker`), the **Speaker test**
  card (type or pick a phrase, **Play**; the card posts `/say` to the voice
  service and plays the WAV, showing its duration, mouth, voice and round trip
  in ms), the **Microphone test** card (a level meter, a speech/silence
  verdict, and **Vosk heard: "..."** when the ear is running) and the
  **"What is spoken"** details under **Speak replies aloud**.
- **The speaker button on a finished assistant reply** - aria-label "Speak
  this reply" beside **Copy**; it says that reply once, whatever **Speak
  replies aloud** says, and a second click (**Stop speaking**) stops it.
- **The dictate mic in the prompt field** - aria-label "Dictate with the
  microphone"; records up to 15 s, sends the clip to the ear and appends the
  transcript to the draft without sending it.
- **The voice-to-voice session button** beside the prompt field ("Start
  voice-to-voice session") - the whole loop: listen, ear, the active thread,
  the reply spoken, listen again; a level spike during the reply (barge-in)
  stops it and listens again. It needs the ear running and a thread open.
- The sidebar **VOICE** panel (always shown above Backlog) with the service
  status, the mouth and the mic toggle.

The user page for all of it is [Testing the voice](voice-testing.md);
[Voice for River Pilot](voice-for-river-pilot.md) describes the service, the
Settings page and the mouth.

### What the release build was checked for (wave 8)

The wave-8 checks on this exe are bench notes kept outside this repository (in
the nest's `voice\bench\`): `W8-RELEASE-AUDIT.md`, `W8-RELEASE-GATES.md`,
`W8-RELEASE-COPY.md`, `W8-RELEASE-SMOKE-SCRIPT.md`,
`W8-RELEASE-VOICE-ROUNDTRIP.md`, `W8-RELEASE-LAUNCHER.md`,
`W8-RELEASE-INSTALLER.md`, and `W8-RELEASE-LIVE-UI.md`. What they establish
about the exe as built at `c98cb3d`:

- **It embeds the frontend (`W8-RELEASE-AUDIT.md`).** The exe contains the
  full `apps/desktop/dist` of 21:49:03 (265 files, 12,028,933 B): 264 of the
  265 files decode byte-for-byte to the same sha256 as the dist (`index.html`
  is Tauri's compile-time serialization of the same document), all 265 asset
  keys are in the exe's asset map, and all 265 compressed blobs are in its
  bytes. The assets are brotli-compressed inside the exe, so a plain text
  search of the exe finds none of the UI strings - after decoding the
  embedded `assets/mount-CngZnALd.js`, the wave-6/7 strings are all there:
  `Test the voice`, `Voice settings`, `Speak this reply`,
  `voice-session-button`, `Dictate with the microphone`,
  `Start voice-to-voice session`, `voice-session-error`, `What is spoken`,
  `Play the test phrase`, `Test the microphone`, `Voice ready` (and the
  minified code of `speakNow` / `sayWaitMs` / `suppressAutoSpeak`).
- **It is a custom-protocol build (`W8-RELEASE-AUDIT.md`).** The complete
  265-asset map exists only when `tauri/custom-protocol` was compiled in (the
  embed branch). `127.0.0.1:1420` occurs in the exe three times, all of them
  inert compile-time config data (the embedded `devCsp` string and `dev_url`
  value); nothing in the exe needs a dev server.
- **It matches the tree (`W8-RELEASE-GATES.md`).** A fresh `vite build` from
  the clean tree at `c98cb3d` reproduces `apps/desktop/dist` byte-for-byte
  (265/265 files, same manifest sha256, twice); the exe was linked four
  minutes after that dist; `tsc --noEmit` exits 0 and
  `cargo test -p river-pilot-voice` passes 42/42.
- **The window shows it (`W8-RELEASE-SMOKE-SCRIPT.md`).** The smoke script
  starts an isolated instance of the exe and reads the DOM over CDP: sidebar
  VOICE panel reads **Voice ready** with a voice service answering (and
  **Voice offline** when the URL does not answer), the **Voice settings**
  button opens Settings -> Voice, and the bench is there - **Test the
  voice**, **Speaker test**, **Microphone test**, the six-box diagram
  (`mic, vad, ear, thread, mouth, speaker`; six `[data-stage]` boxes) and
  **What is spoken**. Four runs (owner's service read-only on 7891, its own
  voice-serve on 7894 with `-WithVoice`, an offline URL on 7896, and the
  default URL reusing a voice-serve already on 7892): 9, 10, 9 and 9 PASS,
  0 FAIL, exit 0. This is a presence check only: it does not press Play or
  Test and requests no audio.
- **The voice pieces run in it (`W8-RELEASE-VOICE-ROUNDTRIP.md`).** In an
  isolated profile with its own voice-serve on 7893 (Piper,
  en_US-ljspeech-medium) and the owner's ear on 7895 read-only: **Play the
  test phrase** moved the voice service's request count 0 -> 1 and the card
  read `Played: 2.8 s · mouth piper · voice en_US-ljspeech-medium · round
  trip 285 ms`; **Test the microphone** (with a fake media device) moved the
  level meter (max 24 %, 40 of 125 non-zero samples) and ended
  `Speech detected (peak 24 %)` / `Recorded 6.0 s.` / `Vosk heard nothing in
  that clip.`; both composer controls were in a thread - the dictate mic
  (`aria-label="Dictate with the microphone"`) and
  `.voice-session-button` (`Start voice-to-voice session`). Not observed in
  that run: the **Speak this reply** button - the isolated profile had no
  provider, so no assistant reply rendered; `W8-RELEASE-LIVE-UI.md` saw two
  of them in a transcript in a profile with a signed-in account.
- **The live window shows the bench (`W8-RELEASE-LIVE-UI.md`).** Over CDP on
  its own isolated instance (port 9223, its own voice-serve on 7892, the ear
  on 7895 read-only): the sidebar VOICE panel reads `Voice ready` /
  `Galion One` / `piper · en_US-ljspeech-medium`; clicking **Voice settings**
  opens Settings -> Voice with `.voice-bench` - title **Test the voice**,
  `svg[aria-label="Voice flow"]` with six `g[data-stage]` boxes (`mic, vad,
  ear, thread, mouth, speaker`), the **Speaker test** card (Test phrase
  `Hi. I'm here. This is my voice.`, three presets, Play button
  `aria-label="Play the test phrase"`), the **Microphone test** card
  (`aria-label="Test the microphone"`), the service line
  `Voice service ready · version 0.1.0 · mouth piper` and the **What is
  spoken** details with its six lines. The same window showed the composer's
  `Start voice-to-voice session` and `Dictate with the microphone` buttons
  and two `Speak this reply` buttons in a transcript. The bench fits a
  1440×920 viewport without horizontal clipping. That fresh profile went
  through the River sign-in on first launch and loaded the account's threads.
  The report also records a hazard: the default CDP port (9223) and voice
  URLs collided across wave-8 jobs.
- **The launcher works as designed (`W8-RELEASE-LAUNCHER.md`).** The nest's
  launcher parses on both Windows PowerShell 5.1 and pwsh 7; `-Status` is
  read-only and reports release-target processes, the installed app's state
  and `GET /health` on 7891, 7895 and 7881; `-TestInstance` starts a scratch
  profile on CDP 9224 and `-StopTest` stops only its recorded PIDs (three
  launch/stop cycles on both engines: test PIDs gone, the 15 pre-existing
  release-target processes - the owner's 5 among them - untouched, installed
  app 5 before / 5 after); a second `-TestInstance` while one is alive is
  refused. `-Stop`
  was exercised only on its refusal branch (empty path set: nothing stopped);
  the default no-switch launch was not run (same environment block as the
  one-off script the owner already uses).
- **The copy is the same bytes (`W8-RELEASE-COPY.md`).**
  `<nest>\voice\release\river-pilot.exe` has the sha256 above and the same
  size and mtime as the built exe; `<nest>\voice\release\` holds the exe,
  `README.md` and `BUILD.md`.

Pending at the time of writing: the wave-8 review.

## The profile: launch it with its own data folders

The exe carries identifier **`ai.river.pilot`** - the same identifier as the
installed River Pilot. Without an environment block it uses the default
profile, which is the installed app's: binaries under `%LOCALAPPDATA%\River
Pilot`, data under `%LOCALAPPDATA%\river-pilot` (with `daemon.log`,
`daemon.pid` and `daemon.sock` under `state`) and config in
`%APPDATA%\river-pilot\config.toml`. It also registers the single-instance
listener and can hand off to, or be claimed by, an installed River Pilot that
is running. **Do not double-click the raw exe.** Launch it with its own data
and config folders, or through the nest launcher, which sets them for you.

| Variable | What it does for this build |
|---|---|
| `RIVER_PILOT_DATA_DIR` | **Isolates.** The data root for the window's webview profile, drafts, outbox and usage, and for the daemon's store. Setting it (or `RIVER_PILOT_CONFIG_DIR` / `RIVER_PILOT_HOME` / `RIVER_PILOT_HUB_COMMAND`) also leaves the single-instance plugin out (`explicit_profile_opt_out` in `apps/desktop/src-tauri/src/app.rs`; [Building River Pilot](building.md): "`RIVER_PILOT_DATA_DIR` bypasses the ordinary single-instance window handoff and keeps the webview, drafts, and outbox separate") |
| `RIVER_PILOT_CONFIG_DIR` | **Isolates.** `config.toml` (and `hosts.toml`) are read and written here instead of the platform config folder |
| `RIVER_PILOT_DAEMON_DIR` | Where the daemon launcher looks for separately built daemon binaries (`crates/daemon/src/install.rs`); no effect on the window's own store at run time |
| `TEMP`, `TMP` | The temp folder for this process tree |
| `LOCALAPPDATA` | The daemon's data root (`%LOCALAPPDATA%\river-pilot`) and state (`%LOCALAPPDATA%\river-pilot\state`) for this process tree |
| `APPDATA` | The config folder (`%APPDATA%\river-pilot`) for this process tree |

Point all of them at one scratch folder, then start the exe from that shell:

```powershell
$run = '<scratch>\release-run'    # every writable location of this run
$env:RIVER_PILOT_DATA_DIR   = "$run\data"
$env:RIVER_PILOT_CONFIG_DIR = "$run\config"
$env:RIVER_PILOT_DAEMON_DIR = "$run\daemon"
$env:TEMP = "$run\tmp"; $env:TMP = "$run\tmp"
$env:LOCALAPPDATA = "$run\localappdata"
$env:APPDATA      = "$run\appdata"

$exe = '<nest>\voice\release\river-pilot.exe'    # wherever you put the copy
Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe)
```

A profile folder that already holds a sign-in keeps it: the River sign-in and
every other device-local setting live inside `RIVER_PILOT_DATA_DIR`, so keep
one profile folder per sign-in and do not start two windows on the same one
at once. A fresh profile is not blank either: in the wave-8 live-UI run the
first launch of the exe went through the River sign-in (it started the
default browser under the redirected `APPDATA` and wrote `sign-ins` into the
profile's data folder) and then loaded the account's threads.

In the nest that built this exe, `<nest>\voice\start-river-pilot-release.ps1`
is the launcher: with no switch it sets the environment block above for the
profile the owner is using and starts the exe. It also takes `-Status`
(read-only: release-target processes with window titles, the installed app's
state, `GET /health` on 7891, 7895 and 7881), `-Stop` (stops only
`river-pilot.exe` processes whose executable path is under the release-target
folder - never the installed app, and refuses when none match),
`-TestInstance` (starts a scratch profile with CDP port 9224 and records its
PIDs), `-StopTest` (stops only those recorded PIDs) and `-Exe <path>` to point
at another copy, for example the stable one in `<nest>\voice\release\`. Its
default `-Exe` is the build output path in the nest; the stable copy is
byte-identical. `-Stop` is path-scoped to that build output folder, so run it
only when no other release-target window is open. `<nest>\voice\release-smoke.ps1`
is the smoke test built on the same idea: it starts its own isolated instance
and reads the window over CDP.

## The voice service

The exe is only the client. The voice parts work when a loopback voice
service answers:

- **Voice service** `voice-serve` on `http://127.0.0.1:7891` - the mouth.
  Start it with `cargo run --release -p river-pilot-voice --bin voice-serve`
  in the fork (see [Voice for River Pilot](voice-for-river-pilot.md) for the
  Piper variables) or with the nest's `start-voice-serve.ps1`.
- **Ear** on `http://127.0.0.1:7895` - the Vosk sidecar the microphone test,
  the dictate mic and the voice-to-voice session send their clips to. It
  lives in the nest (`voice\start-hear.ps1`), not in this repository.

Without them the app still runs: the sidebar panel reads **Voice offline**,
the Settings page says the service did not answer, and the microphone test
still measures the level (only transcription needs the ear).

## Limits

- **Not code-signed.** Windows SmartScreen may warn on first start.
- **No installer in the release folder.** Built with `--no-bundle`, so the
  release folder holds a bare exe and no NSIS or WiX bundle. A wave-8 try did
  produce one NSIS installer in scratch (`W8-RELEASE-INSTALLER.md`: 28.98
  MiB, `0.0.0-dev`, unsigned) by bundling a copy of this exe with
  `tauri bundle --bundles nsis`; it installs per-user to
  `%LOCALAPPDATA%\River Pilot` under the same `ai.river.pilot` identity and
  uninstall key as the installed app, so **do not run it on a machine that
  has the installed River Pilot** - the bare exe with its own profile is the
  safe way to run this build. WiX/MSI was not tried.
- **Same identifier as the installed River Pilot** (`ai.river.pilot`): no
  separate app identity, no separate Start menu entry, and the raw exe
  double-clicked lands on the installed app's profile - see "The profile".
- **The exe is big** - about 113 MB - and the target folder it comes from is
  build output (3.34 GB), not something to commit.
- `version` in `tauri.conf.json` is `0.0.0-dev`; this is a branch build, not a
  release of River Pilot.
