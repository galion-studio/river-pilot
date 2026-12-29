//! voice-bench — measure the Piper mouth on this laptop, for real.
//!
//! Spawns one warm `piper.exe` child (the same one the service uses), speaks a
//! fixed 10-line corpus `--runs` times, and records for every clause:
//!   submit -> first PCM byte (first audio), submit -> done, samples, Piper's
//!   own real-time factor.
//! Writes results.json and prints a table. Nothing is sent over the network.
//!
//!   voice-bench [--runs 3] [--out bench/results.json]

use river_pilot_voice::clause::{prepare_text, split_clauses};
use river_pilot_voice::piper::{ClauseOut, PiperConfig, PiperSession};
use std::time::{SystemTime, UNIX_EPOCH};

const LINES: [&str; 10] = [
    "Hi. I'm here.",
    "I'm listening.",
    "Done. The file is saved.",
    "I don't know.",
    "Let me check that for you.",
    "That sounds good to me.",
    "Take your time, I'll wait.",
    "I'm sorry, I didn't catch that.",
    "It's ten past four.",
    "Talk soon.",
];

#[derive(Clone, Debug)]
struct ClauseStat {
    chars: usize,
    first_byte_ms: u32,
    done_ms: u32,
    samples: usize,
    rtf_factor: Option<f32>,
    audio_s: Option<f32>,
}

#[derive(Clone, Debug)]
struct LineRun {
    line: usize,
    run: usize,
    clauses: Vec<ClauseStat>,
    /// sum of clause done_ms (submit -> last PCM of each clause)
    synth_ms: u32,
    /// sum of samples / engine rate
    audio_ms: f64,
    /// the line's first audible sample (first clause's first_byte_ms)
    first_audio_ms: u32,
    /// synth_ms / audio_ms from our own clock and sample counts
    rtf: f64,
}

fn main() {
    let mut runs: usize = 3;
    let mut out_path = "bench/results.json".to_string();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--runs" => {
                i += 1;
                runs = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(3);
            }
            "--out" => {
                i += 1;
                if let Some(p) = args.get(i) {
                    out_path = p.clone();
                }
            }
            other => {
                eprintln!("voice-bench: unknown arg {other:?}");
                std::process::exit(64);
            }
        }
        i += 1;
    }
    if let Some(m) = runs.checked_sub(1) {
        if m == 0 {
            runs = 1;
        }
    }

    let cfg = match PiperConfig::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("voice-bench: {e}");
            std::process::exit(2);
        }
    };
    let mut session = match PiperSession::spawn(&cfg) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("voice-bench: {e}");
            std::process::exit(2);
        }
    };
    let rate = session.sample_rate;
    let mut results: Vec<LineRun> = Vec::new();
    eprintln!(
        "voice-bench: warm piper child up, engine rate {rate} Hz, {runs} run(s), {} lines",
        LINES.len()
    );

    for run in 0..runs {
        for (li, text) in LINES.iter().enumerate() {
            let cleaned = prepare_text(text);
            let clauses = split_clauses(&cleaned);
            let mut stats = Vec::new();
            let mut synth_ms: i64 = 0;
            let mut samples: i64 = 0;
            let mut first_audio: Option<u32> = None;
            for clause in &clauses {
                let out = match session.speak(clause) {
                    Ok(o) => o,
                    Err(e) => {
                        eprintln!("voice-bench: line {li} run {run} failed: {e}");
                        std::process::exit(1);
                    }
                };
                let ClauseOut {
                    pcm,
                    first_byte_ms,
                    done_ms,
                    rtf_factor,
                    audio_s,
                    ..
                } = out;
                if first_audio.is_none() {
                    first_audio = Some(first_byte_ms);
                }
                synth_ms += done_ms as i64;
                samples += pcm.len() as i64;
                stats.push(ClauseStat {
                    chars: clause.chars().count(),
                    first_byte_ms,
                    done_ms,
                    samples: pcm.len(),
                    rtf_factor,
                    audio_s,
                });
            }
            let audio_ms = samples as f64 * 1000.0 / rate as f64;
            let rtf = if audio_ms > 0.0 {
                synth_ms as f64 / audio_ms
            } else {
                0.0
            };
            results.push(LineRun {
                line: li,
                run,
                clauses: stats,
                synth_ms: synth_ms as u32,
                audio_ms,
                first_audio_ms: first_audio.unwrap_or(0),
                rtf,
            });
            eprintln!(
                "  run {run} line {:>2}: first_audio {:>4} ms  synth {:>5} ms  audio {:>6.0} ms  rtf {:.3}",
                li + 1,
                first_audio.unwrap_or(0),
                synth_ms,
                audio_ms,
                rtf
            );
        }
    }
    let cold = session.cold_first_pcm_ms.unwrap_or(0);

    // Summary per line over runs.
    let mut summary_lines = Vec::new();
    for li in 0..LINES.len() {
        let rows: Vec<&LineRun> = results.iter().filter(|r| r.line == li).collect();
        let firsts: Vec<f64> = rows.iter().map(|r| r.first_audio_ms as f64).collect();
        let synths: Vec<f64> = rows.iter().map(|r| r.synth_ms as f64).collect();
        let rtfs: Vec<f64> = rows.iter().map(|r| r.rtf).collect();
        summary_lines.push((li, median(&firsts), median(&synths), median(&rtfs)));
    }
    let all_firsts: Vec<f64> = summary_lines.iter().map(|s| s.1).collect();
    let all_rtfs: Vec<f64> = summary_lines.iter().map(|s| s.3).collect();

    println!("\n| line | first audio (ms, median) | synth (ms, median) | RTF (median) |");
    println!("|---|---:|---:|---:|");
    for (li, first, synth, rtf) in &summary_lines {
        println!(
            "| {} | {:.0} | {:.0} | {:.3} |",
            LINES[*li].replace('|', "/"),
            first,
            synth,
            rtf
        );
    }
    println!(
        "cold spawn->first PCM: {} ms | median first audio over lines: {:.0} ms | median RTF: {:.3}",
        cold,
        median(&all_firsts),
        median(&all_rtfs)
    );

    // results.json (hand-written JSON; values are all numbers and fixed strings)
    let unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut js = String::new();
    js.push_str("{\n");
    js.push_str("  \"tool\": \"voice-bench\",\n");
    js.push_str(&format!("  \"unix_time\": {},\n", unix));
    js.push_str(&format!("  \"engine_sample_rate\": {},\n", rate));
    js.push_str(&format!("  \"runs\": {},\n", runs));
    js.push_str(&format!("  \"cold_spawn_to_first_pcm_ms\": {},\n", cold));
    js.push_str("  \"lines\": [");
    for (li, text) in LINES.iter().enumerate() {
        if li > 0 {
            js.push(',');
        }
        js.push_str(&format!("\"{}\"", esc(text)));
    }
    js.push_str("],\n  \"runs_detail\": [\n");
    for (ri, r) in results.iter().enumerate() {
        js.push_str("    {\n");
        js.push_str(&format!("      \"line\": {}, \"run\": {}, \"synth_ms\": {}, \"audio_ms\": {:.1}, \"first_audio_ms\": {}, \"rtf\": {:.4},\n", r.line, r.run, r.synth_ms, r.audio_ms, r.first_audio_ms, r.rtf));
        js.push_str("      \"clauses\": [");
        for (ci, c) in r.clauses.iter().enumerate() {
            if ci > 0 {
                js.push(',');
            }
            js.push_str(&format!(
                "{{\"chars\": {}, \"first_byte_ms\": {}, \"done_ms\": {}, \"samples\": {}, \"rtf_factor\": {}, \"audio_s\": {}}}",
                c.chars,
                c.first_byte_ms,
                c.done_ms,
                c.samples,
                c.rtf_factor.map(|v| format!("{v:.4}")).unwrap_or_else(|| "null".into()),
                c.audio_s.map(|v| format!("{v:.4}")).unwrap_or_else(|| "null".into())
            ));
        }
        js.push_str("]\n    }");
        if ri + 1 < results.len() {
            js.push(',');
        }
        js.push('\n');
    }
    js.push_str("  ],\n  \"summary\": [");
    for (si, (li, first, synth, rtf)) in summary_lines.iter().enumerate() {
        if si > 0 {
            js.push(',');
        }
        js.push_str(&format!(
            "\n    {{\"line\": {}, \"first_audio_ms_median\": {:.1}, \"synth_ms_median\": {:.1}, \"rtf_median\": {:.4}}}",
            li, first, synth, rtf
        ));
    }
    js.push_str("\n  ],\n");
    js.push_str(&format!(
        "  \"median_first_audio_ms_over_lines\": {:.1},\n",
        median(&all_firsts)
    ));
    js.push_str(&format!(
        "  \"median_rtf_over_lines\": {:.4}\n",
        median(&all_rtfs)
    ));
    js.push_str("}\n");

    if let Some(dir) = std::path::Path::new(&out_path).parent() {
        if !dir.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(dir);
        }
    }
    if let Err(e) = std::fs::write(&out_path, js) {
        eprintln!("voice-bench: write {out_path}: {e}");
        std::process::exit(1);
    }
    eprintln!("voice-bench: wrote {out_path}");
}

fn median(v: &[f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = s.len();
    if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.0
    }
}

fn esc(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            _ => out.push(c),
        }
    }
    out
}
