use std::sync::LazyLock;

use futures_util::future::join;
use nsh_core::{prelude::*, time::unix_ms};
use regex::Regex;
use serde_json::Value;

use crate::{
    auth::text,
    http,
    index::timestamp,
    library, localize,
    media::image_url,
    sync::with_live_ticket,
    urls::{PLAY, PLAY_REFERER},
};

const PROFILE: &str = "https://profile.xboxlive.com/users/me/profile/settings?settings=Gamertag,ModernGamertag,Gamerscore,GameDisplayPicRaw,AccountTier,Bio,Location,XboxOneRep";
const PRESENCE: &str = "https://userpresence.xboxlive.com/users/me?level=all";
const PEOPLE: &str = "https://peoplehub.xboxlive.com/users/me/people";
const PAGE: usize = 8;
const FAILED: &str = "social.failed";
const PRIVATE: &str = "social.restricted";

#[derive(JsObject)]
pub struct SocialPlayer {
    gamertag: Option<String>,
    avatar: Option<String>,
    score: Option<u32>,
    online: Option<bool>,
    activity: Option<String>,
}

#[derive(JsObject)]
pub struct SocialProfile {
    player: SocialPlayer,
    bio: Option<String>,
    location: Option<String>,
    tier: Option<String>,
    reputation: Option<String>,
    partial: bool,
}

#[derive(JsObject)]
struct Capture {
    title: String,
    caption: Option<String>,
    date: Option<f64>,
    duration: Option<u32>,
    url: Option<String>,
    expires: Option<f64>,
}

#[derive(JsObject)]
pub struct CapturePage {
    items: Vec<Capture>,
    more: bool,
}

fn context(account: &str, lang: &str) -> Result<&'static str, String> {
    if library::read(|index| {
        index.meta["settings"]["online"] != false
            && index.meta["account"]["xuid"] == account
            && !account.is_empty()
    }) != Some(true)
    {
        return Err("auth.cancelled".into());
    }
    localize::region(lang)
}

async fn get(
    url: &str,
    version: &str,
    xbl: &str,
    locale: &str,
    limit: usize,
) -> Result<Value, String> {
    let request = HttpRequest::get(url)
        .header("Origin", PLAY)
        .header("Referer", PLAY_REFERER)
        .header("Authorization", xbl)
        .header("Accept", "application/json")
        .header("Accept-Language", locale)
        .header("x-xbl-contract-version", version);
    let (status, body) = http::limited(request, 7, limit).await.map_err(|_| FAILED)?;
    match status {
        200 if !body.is_empty() => serde_json::from_slice(&body).map_err(|_| FAILED.into()),
        401 => Err("HTTP 401".into()), // with_live_ticket can renew a stale ticket once.
        200 | 204 | 403 => Err(PRIVATE.into()),
        _ => Err(FAILED.into()),
    }
}

fn number(value: &Value) -> Option<u32> {
    value
        .as_u64()
        .and_then(|n| n.try_into().ok())
        .or_else(|| text(value)?.parse().ok())
}

fn avatar(value: &Value) -> Option<String> {
    let url = text(value)?;
    image_url(url.strip_prefix("http:").unwrap_or(url))
}

fn online(value: &Value) -> Option<bool> {
    match text(value)? {
        s if s.eq_ignore_ascii_case("online") => Some(true),
        s if s.eq_ignore_ascii_case("offline") => Some(false),
        _ => None,
    }
}

fn current_title(record: &Value) -> Option<String> {
    if online(&record["state"]) != Some(true) {
        return None;
    }
    let (device, title) = record["devices"]
        .as_array()?
        .iter()
        .flat_map(|d| {
            d["titles"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |t| (d, t))
        })
        .filter(|(_, t)| {
            text(&t["state"]).is_some_and(|s| s.eq_ignore_ascii_case("active"))
                && text(&t["name"]).is_some()
                && number(&t["id"]) != Some(750323071) // Xbox Home
                && t["isGame"] != false
        })
        .max_by_key(|(_, t)| {
            let main = text(&t["placement"])
                .is_some_and(|s| s.eq_ignore_ascii_case("full") || s.eq_ignore_ascii_case("fill"));
            (main, text(&t["timestamp"]))
        })?;
    let name = text(&title["name"])?;
    let mut label = name.to_owned();
    for value in [&title["activity"]["richPresence"], &device["type"]] {
        if let Some(info) = text(value).filter(|s| *s != name) {
            label.push_str(" · ");
            label.push_str(info);
        }
    }
    Some(label)
}

fn owner(value: &Value, account: &str) -> bool {
    value == account
        || value
            .as_u64()
            .is_some_and(|id| account.parse::<u64>() == Ok(id))
}

fn profile(
    account: &str,
    profile: Result<Value, String>,
    presence: Result<Value, String>,
) -> Result<SocialProfile, String> {
    let user = profile.as_ref().ok().map(|p| &p["profileUsers"][0]);
    let record = presence
        .as_ref()
        .ok()
        .filter(|p| text(&p["state"]).is_some());
    if user.is_some_and(|u| !u.is_null() && !owner(&u["id"], account))
        || record.is_some_and(|p| !owner(&p["xuid"], account))
    {
        return Err("account.mismatch".into());
    }
    let settings = user
        .and_then(|u| u["settings"].as_array())
        .filter(|s| !s.is_empty());
    if settings.is_none() && record.is_none() {
        return Err(profile
            .err()
            .or_else(|| presence.err())
            .unwrap_or_else(|| PRIVATE.into()));
    }
    let setting = |key: &str| {
        settings
            .into_iter()
            .flatten()
            .find(|s| s["id"] == key)
            .map(|s| &s["value"])
            .unwrap_or(&Value::Null)
    };
    Ok(SocialProfile {
        player: SocialPlayer {
            gamertag: text(setting("Gamertag"))
                .or_else(|| text(setting("ModernGamertag")))
                .map(str::to_owned),
            avatar: avatar(setting("GameDisplayPicRaw")),
            score: number(setting("Gamerscore")),
            online: record.and_then(|r| online(&r["state"])),
            activity: record.and_then(current_title),
        },
        bio: text(setting("Bio")).map(str::to_owned),
        location: text(setting("Location")).map(str::to_owned),
        tier: text(setting("AccountTier")).map(str::to_owned),
        reputation: text(setting("XboxOneRep")).map(str::to_owned),
        partial: settings.is_none() || record.is_none(),
    })
}

fn person(item: &Value) -> Option<SocialPlayer> {
    let gamertag = text(&item["gamertag"]).or_else(|| text(&item["modernGamertag"]))?;
    let online = online(&item["presenceState"]);
    let activity = item["presenceDetails"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| online != Some(false) && d["IsGame"] == true)
        .filter_map(|d| Some((d["IsPrimary"] == true, text(&d["PresenceText"])?)))
        .max_by_key(|(primary, _)| *primary)
        .map(|(_, activity)| activity)
        .or_else(|| text(&item["presenceText"]));
    Some(SocialPlayer {
        gamertag: Some(gamertag.to_owned()),
        avatar: avatar(&item["displayPicRaw"]),
        score: number(&item["gamerScore"]),
        online,
        activity: activity.map(str::to_owned),
    })
}

// The signed query must reach the browser unchanged. Only Xbox capture CDNs are allowed.
fn capture_url(uri: &str) -> bool {
    static CDN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^https://(?:gameclips|screenshots)content(?:-[a-z0-9]+)?(?:\.media)?\.xboxlive\.com/[^\s\\\p{Cc}]+$").unwrap()
    });
    uri.len() <= 8192 && CDN.is_match(uri)
}

fn captures(
    data: &Value,
    account: &str,
    title: Option<u32>,
    clips: bool,
    now: i64,
) -> Result<CapturePage, String> {
    let (key, uris, date) = if clips {
        ("gameClips", "gameClipUris", "dateRecorded")
    } else {
        ("screenshots", "screenshotUris", "dateTaken")
    };
    let rows = data[key].as_array().ok_or(FAILED)?;
    let mut items = Vec::with_capacity(rows.len().min(PAGE));
    for row in rows.iter().take(PAGE) {
        if !owner(&row["xuid"], account) || title.is_some() && number(&row["titleId"]) != title {
            return Err(FAILED.into());
        }
        let source = row[uris].as_array().into_iter().flatten().find_map(|u| {
            let uri = text(&u["uri"])?;
            let expires = timestamp(&u["expiration"]);
            (expires.is_none_or(|t| t > now) && capture_url(uri)).then_some((uri, expires))
        });
        items.push(Capture {
            title: text(&row["titleName"]).ok_or(FAILED)?.to_owned(),
            caption: text(&row["userCaption"]).map(str::to_owned),
            date: timestamp(&row[date])
                .or_else(|| timestamp(&row["datePublished"]))
                .map(|t| t as f64),
            duration: number(&row["durationInSeconds"]),
            url: source.map(|(url, _)| url.to_owned()),
            expires: source.and_then(|(_, t)| t).map(|t| t as f64),
        });
    }
    Ok(CapturePage {
        items,
        more: rows.len() > PAGE,
    })
}

fn title_id(id: &str) -> Result<u32, String> {
    id.parse::<u32>()
        .ok()
        .filter(|id| *id != 0)
        .ok_or_else(|| FAILED.into())
}

/// Xbox network data visible to the active account.
#[module]
pub struct Social;

#[module]
impl Social {
    /// Combine the profile and current presence, allowing either to be private.
    pub async fn card(account: String, lang: String) -> Result<SocialProfile, String> {
        let locale = context(&account, &lang)?;
        with_live_ticket(async |xuid, xbl| {
            let (settings, presence) = join(
                get(PROFILE, "2", xbl, locale, 128_000),
                get(PRESENCE, "3", xbl, locale, 256_000),
            )
            .await;
            profile(xuid, settings, presence)
        })
        .await
    }

    /// List friends, recent players or friends who played the specified title.
    pub async fn people(
        account: String,
        lang: String,
        group: String,
        title: Option<String>,
    ) -> Result<Vec<SocialPlayer>, String> {
        let locale = context(&account, &lang)?;
        let url = match (group.as_str(), title.as_deref()) {
            ("friends", None) => format!(
                "{PEOPLE}/friends/decoration/detail,preferredColor,presenceDetail,multiplayerSummary"
            ),
            ("recent", None) => format!("{PEOPLE}/recentplayers"),
            ("played", Some(id)) => format!(
                "{PEOPLE}/playedTitle({})/decoration/presenceDetail,titleHistory",
                title_id(id)?
            ),
            _ => return Err(FAILED.into()),
        };
        let data =
            with_live_ticket(async |_, xbl| get(&url, "7", xbl, locale, 8_000_000).await).await?;
        let rows = data["people"].as_array().ok_or(FAILED)?;
        let mut players: Vec<_> = rows
            .iter()
            .filter(|p| {
                group != "played" || p["detail"]["isFriend"] != false && p["isFriend"] != false
            })
            .filter_map(person)
            .collect();
        if group != "recent" {
            players.sort_by_key(|p| p.online != Some(true));
        }
        Ok(players)
    }

    /// Load one page of personal clips or screenshots. Media links expire; do not persist them.
    pub async fn captures(
        account: String,
        lang: String,
        clips: bool,
        title: Option<String>,
        page: u32,
    ) -> Result<CapturePage, String> {
        let locale = context(&account, &lang)?;
        let title = title.as_deref().map(title_id).transpose()?;
        let path = title.map(|id| format!("/titles/{id}")).unwrap_or_default();
        let (host, kind, version) = if clips {
            ("gameclipsmetadata.xboxlive.com", "clips", "1")
        } else {
            ("screenshotsmetadata.xboxlive.com", "screenshots", "5")
        };
        let start = page.checked_mul(PAGE as u32).ok_or(FAILED)?;
        // One extra row distinguishes an exact last page from a full page with more captures.
        let url = format!(
            "https://{host}/users/me{path}/{kind}?skipItems={start}&maxItems={}",
            PAGE + 1
        );
        let data =
            with_live_ticket(async |_, xbl| get(&url, version, xbl, locale, 512_000).await).await?;
        captures(&data, &account, title, clips, unix_ms() as i64)
    }
}

#[cfg(test)]
#[path = "../tests/unit/social.rs"]
mod tests;
