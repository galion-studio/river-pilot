//! voice-serve — the loopback text-to-speech service for River Pilot.
//!
//!   GET  /health             -> JSON status (includes "mic":"muted"|"open")
//!   POST /say  {"text":"..."} -> audio/wav  (24 kHz mono s16le)
//!   POST /mic  {"muted":bool}  -> JSON {"ok":true,"mic":"muted"|"open"}
//!
//! Binds 127.0.0.1 only. `VOICE_ADDR` overrides the port (default 127.0.0.1:7891).
//! `VOICE_MOUTH` picks the mouth: `piper` (default) or `chatterbox` (the local
//! Chatterbox clone sidecar at `VOICE_CHATTERBOX_URL`, default
//! `http://127.0.0.1:7886/say`).

use river_pilot_voice::chatterbox::ChatterboxConfig;
use river_pilot_voice::engine::{mic_label, Engine, Mouth, SayError};
use river_pilot_voice::http::{
    drain_request, read_request, write_preflight, write_response, ReadError,
};
use river_pilot_voice::json::{bool_field, escape, string_field};
use river_pilot_voice::piper::PiperConfig;
use river_pilot_voice::{MAX_TEXT_CHARS, OUT_SAMPLE_RATE, VERSION};
use std::io::Write;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn main() {
    let addr_str = std::env::var("VOICE_ADDR").unwrap_or_else(|_| "127.0.0.1:7891".to_string());
    let addr: SocketAddr = match addr_str.parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("voice-serve: bad VOICE_ADDR {addr_str:?}: {e}");
            std::process::exit(2);
        }
    };
    if !addr.ip().is_loopback() {
        eprintln!("voice-serve: refusing non-loopback bind {addr} (127.0.0.1 only)");
        std::process::exit(2);
    }
    let mouth = match Mouth::from_env() {
        Ok(m) => m,
        Err(e) => {
            eprintln!("voice-serve: {e}");
            std::process::exit(2);
        }
    };
    let engine = match mouth {
        Mouth::Piper => {
            let cfg = match PiperConfig::from_env() {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("voice-serve: {e}");
                    std::process::exit(2);
                }
            };
            Arc::new(Mutex::new(Engine::new(cfg)))
        }
        Mouth::Chatterbox => {
            let cfg = match ChatterboxConfig::from_env() {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("voice-serve: {e}");
                    std::process::exit(2);
                }
            };
            eprintln!("voice-serve: mouth chatterbox, sidecar {}", cfg.url);
            Arc::new(Mutex::new(Engine::new_chatterbox(cfg)))
        }
    };
    let voice = engine.lock().unwrap().voice_name();
    let shared = Arc::new(Shared {
        mouth,
        voice: voice.clone(),
        mic: engine.lock().unwrap().mic_flag(),
    });

    // Warm the Piper child before accepting, so the first /say is a clause, not a model load.
    if mouth == Mouth::Piper {
        let mut e = engine.lock().unwrap();
        match e.warm() {
            Ok(()) => eprintln!("voice-serve: piper child warm ({voice})"),
            Err(err) => {
                eprintln!("voice-serve: piper warm failed, will retry on first /say: {err}")
            }
        }
    }

    let listener = match TcpListener::bind(addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("voice-serve: bind {addr} failed: {e}");
            std::process::exit(2);
        }
    };
    println!(
        "voice-serve listening on http://{addr} (mouth {}, voice {voice}, 24000 Hz mono)",
        mouth.as_str()
    );
    let _ = std::io::stdout().flush();

    for stream in listener.incoming() {
        let Ok(mut s) = stream else { continue };
        let e = Arc::clone(&engine);
        let sh = Arc::clone(&shared);
        std::thread::spawn(move || {
            handle(&mut s, &e, &sh);
        });
    }
}

/// What any connection can answer without taking the engine lock.
struct Shared {
    mouth: Mouth,
    voice: String,
    mic: Arc<AtomicBool>,
}

/// `/health` while a `/say` holds the engine: still names the mouth, voice and
/// mic state, read from the shared flag.
fn busy_health(shared: &Shared) -> String {
    let mic = mic_label(shared.mic.load(Ordering::Relaxed));
    format!(
        "{{\"ok\":true,\"service\":\"river-pilot-voice\",\"version\":\"{}\",\"state\":\"busy\",\"mouth\":\"{}\",\"mic\":\"{}\",\"voice\":\"{}\",\"sample_rate\":{}}}",
        VERSION,
        shared.mouth.as_str(),
        mic,
        shared.voice,
        OUT_SAMPLE_RATE
    )
}

fn handle(stream: &mut TcpStream, engine: &Arc<Mutex<Engine>>, shared: &Shared) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let req = match read_request(stream) {
        Ok(r) => r,
        Err(ReadError::Closed) => return,
        Err(ReadError::Bad) => {
            let _ = write_response(
                stream,
                400,
                "application/json",
                br#"{"error":"bad_request"}"#,
                &[],
                None,
            );
            return;
        }
    };
    let origin = req.origin.as_deref();
    if req.too_large {
        json_error(stream, 413, "too_large", origin);
        // Send the answer, then half-close and drain what the client is still
        // writing: closing with unread data on Windows resets the connection
        // and the client never sees the 413.
        let _ = stream.shutdown(std::net::Shutdown::Write);
        drain_request(stream);
        return;
    }
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/health") => {
            let body = match engine.try_lock() {
                Ok(e) => e.health_json("ready"),
                Err(_) => busy_health(shared),
            };
            let _ = write_response(
                stream,
                200,
                "application/json",
                body.as_bytes(),
                &[],
                origin,
            );
        }
        ("POST", "/say") => say(stream, engine, &req.body, origin),
        ("POST", "/mic") => mic(stream, engine, &req.body, origin),
        // CORS preflight: the desktop window's fetch asks before a JSON POST.
        ("OPTIONS", "/health" | "/say" | "/mic") => {
            let _ = write_preflight(stream, origin);
        }
        (_, "/health") => json_error(stream, 405, "method_not_allowed", origin),
        (_, "/say") => json_error(stream, 405, "method_not_allowed", origin),
        (_, "/mic") => json_error(stream, 405, "method_not_allowed", origin),
        _ => json_error(stream, 404, "not_found", origin),
    }
}

fn say(stream: &mut TcpStream, engine: &Arc<Mutex<Engine>>, body: &[u8], origin: Option<&str>) {
    let text = match string_field(body, "text") {
        Some(t) => t,
        None => {
            json_error(stream, 400, "bad_json", origin);
            return;
        }
    };
    if text.trim().is_empty() {
        json_error(stream, 400, "empty_text", origin);
        return;
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        json_error(stream, 400, "text_too_long", origin);
        return;
    }
    let mut eng = match engine.try_lock() {
        Ok(e) => e,
        Err(_) => {
            json_error(stream, 409, "busy", origin);
            return;
        }
    };
    match eng.say(&text) {
        Ok(out) => {
            let clauses = out.clauses.to_string();
            let ms = out.total_ms.to_string();
            let first = out.first_audio_ms.to_string();
            let rate = out.sample_rate.to_string();
            let voice = eng.voice_name();
            let extra = [
                ("X-Sample-Rate", rate.as_str()),
                ("X-Voice", voice.as_str()),
                ("X-Clauses", clauses.as_str()),
                ("X-Synth-Ms", ms.as_str()),
                ("X-First-Audio-Ms", first.as_str()),
            ];
            let _ = write_response(stream, 200, "audio/wav", &out.wav, &extra, origin);
        }
        Err(SayError::Empty) => json_error(stream, 400, "empty_text", origin),
        Err(SayError::TooLong) => json_error(stream, 400, "text_too_long", origin),
        Err(SayError::Engine(e)) => {
            eprintln!("voice-serve: engine error: {e}");
            json_error(stream, 503, "engine_error", origin);
        }
    }
}

fn mic(stream: &mut TcpStream, engine: &Arc<Mutex<Engine>>, body: &[u8], origin: Option<&str>) {
    let muted = match bool_field(body, "muted") {
        Some(m) => m,
        None => {
            json_error(stream, 400, "bad_json", origin);
            return;
        }
    };
    // Wait for a running /say rather than failing, so a valid mute always lands.
    let mut eng = engine
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    eng.set_mic_muted(muted);
    let body = format!("{{\"ok\":true,\"mic\":\"{}\"}}", eng.mic_label());
    let _ = write_response(
        stream,
        200,
        "application/json",
        body.as_bytes(),
        &[],
        origin,
    );
}

fn json_error(stream: &mut TcpStream, status: u16, code: &str, origin: Option<&str>) {
    let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", escape(code));
    let _ = write_response(
        stream,
        status,
        "application/json",
        body.as_bytes(),
        &[],
        origin,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    fn test_engine() -> Arc<Mutex<Engine>> {
        let cfg = PiperConfig {
            exe: "x".into(),
            model: "y.onnx".into(),
            config: "z.json".into(),
            noise_scale: "0.667".into(),
            noise_w: "0.8".into(),
            length_scale: "1.0".into(),
            sentence_silence: "0".into(),
        };
        Arc::new(Mutex::new(Engine::new(cfg)))
    }

    fn shared_for(engine: &Arc<Mutex<Engine>>) -> Shared {
        let e = engine.lock().unwrap();
        Shared {
            mouth: e.mouth(),
            voice: e.voice_name(),
            mic: e.mic_flag(),
        }
    }

    /// One raw request over loopback through `handle`; the whole answer back.
    fn ask(engine: &Arc<Mutex<Engine>>, shared: &Shared, raw: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let e = Arc::clone(engine);
        let s = Shared {
            mouth: shared.mouth,
            voice: shared.voice.clone(),
            mic: Arc::clone(&shared.mic),
        };
        let request = raw.as_bytes().to_vec();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            handle(&mut conn, &e, &s);
        });
        let mut client = TcpStream::connect(addr).unwrap();
        client.write_all(&request).unwrap();
        let mut answer = String::new();
        client.read_to_string(&mut answer).unwrap();
        server.join().unwrap();
        answer
    }

    #[test]
    fn preflight_from_the_app_origin_is_allowed() {
        let engine = test_engine();
        let shared = shared_for(&engine);
        let answer = ask(
            &engine,
            &shared,
            "OPTIONS /mic HTTP/1.1\r\nHost: 127.0.0.1:7891\r\nOrigin: http://tauri.localhost\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n\r\n",
        );
        assert!(answer.starts_with("HTTP/1.1 204 No Content"), "{answer}");
        assert!(
            answer.contains("Access-Control-Allow-Origin: http://tauri.localhost"),
            "{answer}"
        );
        assert!(
            answer.contains("Access-Control-Allow-Methods: GET, POST, OPTIONS"),
            "{answer}"
        );
        assert!(
            answer.contains("Access-Control-Allow-Headers: Content-Type"),
            "{answer}"
        );
    }

    #[test]
    fn health_echoes_cors_only_for_the_app_origin() {
        let engine = test_engine();
        let shared = shared_for(&engine);
        let app = ask(
            &engine,
            &shared,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:7891\r\nOrigin: http://tauri.localhost\r\n\r\n",
        );
        assert!(app.starts_with("HTTP/1.1 200 OK"), "{app}");
        assert!(
            app.contains("Access-Control-Allow-Origin: http://tauri.localhost"),
            "{app}"
        );
        let other = ask(
            &engine,
            &shared,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:7891\r\nOrigin: http://evil.example\r\n\r\n",
        );
        assert!(!other.contains("Access-Control-Allow-Origin"), "{other}");
        let none = ask(
            &engine,
            &shared,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:7891\r\n\r\n",
        );
        assert!(!none.contains("Access-Control-Allow-Origin"), "{none}");
    }

    #[test]
    fn mic_route_sets_the_flag_and_health_reports_it() {
        let engine = test_engine();
        let shared = shared_for(&engine);
        let answer = ask(
            &engine,
            &shared,
            "POST /mic HTTP/1.1\r\nHost: 127.0.0.1:7891\r\nContent-Length: 15\r\n\r\n{\"muted\":false}",
        );
        assert!(answer.starts_with("HTTP/1.1 200 OK"), "{answer}");
        assert!(
            answer.ends_with("{\"ok\":true,\"mic\":\"open\"}"),
            "{answer}"
        );
        let health = ask(
            &engine,
            &shared,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:7891\r\n\r\n",
        );
        assert!(health.contains("\"mic\":\"open\""), "{health}");
    }

    #[test]
    fn busy_health_still_names_mouth_voice_and_mic() {
        let engine = test_engine();
        let shared = shared_for(&engine);
        let body = busy_health(&shared);
        assert!(body.contains("\"state\":\"busy\""), "{body}");
        assert!(body.contains("\"mouth\":\"piper\""), "{body}");
        assert!(body.contains("\"mic\":\"muted\""), "{body}");
        assert!(body.contains("\"voice\":"), "{body}");
        shared.mic.store(false, Ordering::Relaxed);
        assert!(busy_health(&shared).contains("\"mic\":\"open\""));
    }
}
