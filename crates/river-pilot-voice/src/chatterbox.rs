//! Opt-in second mouth: the local Chatterbox clone sidecar over loopback HTTP.
//!
//! The sidecar is started and owned outside this crate; this module only
//! speaks to it. Its contract:
//!
//! - `GET /health` -> JSON readiness (not queried here; this service's own
//!   `/health` reports the configured mouth instead).
//! - `POST /say` with `{"text":"..."}` -> `200 audio/wav`: one whole-utterance
//!   24 kHz mono s16le WAV. `409` while another generation is running; `400`/
//!   `411`/`413`/`415`/`422` on a bad request, as JSON `{"error":"..."}`.
//!
//! The sidecar caps `text` at 600 characters ([`MAX_TEXT_CHARS`]), the same cap
//! this crate's `/say` enforces ([`crate::MAX_TEXT_CHARS`]), and tag stripping
//! never lengthens text, so one `/say` text always fits one sidecar request.
//!
//! Everything is a raw `std::net::TcpStream` to a loopback address; any URL
//! that is not `http://` on `127.0.0.1`/`::1`/`localhost` is refused.

use crate::json;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

/// Default sidecar endpoint (`VOICE_CHATTERBOX_URL` overrides it).
pub const DEFAULT_URL: &str = "http://127.0.0.1:7886/say";

/// Longest text the sidecar accepts, in characters (`MAX_TEXT` in `say_server.py`).
pub const MAX_TEXT_CHARS: usize = 600;

/// Largest response head accepted before giving up.
const MAX_HEAD: usize = 64 * 1024;
/// Largest WAV body accepted (32 MiB is roughly 11 minutes of 24 kHz mono s16le).
const MAX_BODY: usize = 32 * 1024 * 1024;
/// Connect / write / read budgets. Chatterbox is whole-utterance on the GPU:
/// a 600-character line measured 183-292 s of synthesis on an RTX 4060 Laptop
/// (voice/bench/W5-LONG-TEXT.md), so the read budget covers the longest line
/// the service accepts with room for a busy GPU.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(600);

/// A parsed loopback HTTP endpoint: where to connect and what to send.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    /// `Host` header value, e.g. `127.0.0.1:7886` or `[::1]:7886`.
    pub host: String,
    /// Address to connect to (always loopback).
    pub addr: SocketAddr,
    /// Request path, e.g. `/say`.
    pub path: String,
}

/// Where the sidecar lives (`VOICE_CHATTERBOX_URL`, default [`DEFAULT_URL`]).
#[derive(Clone, Debug)]
pub struct ChatterboxConfig {
    pub url: String,
    pub target: Target,
}

impl ChatterboxConfig {
    /// Read `VOICE_CHATTERBOX_URL` (default [`DEFAULT_URL`]) and validate it.
    pub fn from_env() -> Result<Self, String> {
        Self::new(url_from_env())
    }

    /// Validate `url` into a configuration.
    pub fn new(url: impl Into<String>) -> Result<Self, String> {
        let url = url.into();
        let target = parse_url(&url)?;
        Ok(Self { url, target })
    }
}

/// `VOICE_CHATTERBOX_URL`, or [`DEFAULT_URL`] when unset or blank.
pub fn url_from_env() -> String {
    std::env::var("VOICE_CHATTERBOX_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_URL.to_string())
}

/// Parse `http://<loopback>[:port][/path]`. Everything else is refused: only
/// loopback, no TLS, no credentials, no header-breaking characters in the path.
pub fn parse_url(url: &str) -> Result<Target, String> {
    let rest = url
        .trim()
        .strip_prefix("http://")
        .ok_or_else(|| format!("chatterbox url must start with http:// (got {url:?})"))?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    if authority.contains('@') {
        return Err(format!(
            "chatterbox url must not carry credentials: {url:?}"
        ));
    }
    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let (h, after) = bracketed
            .split_once(']')
            .ok_or_else(|| format!("chatterbox url has an unterminated IPv6 host: {url:?}"))?;
        let port = match after.strip_prefix(':') {
            Some(p) => p
                .parse::<u16>()
                .map_err(|_| format!("chatterbox url has a bad port: {url:?}"))?,
            None => 80,
        };
        (h, port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => (
                h,
                p.parse::<u16>()
                    .map_err(|_| format!("chatterbox url has a bad port: {url:?}"))?,
            ),
            None => (authority, 80),
        }
    };
    let ip: IpAddr = if host.eq_ignore_ascii_case("localhost") {
        IpAddr::V4(Ipv4Addr::LOCALHOST)
    } else {
        host.parse::<IpAddr>()
            .map_err(|_| format!("chatterbox url host must be loopback: {url:?}"))?
    };
    if !ip.is_loopback() {
        return Err(format!(
            "chatterbox url must be loopback (127.0.0.1 or ::1): {url:?}"
        ));
    }
    if port == 0 {
        return Err(format!("chatterbox url must name a port: {url:?}"));
    }
    if !path.starts_with('/') || path.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(format!("chatterbox url path is not a plain path: {url:?}"));
    }
    let host = match ip {
        IpAddr::V4(v4) => format!("{v4}:{port}"),
        IpAddr::V6(v6) => format!("[{v6}]:{port}"),
    };
    Ok(Target {
        host,
        addr: SocketAddr::new(ip, port),
        path: path.to_string(),
    })
}

/// A parsed HTTP/1.1 response head.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub status: u16,
    pub reason: String,
    /// Header names are stored lower-cased.
    pub headers: Vec<(String, String)>,
}

/// One parsed HTTP/1.1 answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// Parse a response head (`status-line CRLF header CRLF ...`, without the
/// terminating blank line).
pub fn parse_head(head: &str) -> Result<Head, String> {
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.splitn(3, ' ');
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/1.") {
        return Err(format!(
            "chatterbox sent a bad HTTP status line: {status_line:?}"
        ));
    }
    let status: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .filter(|s| (100..=599).contains(s))
        .ok_or_else(|| format!("chatterbox sent a bad HTTP status line: {status_line:?}"))?;
    let reason = parts.next().unwrap_or("").to_string();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (k, v) = line
            .split_once(':')
            .ok_or_else(|| format!("chatterbox sent a malformed header line: {line:?}"))?;
        headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
    }
    Ok(Head {
        status,
        reason,
        headers,
    })
}

/// Read one HTTP/1.1 response whose body is framed by `Content-Length`.
/// Chunked answers are refused: the sidecar always sends `Content-Length`.
pub fn read_response<R: Read>(reader: &mut R) -> Result<Response, String> {
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 8192];
    let head_end = loop {
        if let Some(pos) = find(&buf, b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > MAX_HEAD {
            return Err("chatterbox response head is too large".to_string());
        }
        match reader.read(&mut tmp) {
            Ok(0) => return Err("chatterbox closed the connection before answering".to_string()),
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(describe_io("reading the chatterbox answer", &e)),
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end - 4]).into_owned();
    let head = parse_head(&head)?;
    if head
        .headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("transfer-encoding"))
    {
        return Err(
            "chatterbox sent a transfer-encoded body; only Content-Length answers are accepted"
                .to_string(),
        );
    }
    let length: usize = head
        .headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .ok_or_else(|| format!("chatterbox {} answer has no Content-Length", head.status))?
        .1
        .parse()
        .map_err(|_| format!("chatterbox {} answer has a bad Content-Length", head.status))?;
    if length > MAX_BODY {
        return Err(format!(
            "chatterbox answer body is too large ({length} bytes)"
        ));
    }
    let mut body = buf[head_end..].to_vec();
    while body.len() < length {
        match reader.read(&mut tmp) {
            Ok(0) => {
                return Err(format!(
                    "chatterbox answer was truncated at {} of {length} bytes",
                    body.len()
                ));
            }
            Ok(n) => body.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(describe_io("reading the chatterbox answer", &e)),
        }
    }
    body.truncate(length);
    Ok(Response {
        status: head.status,
        reason: head.reason,
        headers: head.headers,
        body,
    })
}

/// POST one text to the sidecar and return its raw `audio/wav` body.
///
/// Any non-200 answer (409 busy, 400/413/415/422, 500, ...) and any answer
/// that is not `audio/wav` is an `Err` with a message safe to log.
pub fn say(target: &Target, text: &str) -> Result<Vec<u8>, String> {
    let body = format!("{{\"text\":\"{}\"}}", json::escape(text));
    let head = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        target.path,
        target.host,
        body.len()
    );
    let response = roundtrip(target, head.as_bytes(), body.as_bytes())?;
    if response.status != 200 {
        return Err(status_error(&response));
    }
    let ctype = response.header("content-type").unwrap_or("");
    let media_type = ctype.split(';').next().unwrap_or("").trim();
    if !media_type.eq_ignore_ascii_case("audio/wav") {
        return Err(format!(
            "chatterbox answered 200 with Content-Type {ctype:?}; expected audio/wav"
        ));
    }
    if response.body.is_empty() {
        return Err("chatterbox answered 200 with an empty body".to_string());
    }
    Ok(response.body)
}

fn roundtrip(target: &Target, head: &[u8], body: &[u8]) -> Result<Response, String> {
    let url = format!("http://{}{}", target.host, target.path);
    let mut stream = TcpStream::connect_timeout(&target.addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("chatterbox unreachable at {url}: {e}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    stream
        .write_all(head)
        .and_then(|()| stream.write_all(body))
        .and_then(|()| stream.flush())
        .map_err(|e| describe_io("sending the chatterbox request", &e))?;
    read_response(&mut stream)
}

fn status_error(response: &Response) -> String {
    let detail = json::string_field(&response.body, "error").unwrap_or_else(|| {
        let raw = String::from_utf8_lossy(&response.body).trim().to_string();
        if raw.is_empty() {
            response.reason.clone()
        } else {
            raw
        }
    });
    if response.status == 409 {
        format!("chatterbox busy (HTTP 409): {detail}")
    } else {
        format!("chatterbox returned HTTP {}: {detail}", response.status)
    }
}

fn describe_io(what: &str, e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => {
            format!("{what}: timed out ({e})")
        }
        _ => format!("{what}: {e}"),
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::find;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::time::Duration;

    /// A canned HTTP/1.1 answer with `Content-Length`.
    pub(crate) fn answer(status: u16, reason: &str, ctype: &str, body: &[u8]) -> Vec<u8> {
        let mut v = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\r\n",
            body.len()
        )
        .into_bytes();
        v.extend_from_slice(body);
        v
    }

    /// Serve one canned answer on `127.0.0.1:0`. Returns the `/say` URL and a
    /// receiver for the raw request bytes the client sent.
    pub(crate) fn fake_sidecar(answer: Vec<u8>) -> (String, mpsc::Receiver<Vec<u8>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let Ok((mut s, _)) = listener.accept() else {
                return;
            };
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            loop {
                if let Some(pos) = find(&buf, b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..pos]).into_owned();
                    let length = head
                        .split("\r\n")
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                v.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    if buf.len() >= pos + 4 + length {
                        break;
                    }
                }
                match s.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                    Err(_) => break,
                }
            }
            let _ = tx.send(buf);
            let _ = s.write_all(&answer);
            let _ = s.flush();
        });
        (format!("http://{addr}/say"), rx)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{answer, fake_sidecar};
    use super::*;
    use crate::wav::wav_bytes;
    use std::io::Cursor;

    #[test]
    fn loopback_urls_parse_and_the_rest_is_refused() {
        let t = parse_url(DEFAULT_URL).unwrap();
        assert_eq!(t.host, "127.0.0.1:7886");
        assert_eq!(t.addr, "127.0.0.1:7886".parse::<SocketAddr>().unwrap());
        assert_eq!(t.path, "/say");
        assert_eq!(
            parse_url("http://localhost:7886/say").unwrap().host,
            "127.0.0.1:7886"
        );
        let v6 = parse_url("http://[::1]:7886/say").unwrap();
        assert_eq!(v6.host, "[::1]:7886");
        assert_eq!(v6.addr, "[::1]:7886".parse::<SocketAddr>().unwrap());
        for bad in [
            "https://127.0.0.1:7886/say",
            "http://192.168.1.10:7886/say",
            "http://example.com:7886/say",
            "http://127.0.0.1:99999/say",
            "http://127.0.0.1:0/say",
            "http://user:pass@127.0.0.1:7886/say",
            "http://127.0.0.1:7886/say\r\nX: y",
            "127.0.0.1:7886/say",
        ] {
            assert!(parse_url(bad).is_err(), "should refuse {bad:?}");
        }
    }

    #[test]
    fn say_posts_json_and_returns_the_wav_bytes() {
        let wav = wav_bytes(&[0i16, 7, -7], 24_000);
        let (url, rx) = fake_sidecar(answer(200, "OK", "audio/wav", &wav));
        let cfg = ChatterboxConfig::new(url).unwrap();
        let got = say(&cfg.target, "Hi \"there\"").unwrap();
        assert_eq!(got, wav);

        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let pos = find(&req, b"\r\n\r\n").unwrap();
        let head = String::from_utf8_lossy(&req[..pos]).into_owned();
        let body = &req[pos + 4..];
        assert!(head.starts_with("POST /say HTTP/1.1\r\n"), "{head}");
        assert!(head.contains("\r\nHost: 127.0.0.1:"), "{head}");
        assert!(
            head.contains("\r\nContent-Type: application/json\r\n"),
            "{head}"
        );
        assert!(
            head.contains(&format!("\r\nContent-Length: {}\r\n", body.len())),
            "{head}"
        );
        assert_eq!(body, br#"{"text":"Hi \"there\""}"#);
    }

    #[test]
    fn a_busy_409_and_other_non_200_are_clear_errors() {
        let conflict = br#"{"error":"one Chatterbox generation is already in progress"}"#;
        let (url, _rx) = fake_sidecar(answer(
            409,
            "Conflict",
            "application/json; charset=utf-8",
            conflict,
        ));
        let cfg = ChatterboxConfig::new(url).unwrap();
        let err = say(&cfg.target, "Hi.").unwrap_err();
        assert!(err.contains("409"), "{err}");
        assert!(err.contains("busy"), "{err}");
        assert!(err.contains("already in progress"), "{err}");

        let big = br#"{"error":"body exceeds 16384 bytes"}"#;
        let (url, _rx) = fake_sidecar(answer(413, "Payload Too Large", "application/json", big));
        let cfg = ChatterboxConfig::new(url).unwrap();
        let err = say(&cfg.target, "Hi.").unwrap_err();
        assert!(err.contains("413"), "{err}");
        assert!(err.contains("body exceeds 16384 bytes"), "{err}");
    }

    #[test]
    fn a_200_that_is_not_audio_wav_is_refused() {
        let (url, _rx) = fake_sidecar(answer(200, "OK", "application/json", br#"{"ok":true}"#));
        let cfg = ChatterboxConfig::new(url).unwrap();
        let err = say(&cfg.target, "Hi.").unwrap_err();
        assert!(err.contains("application/json"), "{err}");
        assert!(err.contains("audio/wav"), "{err}");

        let (url, _rx) = fake_sidecar(answer(200, "OK", "audio/wav", b""));
        let cfg = ChatterboxConfig::new(url).unwrap();
        let err = say(&cfg.target, "Hi.").unwrap_err();
        assert!(err.contains("empty body"), "{err}");
    }

    #[test]
    fn an_unreachable_sidecar_is_an_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let cfg = ChatterboxConfig::new(format!("http://{addr}/say")).unwrap();
        let err = say(&cfg.target, "Hi.").unwrap_err();
        assert!(err.contains("unreachable"), "{err}");
        assert!(err.contains(&addr.to_string()), "{err}");
    }

    #[test]
    fn read_response_uses_content_length_and_refuses_broken_answers() {
        let mut ok = Cursor::new(
            b"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: 2\r\n\r\nabcd".to_vec(),
        );
        let r = read_response(&mut ok).unwrap();
        assert_eq!(r.status, 200);
        assert_eq!(r.header("content-type"), Some("audio/wav"));
        assert_eq!(r.body, b"ab");

        let mut no_length =
            Cursor::new(b"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\n\r\n".to_vec());
        assert!(read_response(&mut no_length)
            .unwrap_err()
            .contains("Content-Length"));

        let mut short = Cursor::new(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc".to_vec());
        assert!(read_response(&mut short).unwrap_err().contains("truncated"));

        let mut chunked = Cursor::new(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 1\r\n\r\nx".to_vec(),
        );
        assert!(read_response(&mut chunked)
            .unwrap_err()
            .contains("transfer-encoded"));

        let mut bad_line = Cursor::new(b"NOT HTTP\r\n\r\n".to_vec());
        assert!(read_response(&mut bad_line)
            .unwrap_err()
            .contains("status line"));

        let mut huge =
            Cursor::new(b"HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\n\r\n".to_vec());
        assert!(read_response(&mut huge).unwrap_err().contains("too large"));

        let mut closed = Cursor::new(Vec::new());
        assert!(read_response(&mut closed)
            .unwrap_err()
            .contains("closed the connection"));
    }

    #[test]
    fn parse_head_lowercases_header_names() {
        let head =
            parse_head("HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nX-RTF: 0.5")
                .unwrap();
        assert_eq!(head.status, 409);
        assert_eq!(head.reason, "Conflict");
        assert_eq!(
            head.headers,
            vec![
                ("content-type".to_string(), "application/json".to_string()),
                ("x-rtf".to_string(), "0.5".to_string()),
            ]
        );
        assert!(parse_head("HTTP/1.1 999 Nope").is_err());
        assert!(parse_head("HTTP/1.1 200 OK\r\nnot a header").is_err());
    }
}
