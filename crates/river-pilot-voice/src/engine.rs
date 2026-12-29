//! The engine behind the service: clause split -> warm Piper session ->
//! 24 kHz mono WAV, or (opt-in, `VOICE_MOUTH=chatterbox`) one whole-utterance
//! request to the local Chatterbox sidecar. One speech call at a time (a
//! `Mutex` around the engine).

use crate::chatterbox::{self, ChatterboxConfig};
use crate::clause::{prepare_text, split_clauses};
use crate::piper::{PiperConfig, PiperSession};
use crate::wav::{read_wav, resample_linear, wav_bytes};
use crate::{MAX_TEXT_CHARS, OUT_SAMPLE_RATE, VERSION};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

/// Silence inserted between clauses in the returned WAV, ms.
pub const CLAUSE_GAP_MS: u32 = 40;

/// Which mouth the service speaks with (`VOICE_MOUTH`, default `piper`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mouth {
    /// The default: warm Piper on the CPU.
    Piper,
    /// Opt-in: the local Chatterbox clone sidecar over loopback HTTP.
    Chatterbox,
}

impl Mouth {
    /// Read `VOICE_MOUTH`: unset or `piper` -> [`Mouth::Piper`], `chatterbox`
    /// -> [`Mouth::Chatterbox`]; anything else is an error.
    pub fn from_env() -> Result<Self, String> {
        Self::parse(std::env::var("VOICE_MOUTH").ok().as_deref())
    }

    /// Parse the `VOICE_MOUTH` value (trimmed, case-insensitive).
    pub fn parse(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") | Some("piper") => Ok(Mouth::Piper),
            Some("chatterbox") => Ok(Mouth::Chatterbox),
            Some(other) => Err(format!(
                "VOICE_MOUTH must be \"piper\" or \"chatterbox\" (got {other:?})"
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Mouth::Piper => "piper",
            Mouth::Chatterbox => "chatterbox",
        }
    }
}

/// Why a `/say` call did not produce audio.
#[derive(Debug)]
pub enum SayError {
    /// No speakable text after cleaning.
    Empty,
    /// Text is longer than [`MAX_TEXT_CHARS`].
    TooLong,
    /// The mouth failed; the message is safe to log (no secrets on this path).
    Engine(String),
}

/// What one `/say` call produced.
#[derive(Debug, Clone)]
pub struct SayOut {
    pub wav: Vec<u8>,
    pub clauses: usize,
    pub samples: usize,
    pub sample_rate: u32,
    pub total_ms: u32,
    /// The moment the first sample was ready (first clause's first byte).
    pub first_audio_ms: u32,
}

enum Backend {
    Piper {
        cfg: PiperConfig,
        session: Option<Box<PiperSession>>,
    },
    Chatterbox(ChatterboxConfig),
}

/// The service's state.
pub struct Engine {
    backend: Backend,
    started: Instant,
    pub requests: u64,
    /// Microphone mute flag. Muted is the safe default. An atomic so `/health`
    /// can report it while a `/say` holds the engine lock.
    mic_muted: Arc<AtomicBool>,
}

impl Engine {
    /// The Piper engine (the default mouth).
    pub fn new(cfg: PiperConfig) -> Self {
        Self {
            backend: Backend::Piper { cfg, session: None },
            started: Instant::now(),
            requests: 0,
            mic_muted: Arc::new(AtomicBool::new(true)),
        }
    }

    /// The opt-in chatterbox engine: every `/say` text is posted to the
    /// sidecar at `cfg`.
    pub fn new_chatterbox(cfg: ChatterboxConfig) -> Self {
        Self {
            backend: Backend::Chatterbox(cfg),
            started: Instant::now(),
            requests: 0,
            mic_muted: Arc::new(AtomicBool::new(true)),
        }
    }

    /// The mic flag, shared so it can be read without the engine lock.
    pub fn mic_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.mic_muted)
    }

    /// Whether the microphone is muted (true at startup).
    pub fn mic_muted(&self) -> bool {
        self.mic_muted.load(Ordering::Relaxed)
    }

    /// Set the microphone mute state.
    pub fn set_mic_muted(&mut self, muted: bool) {
        self.mic_muted.store(muted, Ordering::Relaxed);
    }

    /// `"muted"` or `"open"` for `/health` and `/mic`.
    pub fn mic_label(&self) -> &'static str {
        mic_label(self.mic_muted())
    }

    pub fn mouth(&self) -> Mouth {
        match self.backend {
            Backend::Piper { .. } => Mouth::Piper,
            Backend::Chatterbox(_) => Mouth::Chatterbox,
        }
    }

    pub fn voice_name(&self) -> String {
        match &self.backend {
            Backend::Piper { cfg, .. } => cfg.voice_name(),
            Backend::Chatterbox(_) => "chatterbox".to_string(),
        }
    }

    pub fn piper_cfg(&self) -> Option<&PiperConfig> {
        match &self.backend {
            Backend::Piper { cfg, .. } => Some(cfg),
            Backend::Chatterbox(_) => None,
        }
    }

    /// Start the Piper child early so the first `/say` does not pay the model
    /// load. The chatterbox mouth has no child to warm: its sidecar is owned
    /// outside this crate.
    pub fn warm(&mut self) -> Result<(), String> {
        match &mut self.backend {
            Backend::Piper { cfg, session } => {
                if session.is_some() {
                    return Ok(());
                }
                let s = PiperSession::spawn(cfg)?;
                *session = Some(Box::new(s));
                Ok(())
            }
            Backend::Chatterbox(_) => Ok(()),
        }
    }

    /// Whether a live Piper child is present (spawns one if needed).
    fn ensure_session<'a>(
        cfg: &PiperConfig,
        session: &'a mut Option<Box<PiperSession>>,
    ) -> Result<&'a mut PiperSession, String> {
        let alive = match session.as_mut() {
            Some(s) => s.is_alive(),
            None => false,
        };
        if !alive {
            *session = None;
            let s = PiperSession::spawn(cfg)?;
            *session = Some(Box::new(s));
        }
        session
            .as_deref_mut()
            .ok_or_else(|| "no piper session".to_string())
    }

    /// Synthesize `text` with the configured mouth.
    pub fn say(&mut self, text: &str) -> Result<SayOut, SayError> {
        let cleaned = prepare_text(text);
        if cleaned.trim().is_empty() {
            return Err(SayError::Empty);
        }
        if text.chars().count() > MAX_TEXT_CHARS {
            return Err(SayError::TooLong);
        }
        let out = match &mut self.backend {
            Backend::Piper { cfg, session } => Self::say_piper(cfg, session, &cleaned)?,
            Backend::Chatterbox(cfg) => Self::say_chatterbox(cfg, &cleaned)?,
        };
        self.requests += 1;
        Ok(out)
    }

    /// Split into clauses and synthesize every one through the warm child.
    fn say_piper(
        cfg: &PiperConfig,
        session: &mut Option<Box<PiperSession>>,
        cleaned: &str,
    ) -> Result<SayOut, SayError> {
        let clauses = split_clauses(cleaned);
        if clauses.is_empty() {
            return Err(SayError::Empty);
        }
        let clause_count = clauses.len();
        let started = Instant::now();
        let mut out_pcm: Vec<i16> = Vec::new();
        let mut first_audio_ms: Option<u32> = None;
        let engine_rate;

        {
            let sess = Self::ensure_session(cfg, session).map_err(SayError::Engine)?;
            engine_rate = sess.sample_rate;
            for (i, clause) in clauses.iter().enumerate() {
                let res = sess.speak(clause);
                let out = match res {
                    Ok(o) => o,
                    Err(e) => {
                        *session = None;
                        return Err(SayError::Engine(e));
                    }
                };
                if first_audio_ms.is_none() {
                    first_audio_ms = Some(out.first_byte_ms);
                }
                let scaled = resample_linear(&out.pcm, engine_rate, OUT_SAMPLE_RATE);
                out_pcm.extend_from_slice(&scaled);
                if i + 1 < clause_count {
                    let gap = (OUT_SAMPLE_RATE as u64 * CLAUSE_GAP_MS as u64 / 1000) as usize;
                    out_pcm.resize(out_pcm.len() + gap, 0);
                }
            }
        }

        let total_ms = started.elapsed().as_millis() as u32;
        let samples = out_pcm.len();
        let wav = wav_bytes(&out_pcm, OUT_SAMPLE_RATE);
        Ok(SayOut {
            wav,
            clauses: clause_count,
            samples,
            sample_rate: OUT_SAMPLE_RATE,
            total_ms,
            first_audio_ms: first_audio_ms.unwrap_or(total_ms),
        })
    }

    /// Post the whole cleaned text to the chatterbox sidecar. The sidecar's
    /// text cap (600 characters) equals this service's [`MAX_TEXT_CHARS`], and
    /// cleaning never lengthens text, so one `/say` is always one request; the
    /// sidecar's WAV (24 kHz mono s16le, canonical RIFF) is returned as is.
    fn say_chatterbox(cfg: &ChatterboxConfig, cleaned: &str) -> Result<SayOut, SayError> {
        let chars = cleaned.chars().count();
        if chars > chatterbox::MAX_TEXT_CHARS {
            return Err(SayError::Engine(format!(
                "chatterbox accepts at most {} characters; got {chars}",
                chatterbox::MAX_TEXT_CHARS
            )));
        }
        let started = Instant::now();
        let wav = chatterbox::say(&cfg.target, cleaned).map_err(SayError::Engine)?;
        let total_ms = started.elapsed().as_millis() as u32;
        let (rate, pcm) = read_wav(&wav).ok_or_else(|| {
            SayError::Engine(
                "chatterbox returned a WAV that is not canonical RIFF/WAVE s16le".to_string(),
            )
        })?;
        if rate != OUT_SAMPLE_RATE {
            return Err(SayError::Engine(format!(
                "chatterbox returned {rate} Hz audio; expected {OUT_SAMPLE_RATE} Hz mono s16le"
            )));
        }
        Ok(SayOut {
            wav,
            clauses: 1,
            samples: pcm.len(),
            sample_rate: OUT_SAMPLE_RATE,
            total_ms,
            // Whole-utterance synthesis: no audio exists before the answer ends.
            first_audio_ms: total_ms,
        })
    }

    /// `/health` body. Never includes paths or anything secret.
    pub fn health_json(&self, state: &str) -> String {
        format!(
            "{{\"ok\":true,\"service\":\"river-pilot-voice\",\"version\":\"{}\",\"state\":\"{}\",\"mouth\":\"{}\",\"mic\":\"{}\",\"voice\":\"{}\",\"sample_rate\":{},\"requests\":{},\"uptime_s\":{}}}",
            VERSION,
            state,
            self.mouth().as_str(),
            self.mic_label(),
            self.voice_name(),
            OUT_SAMPLE_RATE,
            self.requests,
            self.started.elapsed().as_secs()
        )
    }
}

/// `"muted"` or `"open"`.
pub fn mic_label(muted: bool) -> &'static str {
    if muted {
        "muted"
    } else {
        "open"
    }
}

/// Read `audio.sample_rate` out of the model config at launch (for `/health`).
pub fn engine_sample_rate(cfg: &PiperConfig) -> u32 {
    std::fs::read_to_string(&cfg.config)
        .ok()
        .and_then(|t| crate::piper::sample_rate_in(&t))
        .unwrap_or(22_050)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatterbox::test_support::{answer, fake_sidecar};
    use std::time::Duration;

    fn piper_cfg() -> PiperConfig {
        PiperConfig {
            exe: "x".into(),
            model: "y".into(),
            config: "z".into(),
            noise_scale: "0.667".into(),
            noise_w: "0.8".into(),
            length_scale: "1.0".into(),
            sentence_silence: "0".into(),
        }
    }

    fn chatterbox_engine(url: String) -> Engine {
        Engine::new_chatterbox(ChatterboxConfig::new(url).unwrap())
    }

    fn body_of(req: &[u8]) -> &[u8] {
        let pos = req.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        &req[pos + 4..]
    }

    #[test]
    fn empty_text_is_refused_before_any_process() {
        let mut e = Engine::new(piper_cfg());
        assert!(matches!(e.say("   "), Err(SayError::Empty)));
        assert!(matches!(e.say("[laugh]"), Err(SayError::Empty)));
        let long = "a".repeat(MAX_TEXT_CHARS + 1);
        assert!(matches!(e.say(&long), Err(SayError::TooLong)));
    }

    #[test]
    fn chatterbox_empty_and_too_long_are_refused_without_a_request() {
        let mut e = chatterbox_engine("http://127.0.0.1:1/say".to_string());
        assert!(matches!(e.say("   "), Err(SayError::Empty)));
        assert!(matches!(e.say("[laugh]"), Err(SayError::Empty)));
        let long = "a".repeat(MAX_TEXT_CHARS + 1);
        assert!(matches!(e.say(&long), Err(SayError::TooLong)));
        assert_eq!(e.requests, 0);
    }

    #[test]
    fn voice_mouth_defaults_to_piper_and_rejects_unknown_values() {
        assert_eq!(Mouth::parse(None).unwrap(), Mouth::Piper);
        assert_eq!(Mouth::parse(Some("")).unwrap(), Mouth::Piper);
        assert_eq!(Mouth::parse(Some(" piper ")).unwrap(), Mouth::Piper);
        assert_eq!(Mouth::parse(Some("Chatterbox")).unwrap(), Mouth::Chatterbox);
        assert!(Mouth::parse(Some("espeak")).is_err());
        assert_eq!(Mouth::Piper.as_str(), "piper");
        assert_eq!(Mouth::Chatterbox.as_str(), "chatterbox");
    }

    #[test]
    fn health_reports_the_configured_mouth() {
        let piper = Engine::new(piper_cfg());
        let health = piper.health_json("ready");
        assert!(health.contains("\"mouth\":\"piper\""), "{health}");
        assert!(health.contains("\"voice\":\"y\""), "{health}");
        assert!(health.contains("\"mic\":\"muted\""), "{health}");

        let cb = chatterbox_engine("http://127.0.0.1:7886/say".to_string());
        let health = cb.health_json("ready");
        assert!(health.contains("\"mouth\":\"chatterbox\""), "{health}");
        assert!(health.contains("\"voice\":\"chatterbox\""), "{health}");
        assert!(health.contains("\"sample_rate\":24000"), "{health}");
    }

    #[test]
    fn mic_defaults_muted_and_health_reports_it() {
        let mut e = Engine::new(piper_cfg());
        assert!(e.mic_muted());
        assert_eq!(e.mic_label(), "muted");
        let h = e.health_json("ready");
        assert!(h.contains("\"mic\":\"muted\""), "{h}");
        e.set_mic_muted(false);
        assert!(!e.mic_muted());
        assert_eq!(e.mic_label(), "open");
        assert!(e.health_json("ready").contains("\"mic\":\"open\""));
        e.set_mic_muted(true);
        assert!(e.mic_muted());
        assert!(e.health_json("ready").contains("\"mic\":\"muted\""));
    }

    #[test]
    fn chatterbox_say_returns_the_sidecar_wav() {
        let wav = wav_bytes(&[0i16, 100, -100, 32767], 24_000);
        let (url, rx) = fake_sidecar(answer(200, "OK", "audio/wav", &wav));
        let mut e = chatterbox_engine(url);
        let out = e.say("Hi [laugh] \"there\".").unwrap();
        assert_eq!(out.wav, wav);
        assert_eq!(out.sample_rate, OUT_SAMPLE_RATE);
        assert_eq!(out.clauses, 1);
        assert_eq!(out.samples, 4);
        assert_eq!(e.requests, 1);
        assert_eq!(e.mouth(), Mouth::Chatterbox);

        // Tags come off before the sidecar sees the text.
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(body_of(&req), br#"{"text":"Hi \"there\"."}"#);
    }

    #[test]
    fn chatterbox_busy_is_an_engine_error() {
        let conflict = br#"{"error":"one Chatterbox generation is already in progress"}"#;
        let (url, _rx) = fake_sidecar(answer(
            409,
            "Conflict",
            "application/json; charset=utf-8",
            conflict,
        ));
        let mut e = chatterbox_engine(url);
        match e.say("Hi.") {
            Err(SayError::Engine(msg)) => {
                assert!(msg.contains("409"), "{msg}");
                assert!(msg.contains("busy"), "{msg}");
            }
            other => panic!("expected SayError::Engine, got {other:?}"),
        }
        assert_eq!(e.requests, 0);
    }

    #[test]
    fn chatterbox_unreachable_is_an_engine_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let mut e = chatterbox_engine(format!("http://{addr}/say"));
        match e.say("Hi.") {
            Err(SayError::Engine(msg)) => {
                assert!(msg.contains("unreachable"), "{msg}");
            }
            other => panic!("expected SayError::Engine, got {other:?}"),
        }
        assert_eq!(e.requests, 0);
    }

    #[test]
    fn chatterbox_non_wav_200_is_an_engine_error() {
        let (url, _rx) = fake_sidecar(answer(200, "OK", "audio/wav", b"not a wav"));
        let mut e = chatterbox_engine(url);
        match e.say("Hi.") {
            Err(SayError::Engine(msg)) => assert!(msg.contains("WAV"), "{msg}"),
            other => panic!("expected SayError::Engine, got {other:?}"),
        }
    }
}
