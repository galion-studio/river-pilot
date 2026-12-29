//! Just enough JSON for one request body: read one string field out of a flat
//! object. The service has no other JSON input, so no parser library is pulled in.

/// Read the string value of `key` from a JSON object body. Returns `None` when
/// the body is not an object, the key is missing, or the value is not a string.
pub fn string_field(body: &[u8], key: &str) -> Option<String> {
    let text = std::str::from_utf8(body).ok()?;
    let trimmed = text.trim_start();
    if !trimmed.starts_with('{') {
        return None;
    }
    let pat = format!("\"{}\"", key);
    let mut from = 0;
    loop {
        let rel = text[from..].find(&pat)?;
        let kpos = from + rel;
        from = kpos + pat.len();
        // A key sits at a member position: after `{` or `,` (whitespace allowed).
        // This skips the same text appearing inside a string value.
        let before = text[..kpos].trim_end();
        if !(before.ends_with('{') || before.ends_with(',')) {
            continue;
        }
        let rest = text[from..].trim_start();
        let Some(rest) = rest.strip_prefix(':') else {
            continue;
        };
        let rest = rest.trim_start();
        let rest = rest.strip_prefix('"')?;
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => {
                    // A member's value is followed by the next member or the end
                    // of the object; anything else means the JSON is malformed.
                    return match chars.clone().find(|c| !c.is_whitespace()) {
                        Some('}') | Some(',') => Some(out),
                        _ => None,
                    };
                }
                '\\' => match chars.next()? {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    '/' => out.push('/'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000C}'),
                    'u' => {
                        let code = hex4(&mut chars)?;
                        let decoded = match code {
                            // A high surrogate pairs with a following `\uDC00`-`\uDFFF`.
                            0xD800..=0xDBFF => {
                                let mut look = chars.clone();
                                let paired = if look.next() == Some('\\')
                                    && look.next() == Some('u')
                                {
                                    match hex4(&mut look) {
                                        Some(lo) if (0xDC00..=0xDFFF).contains(&lo) => {
                                            let cp =
                                                0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00);
                                            chars = look;
                                            char::from_u32(cp)
                                        }
                                        _ => None,
                                    }
                                } else {
                                    None
                                };
                                paired.unwrap_or('\u{FFFD}')
                            }
                            // A lone low surrogate is not a scalar value.
                            0xDC00..=0xDFFF => '\u{FFFD}',
                            c => char::from_u32(c).unwrap_or('\u{FFFD}'),
                        };
                        out.push(decoded);
                    }
                    _ => return None,
                },
                c => out.push(c),
            }
        }
        return None;
    }
}

/// Four hex digits of a `\uXXXX` escape.
fn hex4(chars: &mut std::str::Chars<'_>) -> Option<u32> {
    let mut code = 0u32;
    for _ in 0..4 {
        let h = chars.next()?;
        code = code * 16 + h.to_digit(16)?;
    }
    Some(code)
}

/// Read a boolean value (`true` / `false`) of `key` from a JSON object body.
/// Returns `None` when the body is not an object, the key is missing, or the
/// value is not a bare boolean.
pub fn bool_field(body: &[u8], key: &str) -> Option<bool> {
    let text = std::str::from_utf8(body).ok()?;
    if !text.trim_start().starts_with('{') {
        return None;
    }
    let pat = format!("\"{}\"", key);
    let mut from = 0;
    loop {
        let rel = text[from..].find(&pat)?;
        let kpos = from + rel;
        from = kpos + pat.len();
        // A key sits at a member position: after `{` or `,` (whitespace allowed).
        // This skips the same text appearing inside a string value.
        let before = text[..kpos].trim_end();
        if !(before.ends_with('{') || before.ends_with(',')) {
            continue;
        }
        let rest = text[from..].trim_start();
        let Some(rest) = rest.strip_prefix(':') else {
            continue;
        };
        let rest = rest.trim_start();
        let (value, after) = match rest.strip_prefix("true") {
            Some(r) => (true, r),
            None => (false, rest.strip_prefix("false")?),
        };
        // The literal must end the body or be followed by whitespace, `,` or `}`.
        return match after.chars().next() {
            None => Some(value),
            Some(c) if c.is_whitespace() || c == ',' || c == '}' => Some(value),
            Some(_) => None,
        };
    }
}

/// Escape a string for a JSON value (quotes, backslashes, controls).
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plain_and_escaped_strings() {
        assert_eq!(
            string_field(br#"{"text":"Hi there."}"#, "text").as_deref(),
            Some("Hi there.")
        );
        assert_eq!(
            string_field(br#"{ "text" : "say \"hi\" \\ now" }"#, "text").as_deref(),
            Some("say \"hi\" \\ now")
        );
        assert_eq!(string_field(br#"{"other":"x"}"#, "text"), None);
        assert_eq!(string_field(b"not json", "text"), None);
        assert_eq!(string_field(br#"{"text":5}"#, "text"), None);
    }

    #[test]
    fn reads_true_and_false() {
        assert_eq!(bool_field(br#"{"muted":true}"#, "muted"), Some(true));
        assert_eq!(bool_field(br#"{ "muted" : false }"#, "muted"), Some(false));
        assert_eq!(bool_field(br#"{"muted":true}"#, "open"), None);
        assert_eq!(bool_field(b"not json", "muted"), None);
    }

    #[test]
    fn bool_field_refuses_non_booleans_and_missing_keys() {
        assert_eq!(bool_field(br#"{"muted":"true"}"#, "muted"), None);
        assert_eq!(bool_field(br#"{"muted":1}"#, "muted"), None);
        assert_eq!(bool_field(br#"{"muted":null}"#, "muted"), None);
        assert_eq!(bool_field(br#"{"muted":truex}"#, "muted"), None);
        assert_eq!(bool_field(br#"{}"#, "muted"), None);
    }

    #[test]
    fn bool_field_ignores_the_key_text_inside_a_string_value() {
        let body = br#"{"text":"say \"muted\": true","muted":false}"#;
        assert_eq!(bool_field(body, "muted"), Some(false));
    }

    #[test]
    fn string_field_reads_the_key_only_at_a_member_position() {
        // "text" inside a note's value must not shadow the real member.
        assert_eq!(
            string_field(br#"{"note":"text","text":"Hi."}"#, "text").as_deref(),
            Some("Hi.")
        );
        assert_eq!(
            string_field(br#"{"note":"say \"text\": 5","text":"Hi."}"#, "text").as_deref(),
            Some("Hi.")
        );
        // A flat /health object still parses.
        let health = br#"{"ok":true,"service":"river-pilot-voice","version":"0.1.0","state":"ready","mouth":"piper","mic":"open","voice":"en_US-ljspeech-medium","sample_rate":24000,"requests":13,"uptime_s":13}"#;
        assert_eq!(string_field(health, "mic").as_deref(), Some("open"));
        assert_eq!(
            string_field(br#"{"text":"Hi.","muted":true}"#, "text").as_deref(),
            Some("Hi.")
        );
    }

    #[test]
    fn string_field_refuses_unclosed_or_malformed_objects() {
        assert_eq!(string_field(br#"{"text":"Hi.""#, "text"), None);
        assert_eq!(string_field(br#"{"text":"Hi."x}"#, "text"), None);
        assert_eq!(string_field(br#"{"text":5}"#, "text"), None);
        assert_eq!(string_field(br#"{"note":"text"}"#, "text"), None);
    }

    #[test]
    fn unicode_surrogate_pairs_decode_to_one_char() {
        assert_eq!(
            string_field(br#"{"text":"Hello \ud83d\ude00 world."}"#, "text").as_deref(),
            Some("Hello \u{1F600} world.")
        );
        assert_eq!(
            string_field(br#"{"text":"\u0041\u00e9"}"#, "text").as_deref(),
            Some("A\u{00E9}")
        );
    }

    #[test]
    fn lone_surrogates_become_replacement_characters() {
        assert_eq!(
            string_field(br#"{"text":"a\ud83db"}"#, "text").as_deref(),
            Some("a\u{FFFD}b")
        );
        assert_eq!(
            string_field(br#"{"text":"a\ude00b"}"#, "text").as_deref(),
            Some("a\u{FFFD}b")
        );
        assert_eq!(
            string_field(br#"{"text":"\ud83d\ud83d"}"#, "text").as_deref(),
            Some("\u{FFFD}\u{FFFD}")
        );
    }

    #[test]
    fn escapes_round_trip() {
        let s = "a \"quoted\" \\ line\nnext";
        let body = format!("{{\"text\":\"{}\"}}", escape(s));
        assert_eq!(string_field(body.as_bytes(), "text").as_deref(), Some(s));
    }
}
