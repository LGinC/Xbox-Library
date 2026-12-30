use std::sync::LazyLock;

use futures_util::future::{AbortRegistration, Abortable};
use nsh_core::prelude::*;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use regex::{Captures, Regex};
use serde_json::Value;

use crate::{
    auth::text,
    backcompat::{live_pages, live_request},
    http::public_text,
    index::timestamp,
    media::image_url,
    sync::with_live_ticket,
    urls::{ACHIEVEMENTS, TRUE_ACHIEVEMENTS},
    xbox::xbox_json,
};

#[derive(JsObject)]
pub struct Achievement {
    id: Option<String>,
    service_config_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    secret: bool,
    secret_name: Option<String>,
    secret_description: Option<String>,
    secret_icon: Option<String>,
    rarity: Option<f64>,
    unobtainable: bool,
    points: Option<u32>,
    unlocked: bool,
    unlocked_at: Option<f64>,
}

fn achievement(item: &Value) -> Result<Achievement, String> {
    let unlocked = item["progressState"] == "Achieved" && item["isRevoked"] != true;
    let secret = !unlocked && item["isSecret"] == true;
    let name = text(&item["name"]);
    if !secret && name.is_none() {
        return Err("sync.incomplete".into());
    }
    let description = if unlocked {
        text(&item["description"])
    } else {
        text(&item["lockedDescription"]).or_else(|| text(&item["description"]))
    };
    let mut icon = item["mediaAssets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|asset| asset["type"] == "Icon")
        .filter_map(|asset| asset["url"].as_str().map(str::trim))
        .find_map(|url| image_url(url.strip_prefix("http:").unwrap_or(url)));
    // Ordinary list and guide consumers see no spoiler, even if Xbox supplied it.
    let secret_icon = if secret { icon.take() } else { None };
    let percentage = &item["rarity"]["currentPercentage"];
    let rarity = percentage
        .as_f64()
        .or_else(|| percentage.as_str()?.parse().ok())
        .filter(|value| (0.0..=100.0).contains(value));
    let points = item["rewards"]
        .as_array()
        .and_then(|rewards| rewards.iter().find(|r| r["type"] == "Gamerscore"))
        .and_then(|r| {
            let value = &r["value"];
            value
                .as_str()
                .and_then(|s| s.parse().ok())
                .or_else(|| value.as_u64()?.try_into().ok())
        });
    let unlocked_at = if unlocked {
        timestamp(&item["progression"]["timeUnlocked"])
            .filter(|ms| (1..=8_640_000_000_000_000).contains(ms))
            .map(|ms| ms as f64)
    } else {
        None
    };
    Ok(Achievement {
        id: text(&item["id"])
            .map(str::to_owned)
            .or_else(|| item["id"].as_u64().map(|id| id.to_string())),
        service_config_id: text(&item["serviceConfigId"]).map(str::to_owned),
        name: name.filter(|_| !secret).map(str::to_owned),
        description: description.filter(|_| !secret).map(str::to_owned),
        icon,
        secret,
        secret_name: name.filter(|_| secret).map(str::to_owned),
        secret_description: description.filter(|_| secret).map(str::to_owned),
        secret_icon,
        rarity,
        unobtainable: item["isUnobtainable"] == true || item["isObtainable"] == false,
        points,
        unlocked,
        unlocked_at,
    })
}

async fn guide_name(xuid: &str, xbl: &str, scid: &str, id: &str) -> Result<String, String> {
    for key in [scid, id] {
        if key.is_empty()
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("sync.incomplete".into());
        }
    }
    let url = format!("{ACHIEVEMENTS}/users/xuid({xuid})/achievements/{scid}/{id}");
    let data = xbox_json(live_request(url, xbl, "en-US")).await?;
    let item = data.get("achievement").unwrap_or(&data["achievements"][0]);
    text(&item["name"])
        .map(str::to_owned)
        .ok_or_else(|| "sync.incomplete".into())
}

fn key(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut space = false;
    for ch in text.chars() {
        if matches!(ch, '™' | '®' | '©') {
            continue;
        }
        if ch.is_whitespace() {
            space = !result.is_empty();
        } else {
            if space {
                result.push(' ');
                space = false;
            }
            result.push(ch);
        }
    }
    result.to_lowercase()
}

fn link_text(html: &str) -> String {
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"<[^>]*>|&(?:#(?:[xX][0-9a-fA-F]+|[0-9]+)|quot|apos|nbsp|amp|lt|gt|trade|reg|copy);",
        )
        .unwrap()
    });
    let text = MARKUP.replace_all(html, |m: &Captures<'_>| match &m[0] {
        "&quot;" => "\"".into(),
        "&apos;" => "'".into(),
        "&nbsp;" => " ".into(),
        "&amp;" => "&".into(),
        "&lt;" => "<".into(),
        "&gt;" => ">".into(),
        entity if entity.starts_with("&#") => {
            let digits = &entity[2..entity.len() - 1];
            let code = if let Some(hex) = digits.strip_prefix(['x', 'X']) {
                u32::from_str_radix(hex, 16)
            } else {
                digits.parse()
            };
            code.ok()
                .and_then(char::from_u32)
                .unwrap_or(char::REPLACEMENT_CHARACTER)
                .to_string()
        }
        _ => String::new(),
    });
    key(&text)
}

// Xbox and TrueAchievements use different IDs. Both names must match in the same row.
fn guide_link(html: &str, game: &str, name: &str) -> Option<String> {
    static ROW: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<tr\b[^>]*>.*?</tr>").unwrap());
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?is)<a\b[^>]*\shref\s*=\s*["']?([^\s"'>]+)[^>]*>(.*?)</a>"#).unwrap()
    });
    static PATH: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^/a[0-9]+/[a-zA-Z0-9_-]+$").unwrap());
    let game = key(game);
    let name = key(name);
    let mut found = None;
    for row in ROW.find_iter(html) {
        let mut same_game = false;
        let mut matches = Vec::new();
        for link in LINK.captures_iter(row.as_str()) {
            let href = link.get(1)?.as_str();
            let href = if href
                .get(..TRUE_ACHIEVEMENTS.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(TRUE_ACHIEVEMENTS))
            {
                &href[TRUE_ACHIEVEMENTS.len()..]
            } else {
                href
            };
            let path = href.split(['?', '#']).next()?;
            if path.starts_with("/game/") {
                same_game |= link_text(&link[2]) == game;
            } else if PATH.is_match(path) && link_text(&link[2]) == name {
                matches.push(path);
            }
        }
        if same_game {
            for path in matches {
                if found.replace(path).is_some_and(|previous| previous != path) {
                    return None;
                }
            }
        }
    }
    found.map(|path| format!("{TRUE_ACHIEVEMENTS}{path}"))
}

// Keep encodeURIComponent's escaping for search terms and text fragments.
const ESCAPE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~')
    .remove(b'!')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

fn game_link(game: &str) -> String {
    static SEPARATOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());
    let title = game.replace(['™', '®', '©', '\'', '’'], "");
    let slug = SEPARATOR.replace_all(&title, "-");
    format!(
        "{TRUE_ACHIEVEMENTS}/game/{}/achievements",
        utf8_percent_encode(slug.trim_matches('-'), ESCAPE)
    )
}

pub(crate) async fn guide(
    game: &str,
    item: Achievement,
    lang: &str,
    signal: AbortRegistration,
) -> String {
    let mut name = item.name;
    if (name.is_none() || lang != "en")
        && let (Some(scid), Some(id)) = (item.service_config_id, item.id)
        && !signal.handle().is_aborted()
    {
        // Ticket renewal can write to the keyring; never drop it mid-write.
        name = with_live_ticket(async |xuid, xbl| guide_name(xuid, xbl, &scid, &id).await)
            .await
            .ok()
            .or(name);
    }
    let Some(name) = name else {
        return game_link(game);
    };
    let mut search = format!(
        "{TRUE_ACHIEVEMENTS}/xbox-achievements.aspx?startswith={}",
        utf8_percent_encode(&name, ESCAPE)
    );
    if let Some(points) = item.points {
        use std::fmt::Write;
        write!(search, "&gamerscore={points}").unwrap();
    }
    if let Ok(Ok(html)) = Abortable::new(public_text(&search, 2_000_000), signal).await
        && let Some(url) = guide_link(&html, game, &name)
    {
        return url;
    }
    format!("{search}#:~:text={}", utf8_percent_encode(game, ESCAPE))
}

pub(crate) async fn load(
    xuid: &str,
    xbl: &str,
    title: u32,
    locale: &str,
) -> Result<Vec<Achievement>, String> {
    let url = format!(
        "{ACHIEVEMENTS}/users/xuid({xuid})/achievements?titleId={title}&types=Persistent&maxItems=100"
    );
    let mut items = Vec::new();
    live_pages(&url, "achievements", xbl, locale, |response, _| {
        let page = response["achievements"].as_array().unwrap();
        items.reserve(page.len());
        for item in page {
            items.push(achievement(item)?);
        }
        Ok(())
    })
    .await?;
    Ok(items)
}

#[cfg(test)]
#[path = "../tests/unit/achievements.rs"]
mod tests;
