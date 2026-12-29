//! Voice for River Pilot — a small loopback text-to-speech service.
//!
//! The default mouth is Piper (`en_US-ljspeech-medium`) on the CPU. An opt-in
//! second mouth (`VOICE_MOUTH=chatterbox`) posts the text to the local
//! Chatterbox clone sidecar over loopback HTTP (`VOICE_CHATTERBOX_URL`,
//! default `http://127.0.0.1:7886/say`). Nothing leaves this machine; the
//! server binds `127.0.0.1` only.
//!
//! Portions of this crate are adapted from Galion's own
//! `voice-stack/tts-piper-stream` crate (c) 2026 Galion Labs, Apache-2.0
//! (relicensed from MIT by its author for this fork) — see the header
//! of `clause.rs` and `piper.rs`.

pub mod chatterbox;
pub mod clause;
pub mod engine;
pub mod http;
pub mod json;
pub mod piper;
pub mod wav;

/// Crate version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Rate the service serves: 24 kHz mono, signed 16-bit PCM (matches Piper's
/// sibling mouths and the 24 kHz voice clock).
pub const OUT_SAMPLE_RATE: u32 = 24_000;

/// Longest text one `/say` call accepts, in characters.
pub const MAX_TEXT_CHARS: usize = 600;
