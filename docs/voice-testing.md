# Testing the voice

**Settings → Voice** has a **Test the voice** group for checking both ends of
the voice add-on before you use them in a thread: the speaker (does a phrase
come out as sound?) and the microphone (does the window hear you, and does the
local ear turn speech into text?). The same group draws the whole chain —
Mic → VAD → Ear → Thread → Mouth → Speaker — so you can see which stage is
live, and two buttons beside the prompt field carry the same pieces into a
thread: a dictate mic and a voice-to-voice session.

Everything the bench uses listens on `127.0.0.1` only: the voice service on
`http://127.0.0.1:7891` (the **Service URL** field) and the ear sidecar on
`http://127.0.0.1:7895`. A microphone clip goes only to the local ear over
loopback and is kept nowhere.

See [Importing a persona or a voice](voice-import.md).

## Speaker test (Settings → Voice → Test the voice → Speaker test)

The **Speaker test** card has a **Test phrase** text field, three preset
buttons that fill it (`Hi. I'm here.`, `The voice works. I can say any line you
type.`, `One, two, three, four, five. Testing the speaker.`), and a
**Play** button. The field opens with `Hi. I'm here. This is my voice.`

1. Type a phrase or pick a preset.
2. Press **Play**. The card posts `{"text":"…"}` to `POST /say` on the voice
   service; the service answers with a 24 kHz mono WAV and the window plays
   it. The button then reads **Stop**; press it to cut the sound. Only the
   phrase in the field is said — never a thread's replies, and nothing is
   saved.

When the WAV answers, the status line shows what came back:

`Played: <duration> s · mouth <mouth> · voice <voice> · round trip <n> ms`

— the WAV's length (from its byte count), the mouth and voice the page knows
(`piper · en_US-ljspeech-medium`, or `chatterbox · …` on the opt-in clone
mouth), and how long the whole `/say` round trip took in milliseconds. When
the voice service does not answer, the line reads `The voice service did not
answer on <url>.` A phrase over 600 characters is flagged and cannot be played
(the voice service refuses longer text).

## Microphone test

Press **Test the microphone** and speak. The test records up to 6 seconds from
this window's microphone (the button is disabled while it records; **Cancel**
stops early and says `Recording cancelled.`). While recording, a bar shows the
live input **level** (0–100 %) and the line reads `Listening… speak now`.

When the clip stops, the test shows a verdict from its peak level:

- **Speech detected (peak N %)** — the peak went above 5 % (0.05 of full scale)
- **Only silence or background noise (peak N %)** — it did not
- `Recorded N.N s.`

Then it says `Checking the ear…` and asks the ear. If the ear sidecar answers
`/health`, the clip is posted to `POST /hear` and the result reads **Vosk heard:
"…"** (or **Vosk heard nothing in that clip.**). If the ear is not running, the
card says so: `The ear is not running at http://127.0.0.1:7895 - start it with
voice\start-hear.ps1.` If the recording fails it says `Nothing was recorded.` On
an empty window with no microphone API at all it reads `This window cannot
record (no microphone access here).`

The card's own line reads: "Records up to 6 seconds from this window's
microphone, shows the input level, and asks the local ear what it heard. The
clip goes only to the local ear and is kept nowhere."

**With no ear, the microphone test still works as a level test.** It records,
shows the meter, and reports speech or silence; only the transcription (the
`Vosk heard` line) needs the ear.

### The ear

The ear is a small loopback HTTP sidecar around a local Vosk model:
`voice\hear\hear_server.py` in a separate voice nest folder, started by
`voice\start-hear.ps1` (both `<nest>\voice\...`; the fork keeps no machine
path baked in).

```powershell
# in the nest folder
powershell -NoProfile -ExecutionPolicy Bypass -File .\voice\start-hear.ps1
# check it, stop it
powershell -NoProfile -ExecutionPolicy Bypass -File .\voice\start-hear.ps1 -Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\voice\start-hear.ps1 -Stop
```

- It listens on `127.0.0.1:7895` by default and refuses a non-loopback address.
  Env `HEAR_ADDR` moves it (e.g. `127.0.0.1:7899`); `start-hear.ps1 -Port 7899`
  sets `HEAR_ADDR` for the process it starts. The launcher detaches the server
  and keeps its pid, log and stderr under `voice\out\hear` (`hear.out.log`,
  `hear.err.log`, `hear.pid`). `-Status` prints the pid, a TCP check and the
  `/health` JSON and exits 0 only when health is `ok`; `-Stop` stops only the
  recorded pid. A second start while it runs says `already running pid N - use
  -Stop first`. Env `HEAR_LOG`, `VOSK_DIR` and `MODEL_DIR` override the log
  file and the Vosk library/model paths.
- `GET /health` answers
  `{"ok":true,"service":"river-pilot-hear","state":"ready","model":"vosk-model-small-en-us-0.15","requests":N,"uptime_s":S}`.
  While the model loads it answers 200 with `"ok":false,"state":"warming"`;
  if the model fails to load, 503 with `"state":"error"` and an `"error"`.
  In the nest's measurement the model loaded in about 0.27 s.
- `POST /hear` takes a WAV body (any PCM16 rate and channel count; it is
  downmixed to mono and resampled to 16 kHz; at most 8 MiB) and answers
  `{"ok":true,"text":"…","ms":N}` (`text` is empty when Vosk heard no
  words). Errors: `400 bad_wav` for an empty body or one that is not a
  readable WAV, `400 bad_request` for a bad `Content-Length`, `411
  length_required` without one, `413 too_large` over 8 MiB, `503 warming`
  before the model is ready or `503 model_error` if it failed to load.
- It answers CORS only for the desktop app's origins (`http://127.0.0.1:1420`,
  `http://tauri.localhost`, `http://localhost:1420`), so the window can call it
  directly: the page sends `POST /hear` cross-origin after an `OPTIONS`
  preflight (204). Audio stays in memory: nothing is written to disk.
- In our measurement a 1.22 s Piper clip took 424 ms (a 1.24 s clip
  442 ms; 2 s of silence 229 ms) — about a third of real time on this CPU.

**Pointing the app at another URL is device-local.** The app reads the ear's
address from its device-local voice settings: `hearUrl`, default
`http://127.0.0.1:7895`, stored only in this window's `localStorage`
(`riverPilot.voice.v1`). A non-loopback value is ignored and the default is
used. Settings → Voice has no field for the ear URL in this wave; to use
another loopback port, set `hearUrl` in that stored settings object on this
device (or start the ear on 7895).

## The diagram

The **Voice flow** diagram at the top of the bench draws the chain as six boxes
with arrows, each with a status dot (green = live, red = off, grey = not known
yet):

`Mic → VAD → Ear → Thread → Mouth → Speaker`

| Box | Caption | What it stands for | Its dot |
|---|---|---|---|
| **Mic** | microphone | the window's microphone | green with a ready microphone; red when there is none or permission was denied; grey when the page does not know |
| **VAD** | level / end of speech | the level meter and the quiet rule that say when you stopped talking | follows the Mic dot |
| **Ear** | Vosk → text | the loopback ear sidecar that turns a clip into words | green when the ear's `/health` answers `ok` (polled every 5 s); red when it does not answer; grey before the first answer |
| **Thread** | River Pilot replies | the active thread that receives a dictation and answers | always green |
| **Mouth** | `Piper` or `Chatterbox` (the `voice` label under it), or `off — no voice service` | the text-to-speech voice | green when the voice service is ready; red when it is offline |
| **Speaker** | plays the WAV | the window's audio output | follows the Mouth dot |

In this wave the Settings page passes the microphone state as unknown (the mic
test card reports its own permission), so the Mic and VAD dots stay grey; the
Ear and Mouth dots follow the two services' health polls.

A legend under the boxes reads the chain in one sentence: "In a voice session
the mic hears you, the ear turns speech into text, the thread answers, the
mouth speaks the reply." A hint line under the test cards names the ear it
polls: `Ear on http://127.0.0.1:7895 - start it with voice\start-hear.ps1.`

## The speaker button after a reply

Every finished assistant reply carries a small speaker button in its action
row, beside **Copy** (aria-label **Speak this reply**). Click it and that
reply is spoken once through the voice service: the text is prepared like any
spoken reply (whitespace flattened, cut to 600 characters at a sentence end,
`[tags]` stripped) and posted to `/say`. It ignores the **Speak replies
aloud** checkbox (and the mic mute flag) — only a loopback voice service is
needed. While it plays, the button is highlighted and reads **Stop speaking**;
click it again to stop. Starting another reply's button stops the one that was
playing.

Two small print facts: if the voice service is offline or the URL is not
loopback, the click does nothing; and the app stops any speech when a Voice
setting changes while the auto-speak conditions are not met (autoSpeak off or
mic muted), so changing a Voice setting with **Speak replies aloud** off cuts a
reply started from this button.

## The microphone button in the prompt field

Beside the prompt field, in the composer's footer row before **Send** (next to
the paperclip button), there is a small microphone button, aria-label **Dictate
with the microphone** (tooltip: *Dictate: your speech becomes text in the
prompt*). Click it to start recording, speak, and click it again to stop; on
its own it stops after 15 seconds. While it records, its status line reads
**Listening…** with a small live level bar; when the clip is sent to the ear it
reads **Hearing…**. The button stays lit while it records.

When the clip stops it goes to the ear (`POST /hear`), and the transcript is
**appended to the prompt draft — not sent**: one space joins it to what was
already typed. You can edit it and press Send yourself. Two hints can appear in
its place: `No microphone here.` when this window has no microphone API, and
`The ear is not running - start it with voice\start-hear.ps1.` when the ear
does not answer (nothing is added to the draft then). Transcription needs the
ear running; with no ear nothing is dictated.

## Start voice-to-voice session

The session button sits in the composer's footer row, at the left, with the
dictate mic and **Send** at the right (aria-label **Start voice-to-voice
session** / **Stop voice-to-voice session**, with `aria-pressed` while it is
live; a small pill on it reads `Listening… (stop)`, `Hearing…`, `Thinking…` or
`Speaking…`). It runs a hands-free conversation with the chat that has focus:

1. **Start** — press the button. The session un-mutes the mic flag (`muted:
   false` in the device-local voice store — a session listens, so the mic is
   not muted while it runs) and starts listening. The button shows
   `Listening… (stop)` and is pressed. **Speak replies aloud** (`autoSpeak`) is
   left as you set it: the session speaks each reply itself with `speakNow`,
   which ignores that checkbox.
2. **Listening** — the window records from the microphone and watches the
   level. A level above 5 % (0.05 of full scale) marks speech.
3. **End of speech** — once speech has started, 700 ms below 2 % (0.02) ends
   your turn and finishes the clip. A clip longer than 30 s, or an empty one,
   is dropped and the session listens again.
4. **Hearing** — the clip is posted to the ear (`POST /hear`). An empty
   transcript goes straight back to listening.
5. **Thinking** — the transcript is sent as a user message into the focused
   chat's thread (the same outbox path the composer's Send uses; it does not
   read or clear the draft). The session waits up to 180 s for the next
   finished assistant reply in that thread; if the send is refused, the
   session ends. With no chat wired to the session it only dictates: it sends
   and listens again without waiting for a reply.
6. **Speaking** — the reply is spoken aloud through the voice service. The
   session keeps a microphone open for barge-in: a level above 8 % (0.08)
   while it speaks stops the reply at once, and the session goes back to
   listening. (It also stops waiting after 600 s.)
7. When the reply finishes, the session goes back to **Listening** for the
   next turn.

Press the button again (now **Stop voice-to-voice session**) to stop at any
point: it cancels the recording, drops any barge-in microphone, stops the
speech, and the button returns to **Start voice-to-voice session**. The
session also stops by itself and returns to Start when the microphone never
reports a level (no microphone or permission refused) or the ear's `/health`
does not answer at the start, or the ear or the send fails mid-turn; the
button shows no error text for that. It needs the ear sidecar running, a
microphone, and a chat with focus. The hint under the button reads: "Talk,
pause; the ear writes it, the thread answers, the voice reads the reply."

## Troubleshooting

| What you see | What it means | What to do |
|---|---|---|
| **Voice offline** in the sidebar VOICE panel, `Voice service offline` on Settings → Voice | the voice service is not answering on `http://127.0.0.1:7891` (or the Service URL you saved) | start `voice-serve` (`cargo run --release -p river-pilot-voice --bin voice-serve`; it binds `127.0.0.1:7891`), check with `voice-cli health` |
| The speaker test says `The voice service did not answer on …` | same as above — `/say` got no answer | start the voice service; check the **Service URL** field is loopback |
| `The ear is not running at …` or no `Vosk heard:` line in the mic test | the ear sidecar is not answering on the ear URL (`http://127.0.0.1:7895` by default) | start it: `<nest>\voice\start-hear.ps1`; check with `-Status` (health must show `"state":"ready"`) |
| The window asks for microphone permission | the first recording in the window; or access was denied | allow microphone access for the River Pilot window; after a denial the mic test shows `Nothing was recorded.`. `This window cannot record (no microphone access here).` means the window has no microphone API |
| A non-loopback URL | the Service URL field only takes a loopback address (`http://localhost`, `http://127.x.x.x`, `http://[::1]`, any port, no path) | use a loopback address; a bad value is flagged and the saved URL falls back to the last good one (default `http://127.0.0.1:7891`). A non-loopback `hearUrl` is ignored in favour of `http://127.0.0.1:7895`. The services themselves also refuse to bind a non-loopback address |

## Mouths

Warm Piper is the default mouth. The opt-in Chatterbox mouth is not tied to
one sidecar model: any local sidecar that speaks the same loopback HTTP
protocol works (the `/say` request and 24 kHz mono WAV answer described in
[Voice for River Pilot](voice-for-river-pilot.md)). One CPU-only option is
ResembleAI's [chatterbox-nano](https://huggingface.co/ResembleAI/chatterbox-nano)
(MIT, 110M parameters). It runs without a GPU, but it synthesises a whole
utterance at a time, so on a laptop CPU a short line can take from a few
seconds to tens of seconds.

## Credits

The ear is **Vosk** (Apache-2.0, Alpha Cephei) through `libvosk`, wrapped by
the nest's `voice\ear\ear.py`, which `hear_server.py` reuses. Its WAV decoding
uses soundfile/libsndfile and numpy, as the ear environment already has them.
