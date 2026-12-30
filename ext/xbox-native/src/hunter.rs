use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;
use url::Url;

fn valid_key(key: &str) -> bool {
    let Some((title, rest)) = key.split_once(':') else {
        return false;
    };
    let Some((scid, id)) = rest.split_once(':') else {
        return false;
    };
    title.starts_with(|c: char| c.is_ascii_digit() && c != '0')
        && title.parse::<u32>().is_ok()
        && !id.is_empty()
        && [scid, id].iter().all(|s| {
            s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
}

fn valid_link(link: &str) -> bool {
    // Check the raw authority before the URL parser normalizes extra slashes or credentials.
    static GUIDE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^https://(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}(?::[0-9]{1,5})?(?:[/?#]|$)").unwrap()
    });
    link.len() <= 2048 && GUIDE.is_match(link) && !link.contains(|ch: char| {
        ch.is_control()
            || ch.is_whitespace()
            || matches!(ch, '\\' | '\u{feff}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
        && Url::parse(link)
            .is_ok_and(|u| u.port() != Some(0) && u.domain().is_some_and(|host| host.len() <= 253))
}

// The Xbox response, especially secret names and images, is never part of a backup.
pub(crate) fn valid(value: &Value) -> bool {
    let (Some(owner), Some(marks)) = (value["xuid"].as_str(), value["marks"].as_object()) else {
        return false;
    };
    value.as_object().is_some_and(|v| v.len() == 4)
        && (if owner.is_empty() {
            marks.is_empty()
        } else {
            owner.bytes().all(|b| b.is_ascii_digit()) && owner.parse::<u64>().is_ok_and(|n| n > 0)
        })
        && ["day", "month"]
            .iter()
            .all(|k| value[*k].as_u64().is_some_and(|n| n <= 9999999))
        && marks.len() <= 2000
        && marks.iter().all(|(k, mark)| {
            valid_key(k)
                && mark.as_object().is_some_and(|fields| {
                    !fields.is_empty()
                        && fields.iter().all(|(name, v)| match name.as_str() {
                            "favorite" | "pinned" => v == true,
                            "note" => v.as_str().is_some_and(|s| {
                                !s.trim().is_empty() && s.encode_utf16().count() <= 2000
                            }),
                            "link" => v.as_str().is_some_and(valid_link),
                            _ => false,
                        })
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn profile_accepts_only_personal_data_and_https_guides() {
        let mut data = json!({"xuid":"456", "day":0, "month":1000, "marks":{
            "42::3":{"note":"Last lap", "favorite":true}, "42:scid:3":{"pinned":true, "link":"https://example.org/a?q=x#b"}
        }});
        assert!(valid(&data));
        for bad in [
            "javascript:alert()",
            "http://example.org/",
            "https://name@example.org",
            "https://@example.org",
            "https:///user@example.org",
            "https://example.org:0/",
            "https://example.org/\u{202e}evil",
            "https://a..example.org",
            "https://example.org\\@other.net",
            "https://example.org/a\nb",
            "https://",
            "https://127.0.0.1/",
        ] {
            data["marks"]["42:scid:3"]["link"] = json!(bad);
            assert!(!valid(&data), "{bad}");
        }
        data["marks"] = json!({"42::3":{"name":"Network data"}});
        assert!(!valid(&data));
        data["marks"] = json!({"__proto__":{"pinned":true}});
        assert!(!valid(&data));
        data["xuid"] = json!("");
        data["marks"] = json!({"42::3":{"pinned":true}});
        assert!(!valid(&data));
        data["marks"] = json!({});
        assert!(valid(&data));
        data["day"] = json!(-10);
        assert!(!valid(&data));
    }
}
