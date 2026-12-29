// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Galion Labs
//! Warm Piper mouth: one long-lived `piper --output_raw --json-input` child.
//!
//! Protocol, same as Galion's `voice-stack/tts-piper-stream` (Apache-2.0,
//! (c) 2026 Galion Labs; relicensed from MIT by its author for this fork):
//! one JSON line `{"text":"..."}` on stdin, raw s16le PCM on stdout, and a
//! `Real-time factor:` line on stderr marks the end of that clause.
//!
//! Adapted (simplified, thread-reader only) from that crate's `session.rs`,
//! `piper.rs` and `protocol.rs`.

use river_pilot_process::{Grouped, Leftovers, Owned};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{ChildStdin, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Where the Piper child lives and the spawn-time scales.
#[derive(Clone, Debug)]
pub struct PiperConfig {
    pub exe: PathBuf,
    pub model: PathBuf,
    pub config: PathBuf,
    pub noise_scale: String,
    pub noise_w: String,
    pub length_scale: String,
    pub sentence_silence: String,
}

impl PiperConfig {
    /// Read `VOICE_PIPER_EXE`, `VOICE_PIPER_MODEL`, `VOICE_PIPER_CONFIG` and the
    /// optional `VOICE_NOISE_SCALE` / `VOICE_NOISE_W` / `VOICE_LENGTH_SCALE`
    /// (defaults: the stock Piper scales `0.667` / `0.8` / `1.0`).
    ///
    /// Without `VOICE_PIPER_EXE`, `piper` / `piper.exe` is looked for beside
    /// this program and then on `PATH`. Without `VOICE_PIPER_MODEL`,
    /// `en_US-ljspeech-medium.onnx` is looked for beside this program (also in
    /// a `voices/`, `models/` or `var/voices/` folder there), then in the
    /// current folder.
    pub fn from_env() -> Result<Self, String> {
        let exe = match env_path("VOICE_PIPER_EXE") {
            Some(p) => p,
            None => find_exe().ok_or_else(|| {
                "piper exe not found: set VOICE_PIPER_EXE, put piper beside this program, or add it to PATH".to_string()
            })?,
        };
        let model = match env_path("VOICE_PIPER_MODEL") {
            Some(p) => p,
            None => find_model().ok_or_else(|| {
                "piper voice model not found: set VOICE_PIPER_MODEL to en_US-ljspeech-medium.onnx".to_string()
            })?,
        };
        let config = env_path("VOICE_PIPER_CONFIG")
            .unwrap_or_else(|| PathBuf::from(format!("{}.json", model.display())));
        for (name, p) in [("exe", &exe), ("model", &model), ("config", &config)] {
            if !p.is_file() {
                return Err(format!("piper {name} not found: {}", p.display()));
            }
        }
        Ok(Self {
            exe,
            model,
            config,
            noise_scale: env_str("VOICE_NOISE_SCALE", "0.667"),
            noise_w: env_str("VOICE_NOISE_W", "0.8"),
            length_scale: env_str("VOICE_LENGTH_SCALE", "1.0"),
            sentence_silence: "0".to_string(),
        })
    }

    pub fn voice_name(&self) -> String {
        self.model
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("piper")
            .to_string()
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    env_str_opt(key).map(PathBuf::from)
}

/// Folder this program sits in.
fn here() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

/// The Piper CLI: beside this program first, then on `PATH`.
fn find_exe() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["piper.exe"]
    } else {
        &["piper"]
    };
    if let Some(dir) = here() {
        for n in names {
            let p = dir.join(n);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(path) = std::env::var("PATH") {
        for d in std::env::split_paths(&path) {
            for n in names {
                let p = d.join(n);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// The voice model: beside this program (or a voices/ models/ var/voices/
/// folder there), then in the current folder.
fn find_model() -> Option<PathBuf> {
    const NAME: &str = "en_US-ljspeech-medium.onnx";
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(dir) = here() {
        roots.push(dir);
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }
    for root in roots {
        for rel in ["", "voices", "models", "var/voices"] {
            let p = if rel.is_empty() {
                root.join(NAME)
            } else {
                root.join(rel).join(NAME)
            };
            let cfg = PathBuf::from(format!("{}.json", p.display()));
            if p.is_file() && cfg.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn env_str(key: &str, default: &str) -> String {
    env_str_opt(key).unwrap_or_else(|| default.to_string())
}

fn env_str_opt(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// One clause's result.
#[derive(Clone, Debug)]
pub struct ClauseOut {
    /// Raw s16le samples at the engine rate (22050 Hz for the stock voice).
    pub pcm: Vec<i16>,
    /// Submit -> first PCM byte, ms.
    pub first_byte_ms: u32,
    /// Submit -> last PCM byte of this clause, ms.
    pub done_ms: u32,
    /// Piper's own `Real-time factor:` value, if it printed one.
    pub rtf_factor: Option<f32>,
    pub infer_s: Option<f32>,
    pub audio_s: Option<f32>,
}

/// A warm Piper child. Drop kills it. A dead child is respawned by the caller.
pub struct PiperSession {
    child: Owned,
    stdin: Option<ChildStdin>,
    out_rx: Receiver<Vec<u8>>,
    err_rx: Receiver<String>,
    spawned_at: Instant,
    err_tail: String,
    joins: Vec<JoinHandle<()>>,
    /// Sample rate the model runs at, read from its `.onnx.json`.
    pub sample_rate: u32,
    /// Spawn -> first PCM byte of the session's first clause, ms.
    pub cold_first_pcm_ms: Option<u32>,
}

impl PiperSession {
    /// Spawn the child. The model loads inside the child; nothing is awaited here.
    pub fn spawn(cfg: &PiperConfig) -> Result<Self, String> {
        let sample_rate = std::fs::read_to_string(&cfg.config)
            .ok()
            .and_then(|t| sample_rate_in(&t))
            .unwrap_or(22_050);
        let mut cmd = Grouped::new(&cfg.exe);
        cmd.arg("--model")
            .arg(&cfg.model)
            .arg("--config")
            .arg(&cfg.config)
            .arg("--output_raw")
            .arg("--json-input")
            .arg("--noise_scale")
            .arg(&cfg.noise_scale)
            .arg("--noise_w")
            .arg(&cfg.noise_w)
            .arg("--length_scale")
            .arg(&cfg.length_scale)
            .arg("--sentence_silence")
            .arg(&cfg.sentence_silence)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let spawned_at = Instant::now();
        // River Pilot's spawn rule: a program starts in a process group of its
        // own and is ended with its owner (`river_pilot_process::Owned`).
        let mut child = cmd
            .spawn_owned(Leftovers::Kill)
            .map_err(|e| format!("piper spawn {}: {e}", cfg.exe.display()))?;
        let stdin = child.take_stdin().ok_or("piper stdin missing")?;
        let stdout = child.take_stdout().ok_or("piper stdout missing")?;
        let stderr = child.take_stderr().ok_or("piper stderr missing")?;

        let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>();
        let out_thread = std::thread::spawn(move || {
            let mut reader = stdout;
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if out_tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        let (err_tx, err_rx) = mpsc::channel::<String>();
        let err_thread = std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                match line {
                    Ok(l) => {
                        if err_tx.send(l).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            child,
            stdin: Some(stdin),
            out_rx,
            err_rx,
            spawned_at,
            err_tail: String::new(),
            joins: vec![out_thread, err_thread],
            sample_rate,
            cold_first_pcm_ms: None,
        })
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.exited(), Ok(false))
    }

    /// Speak one clause. Blocks until Piper prints its end-of-clause line.
    pub fn speak(&mut self, text: &str) -> Result<ClauseOut, String> {
        let line = json_line(text);
        {
            let stdin = self.stdin.as_mut().ok_or("piper stdin closed")?;
            stdin
                .write_all(line.as_bytes())
                .map_err(|e| format!("piper stdin: {e}"))?;
            stdin
                .flush()
                .map_err(|e| format!("piper stdin flush: {e}"))?;
        }
        let started = Instant::now();
        let deadline = started + Duration::from_secs(60);
        let mut raw: Vec<u8> = Vec::new();
        let mut first_byte: Option<u32> = None;
        let mut rtf_factor = None;
        let mut infer_s = None;
        let mut audio_s = None;
        let mut got_rtf = false;

        while !got_rtf {
            if Instant::now() >= deadline {
                return Err(format!("piper timeout ({})", self.err_tail));
            }
            // PCM that has arrived on stdout.
            while let Ok(bytes) = self.out_rx.try_recv() {
                if !bytes.is_empty() {
                    if first_byte.is_none() {
                        let ms = started.elapsed().as_millis() as u32;
                        first_byte = Some(ms);
                        if self.cold_first_pcm_ms.is_none() {
                            self.cold_first_pcm_ms =
                                Some(self.spawned_at.elapsed().as_millis() as u32);
                        }
                    }
                    raw.extend_from_slice(&bytes);
                }
            }
            // Lines from stderr. The `Real-time factor:` line ends the clause.
            while let Ok(l) = self.err_rx.try_recv() {
                if let Some(r) = parse_rtf(&l) {
                    rtf_factor = Some(r.0);
                    infer_s = r.1;
                    audio_s = r.2;
                    got_rtf = true;
                } else {
                    self.push_err(&l);
                }
            }
            if got_rtf {
                break;
            }
            if let Ok(true) = self.child.exited() {
                return Err(format!("piper exited ({})", self.err_tail));
            }
            std::thread::sleep(Duration::from_millis(1));
        }

        // Settle: the child writes PCM before the stderr line, but the reader
        // thread may still be delivering it. Take chunks until 2 ms of quiet.
        loop {
            match self.out_rx.recv_timeout(Duration::from_millis(2)) {
                Ok(bytes) => {
                    if !bytes.is_empty() {
                        if first_byte.is_none() {
                            first_byte = Some(started.elapsed().as_millis() as u32);
                        }
                        raw.extend_from_slice(&bytes);
                    }
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        let done_ms = started.elapsed().as_millis() as u32;
        let mut pcm = Vec::with_capacity(raw.len() / 2);
        take_i16(&mut raw, &mut pcm);
        Ok(ClauseOut {
            pcm,
            first_byte_ms: first_byte.unwrap_or(done_ms),
            done_ms,
            rtf_factor,
            infer_s,
            audio_s,
        })
    }

    /// Extra silence between clauses: `milliseconds` of zeros at the engine rate.
    pub fn silence_ms(&self, ms: u32) -> Vec<i16> {
        vec![0i16; (self.sample_rate as u64 * ms as u64 / 1000) as usize]
    }

    fn push_err(&mut self, line: &str) {
        if self.err_tail.len() > 4096 {
            let cut = self.err_tail.len() - 1024;
            let mut cut = cut.min(self.err_tail.len());
            while cut < self.err_tail.len() && !self.err_tail.is_char_boundary(cut) {
                cut += 1;
            }
            self.err_tail.drain(..cut);
        }
        self.err_tail.push_str(line);
        self.err_tail.push('\n');
    }
}

impl Drop for PiperSession {
    fn drop(&mut self) {
        // Closing stdin lets the child exit; `Owned`'s own drop then ends its
        // process group and reaps it. The reader threads end when the pipes
        // close, so they are left to finish rather than joined here (joining
        // before the child is gone would wait on its open stdout).
        self.stdin.take();
        self.joins.clear();
    }
}

/// One JSON line. Quotes and backslashes are escaped. Controls become spaces.
pub fn json_line(text: &str) -> String {
    let mut s = String::with_capacity(text.len() + 16);
    s.push_str("{\"text\":\"");
    for c in text.chars() {
        match c {
            '"' => s.push_str("\\\""),
            '\\' => s.push_str("\\\\"),
            '\n' | '\r' | '\t' => s.push(' '),
            c if (c as u32) < 0x20 => s.push(' '),
            c => s.push(c),
        }
    }
    s.push_str("\"}\n");
    s
}

/// Piper's real-time factor line: `(factor, infer_s, audio_s)`.
pub fn parse_rtf(line: &str) -> Option<(f32, Option<f32>, Option<f32>)> {
    let idx = line.find("Real-time factor:")?;
    let rest = line[idx + "Real-time factor:".len()..].trim_start();
    let num: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    if num.is_empty() {
        return None;
    }
    let factor = num.parse().ok()?;
    Some((factor, field(line, "infer="), field(line, "audio=")))
}

fn field(line: &str, key: &str) -> Option<f32> {
    let i = line.find(key)?;
    let rest = &line[i + key.len()..];
    let num: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    num.parse().ok()
}

/// `"sample_rate": 22050` out of a Piper `.onnx.json`.
pub fn sample_rate_in(json: &str) -> Option<u32> {
    let key = "\"sample_rate\"";
    let i = json.find(key)?;
    let rest = &json[i + key.len()..];
    let digits: String = rest
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

fn take_i16(raw: &mut Vec<u8>, pcm: &mut Vec<i16>) {
    let n = raw.len() & !1;
    pcm.extend(
        raw[..n]
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]])),
    );
    raw.drain(..n);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_line_escapes() {
        let s = json_line("say \"hi\" \\ now");
        assert_eq!(s, "{\"text\":\"say \\\"hi\\\" \\\\ now\"}\n");
    }

    #[test]
    fn rtf_line_parses() {
        let (f, i, a) =
            parse_rtf("Real-time factor: 0.10 (infer=0.01 sec, audio=0.20 sec)").unwrap();
        assert!((f - 0.10).abs() < 1e-6);
        assert_eq!(i, Some(0.01));
        assert_eq!(a, Some(0.20));
        assert!(parse_rtf("loaded model").is_none());
    }

    #[test]
    fn sample_rate_reads_the_config() {
        assert_eq!(
            sample_rate_in(r#"{"audio": {"sample_rate": 22050}}"#),
            Some(22050)
        );
        assert_eq!(sample_rate_in("{}"), None);
    }

    #[test]
    fn i16_takes_whole_samples_only() {
        let mut raw = vec![1u8, 0, 2, 0, 9];
        let mut pcm = Vec::new();
        take_i16(&mut raw, &mut pcm);
        assert_eq!(pcm, vec![1, 2]);
        assert_eq!(raw, vec![9]);
    }
}
