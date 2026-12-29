//! voice-cli — a tiny client for the local Voice for River Pilot service.
//!
//!   voice-cli health
//!   voice-cli say "Hello there." --out out/hello.wav
//!   voice-cli say "Hello."            (WAV to stdout)
//!   voice-cli mic mute|open|status
//!
//! URL: `VOICE_URL` or --url, default http://127.0.0.1:7891

use river_pilot_voice::json::string_field;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        std::process::exit(64);
    }
    let mut url =
        std::env::var("VOICE_URL").unwrap_or_else(|_| "http://127.0.0.1:7891".to_string());
    let mut out_path: Option<String> = None;
    let mut positional: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--url" => {
                i += 1;
                if i < args.len() {
                    url = args[i].clone();
                }
            }
            "--out" | "-o" => {
                i += 1;
                if i < args.len() {
                    out_path = Some(args[i].clone());
                }
            }
            "--help" | "-h" => {
                usage();
                return;
            }
            other => positional.push(other.to_string()),
        }
        i += 1;
    }
    let Some(cmd) = positional.first() else {
        usage();
        std::process::exit(64);
    };
    let (host, port) = match parse_url(&url) {
        Some(hp) => hp,
        None => {
            eprintln!("voice-cli: bad url {url:?}");
            std::process::exit(64);
        }
    };
    match cmd.as_str() {
        "health" => match request(&host, port, "GET", "/health", &[]) {
            Ok((200, _, body)) => {
                println!("{}", String::from_utf8_lossy(&body));
            }
            Ok((code, _, body)) => {
                eprintln!(
                    "voice-cli: health {code}: {}",
                    String::from_utf8_lossy(&body)
                );
                std::process::exit(1);
            }
            Err(e) => {
                eprintln!("voice-cli: service not reachable at {url}: {e}");
                std::process::exit(69);
            }
        },
        "say" => {
            let text = positional[1..].join(" ");
            if text.trim().is_empty() {
                eprintln!("voice-cli: say needs text");
                std::process::exit(64);
            }
            let body = format!("{{\"text\":\"{}\"}}", json_escape(&text));
            match request(&host, port, "POST", "/say", body.as_bytes()) {
                Ok((200, headers, wav)) => match out_path {
                    Some(p) => {
                        if let Some(dir) = std::path::Path::new(&p).parent() {
                            if !dir.as_os_str().is_empty() {
                                let _ = std::fs::create_dir_all(dir);
                            }
                        }
                        if let Err(e) = std::fs::write(&p, &wav) {
                            eprintln!("voice-cli: write {p}: {e}");
                            std::process::exit(1);
                        }
                        let ms = header(&headers, "x-synth-ms").unwrap_or("?");
                        let first = header(&headers, "x-first-audio-ms").unwrap_or("?");
                        let rate = header(&headers, "x-sample-rate").unwrap_or("?");
                        let clauses = header(&headers, "x-clauses").unwrap_or("?");
                        println!(
                                "{{\"ok\":true,\"out\":\"{}\",\"bytes\":{},\"sample_rate\":{},\"clauses\":{},\"first_audio_ms\":{},\"synth_ms\":{}}}",
                                json_escape(&p),
                                wav.len(),
                                rate,
                                clauses,
                                first,
                                ms
                            );
                    }
                    None => {
                        let _ = std::io::stdout().write_all(&wav);
                    }
                },
                Ok((code, _, body)) => {
                    eprintln!("voice-cli: say {code}: {}", String::from_utf8_lossy(&body));
                    std::process::exit(1);
                }
                Err(e) => {
                    eprintln!("voice-cli: service not reachable at {url}: {e}");
                    std::process::exit(69);
                }
            }
        }
        "mic" => match positional.get(1).map(String::as_str) {
            Some("mute") => set_mic(&host, port, &url, true),
            Some("open") => set_mic(&host, port, &url, false),
            Some("status") => mic_status(&host, port, &url),
            _ => {
                eprintln!("voice-cli: mic needs mute|open|status");
                usage();
                std::process::exit(64);
            }
        },
        other => {
            eprintln!("voice-cli: unknown command {other:?}");
            usage();
            std::process::exit(64);
        }
    }
}

fn usage() {
    eprintln!("voice-cli health [--url U]");
    eprintln!("voice-cli say \"text\" [--out file.wav] [--url U]");
    eprintln!("voice-cli mic mute|open|status [--url U]");
}

/// `voice-cli mic mute|open`: POST /mic and print the JSON answer.
fn set_mic(host: &str, port: u16, url: &str, muted: bool) {
    let body = format!("{{\"muted\":{}}}", muted);
    match request(host, port, "POST", "/mic", body.as_bytes()) {
        Ok((200, _, body)) => {
            println!("{}", String::from_utf8_lossy(&body));
        }
        Ok((code, _, body)) => {
            eprintln!("voice-cli: mic {code}: {}", String::from_utf8_lossy(&body));
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("voice-cli: service not reachable at {url}: {e}");
            std::process::exit(69);
        }
    }
}

/// `voice-cli mic status`: print the `mic` field of GET /health (`muted` or `open`).
fn mic_status(host: &str, port: u16, url: &str) {
    match request(host, port, "GET", "/health", &[]) {
        Ok((200, _, body)) => match mic_from_health(&body) {
            Some(mic) => println!("{mic}"),
            None => {
                eprintln!(
                    "voice-cli: health has no mic field: {}",
                    String::from_utf8_lossy(&body)
                );
                std::process::exit(1);
            }
        },
        Ok((code, _, body)) => {
            eprintln!(
                "voice-cli: health {code}: {}",
                String::from_utf8_lossy(&body)
            );
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("voice-cli: service not reachable at {url}: {e}");
            std::process::exit(69);
        }
    }
}

fn mic_from_health(body: &[u8]) -> Option<String> {
    string_field(body, "mic")
}

fn parse_url(url: &str) -> Option<(String, u16)> {
    let rest = url.strip_prefix("http://")?;
    let rest = rest.trim_end_matches('/');
    match rest.split_once(':') {
        Some((h, p)) => Some((h.to_string(), p.parse().ok()?)),
        None => Some((rest.to_string(), 80)),
    }
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}

/// One HTTP/1.1 answer: status, headers, body.
type Answer = (u16, Vec<(String, String)>, Vec<u8>);

/// One HTTP/1.1 request on a fresh connection; returns (status, headers, body).
fn request(host: &str, port: u16, method: &str, path: &str, body: &[u8]) -> Result<Answer, String> {
    let mut stream = TcpStream::connect((host, port)).map_err(|e| e.to_string())?;
    // A /say through the Chatterbox mouth can take minutes for a long line
    // (600 chars measured 183-292 s); Piper answers in well under a second.
    let _ = stream.set_read_timeout(Some(Duration::from_secs(600)));
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(head.as_bytes())
        .map_err(|e| e.to_string())?;
    stream.write_all(body).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    let pos = buf
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("no HTTP head")?;
    let head_str = String::from_utf8_lossy(&buf[..pos]).into_owned();
    let mut lines = head_str.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let mut headers = Vec::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    Ok((status, headers, buf[pos + 4..].to_vec()))
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}
