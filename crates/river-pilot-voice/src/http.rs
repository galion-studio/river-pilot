//! Minimal HTTP/1.1 for a loopback-only, single-purpose service. One request
//! per connection (`Connection: close`), no chunked bodies, no keep-alive.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

/// Largest request body the service reads; bigger is answered 413.
pub const MAX_BODY: usize = 16 * 1024;
/// Largest request head before the connection is refused.
pub const MAX_HEAD: usize = 16 * 1024;

#[derive(Debug, Clone)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
    /// The declared `Content-Length` exceeded [`MAX_BODY`]; the body was not read.
    pub too_large: bool,
    /// The `Origin` header as sent, when there is one.
    pub origin: Option<String>,
}

/// Origins the desktop window can come from: the Tauri webview origin and the
/// dev server. Only these are echoed in `Access-Control-Allow-Origin`, so
/// another page on this machine cannot read the answers or drive `/say`.
pub const APP_ORIGINS: [&str; 5] = [
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://127.0.0.1:1420",
    "http://localhost:1420",
];

/// The allowed origin to echo for this request's `Origin`, if it is one of
/// [`APP_ORIGINS`].
pub fn cors_allow_origin(origin: Option<&str>) -> Option<&'static str> {
    let o = origin?;
    APP_ORIGINS.iter().copied().find(|a| *a == o)
}

#[derive(Debug)]
pub enum ReadError {
    /// The peer closed or idled before a request arrived.
    Closed,
    /// Not an HTTP/1.1 request we can parse.
    Bad,
}

/// Read one request head and (unless too large) its body.
pub fn read_request(stream: &mut TcpStream) -> Result<Request, ReadError> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut tmp = [0u8; 2048];
    let head_end = loop {
        if let Some(pos) = find(&buf, b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > MAX_HEAD {
            return Err(ReadError::Bad);
        }
        match stream.read(&mut tmp) {
            Ok(0) => return Err(ReadError::Closed),
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(_) => return Err(ReadError::Closed),
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end - 4]).into_owned();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    if method.is_empty() || !path.starts_with('/') {
        return Err(ReadError::Bad);
    }
    let mut content_length: usize = 0;
    let mut origin: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            } else if k.trim().eq_ignore_ascii_case("origin") {
                origin = Some(v.trim().to_string());
            }
        }
    }
    if content_length > MAX_BODY {
        return Ok(Request {
            method,
            path,
            body: Vec::new(),
            too_large: true,
            origin,
        });
    }
    let mut body: Vec<u8> = buf[head_end..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&tmp[..n]),
            Err(_) => break,
        }
    }
    body.truncate(content_length);
    Ok(Request {
        method,
        path,
        body,
        too_large: false,
        origin,
    })
}

/// Drain an unread request body after answering early (413), so Windows does
/// not reset the connection and destroy the answer before the client reads it.
/// Reads at most 256 KiB with a short timeout; never blocks the caller long.
pub fn drain_request(stream: &mut TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let mut tmp = [0u8; 8192];
    let mut drained = 0usize;
    const CAP: usize = 256 * 1024;
    while drained < CAP {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => drained += n,
            Err(_) => break,
        }
    }
}

/// Answer a CORS preflight (`OPTIONS`) for the app's own origins: 204 with
/// the allow headers. An origin that is not the app gets a plain 204 and no
/// `Access-Control-Allow-Origin`, so its browser blocks the call.
pub fn write_preflight(stream: &mut TcpStream, origin: Option<&str>) -> std::io::Result<()> {
    let mut head = String::from("HTTP/1.1 204 No Content\r\nConnection: close\r\n");
    if let Some(o) = cors_allow_origin(origin) {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {o}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Max-Age: 600\r\nVary: Origin\r\n"
        ));
    }
    head.push_str("Content-Length: 0\r\n\r\n");
    stream.write_all(head.as_bytes())?;
    let _ = stream.flush();
    Ok(())
}

/// Write a complete response and flush. When `origin` is one of the app's own
/// origins, `Access-Control-Allow-Origin` is echoed so the window may read it.
pub fn write_response(
    stream: &mut TcpStream,
    status: u16,
    ctype: &str,
    body: &[u8],
    extra: &[(&str, &str)],
    origin: Option<&str>,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n",
        body.len()
    );
    if let Some(o) = cors_allow_origin(origin) {
        head.push_str("Access-Control-Allow-Origin: ");
        head.push_str(o);
        head.push_str("\r\nVary: Origin\r\n");
    }
    for (k, v) in extra {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    let _ = stream.flush();
    Ok(())
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn parses_a_post_head_and_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let t = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let _ = s.write_all(
                b"POST /say HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 20\r\n\r\n{\"text\":\"Hi there.\"}",
            );
        });
        let mut c = TcpStream::connect(addr).unwrap();
        let req = read_request(&mut c).unwrap();
        t.join().unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/say");
        assert!(!req.too_large);
        assert_eq!(req.body, b"{\"text\":\"Hi there.\"}");
    }

    #[test]
    fn oversized_body_is_flagged_not_read() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let t = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let _ = s.write_all(b"POST /say HTTP/1.1\r\nContent-Length: 999999\r\n\r\n");
        });
        let mut c = TcpStream::connect(addr).unwrap();
        let req = read_request(&mut c).unwrap();
        t.join().unwrap();
        assert!(req.too_large);
        assert!(req.body.is_empty());
    }
}
