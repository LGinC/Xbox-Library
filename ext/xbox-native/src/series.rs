use std::collections::{HashMap, HashSet};

use nsh_core::prelude::*;
use serde_json::{Value, json};
use time::{Date, Month, OffsetDateTime};

use crate::{backup, gamepass, igdb, products};

fn text(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && !s.chars().any(char::is_control)
        && s.encode_utf16().count() <= limit
}

fn release(s: &str) -> bool {
    if !s.is_ascii() || !matches!(s.len(), 4 | 10) {
        return false;
    }
    let Ok(year @ 1950..=2199) = s[..4].parse::<i32>() else {
        return false;
    };
    if s.len() == 4 {
        return true;
    }
    let Some(month) = s[5..7]
        .parse::<u8>()
        .ok()
        .and_then(|m| Month::try_from(m).ok())
    else {
        return false;
    };
    s[8..]
        .parse()
        .ok()
        .and_then(|d| Date::from_calendar_date(year, month, d).ok())
        .is_some_and(|date| date.to_string() == s)
}

fn local_id(id: &str) -> bool {
    backup::safe_key(id) && text(id, 512)
}

fn valid_link(link: &str) -> bool {
    link.strip_prefix("g:").is_some_and(local_id)
        || link
            .strip_prefix("p:")
            .is_some_and(|id| products::valid_id(id) && !id.bytes().any(|b| b.is_ascii_lowercase()))
}

// Only the user's choices are portable. Never accept cached ownership, status or statistics.
pub(crate) fn valid(value: &Value) -> bool {
    let Some(series) = value.as_array() else {
        return false;
    };
    let mut names = HashSet::new();
    let mut count = 0;
    series.len() <= 100
        && series.iter().all(|group| {
            let (Some(name), Some(works)) = (group["name"].as_str(), group["works"].as_array())
            else {
                return false;
            };
            count += works.len();
            let mut titles = HashSet::new();
            let mut links = HashSet::new();
            group.as_object().is_some_and(|o| o.len() == 3)
                && group["story"].is_boolean()
                && text(name, 80)
                && names.insert(name.to_lowercase())
                && works.len() <= 250
                && count <= 2000
                && works.iter().all(|work| {
                    let Some(title) = work["title"].as_str() else {
                        return false;
                    };
                    let date = match work.get("date") {
                        None => "",
                        Some(Value::String(d)) if release(d) => &d[..4],
                        _ => return false,
                    };
                    work.as_object().is_some_and(|o| {
                        o.keys()
                            .all(|k| matches!(k.as_str(), "title" | "date" | "link"))
                    }) && text(title, 200)
                        && titles.insert((title.to_lowercase(), date))
                        && work.get("link").is_none_or(|v| {
                            v.as_str().is_some_and(|link| {
                                link == "none" || (valid_link(link) && links.insert(link))
                            })
                        })
                })
        })
}

fn game_link(id: &str) -> String {
    match id.strip_prefix("p:") {
        Some(product) if products::valid_id(product) => {
            let mut link = id.to_owned();
            link[2..].make_ascii_uppercase();
            link
        }
        _ => format!("g:{id}"),
    }
}

// Product links are deliberate edition choices. Only migrate local game IDs.
pub(crate) fn remap(series: &mut Value, moved: &HashMap<&str, &str>) {
    for group in series.as_array_mut().into_iter().flatten() {
        let Some(works) = group["works"].as_array_mut() else {
            continue;
        };
        let destination = |work: &Value| {
            moved
                .get(work["link"].as_str()?.strip_prefix("g:")?)
                .copied()
        };
        if !works.iter().any(|work| destination(work).is_some()) {
            continue;
        }
        let mut used: HashSet<_> = works
            .iter()
            .filter_map(|work| {
                let link = work["link"].as_str()?;
                match link.strip_prefix("g:") {
                    Some(id) if moved.contains_key(id) => None,
                    Some(id) => Some(game_link(id)),
                    None if link != "none" => Some(link.to_owned()),
                    _ => None,
                }
            })
            .collect();
        for work in works {
            let Some(id) = destination(work) else {
                continue;
            };
            // Preserve the chapter even if its new ID is unusable or already claimed.
            let target = local_id(id).then(|| game_link(id));
            work["link"] = match target {
                Some(link) if used.insert(link.clone()) => Value::String(link),
                _ => json!("none"),
            };
        }
    }
}

/// An IGDB collection member, not an Xbox product or licence.
#[derive(JsObject)]
pub struct SeriesGame {
    title: String,
    date: Option<String>,
}

fn members(response: &Value, name: &str) -> Result<Vec<SeriesGame>, String> {
    let rows = response.as_array().ok_or("sync.igdbFailed")?;
    let [row] = rows.as_slice() else {
        return Ok(Vec::new());
    };
    if !row["name"]
        .as_str()
        .is_some_and(|s| s.to_lowercase() == name.to_lowercase())
    {
        return Ok(Vec::new());
    }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for game in row["games"].as_array().into_iter().flatten() {
        // Main games, standalone expansions, remakes and remasters. Exclude editions and packs.
        if !matches!(game["game_type"].as_u64(), Some(0 | 4 | 8 | 9))
            || !game["version_parent"].is_null()
        {
            continue;
        }
        let Some(title) = game["name"].as_str().filter(|s| text(s, 200)) else {
            continue;
        };
        let date = game["first_release_date"]
            .as_i64()
            .and_then(|t| OffsetDateTime::from_unix_timestamp(t).ok())
            .map(|t| t.date())
            .filter(|d| (1950..=2199).contains(&d.year()));
        if seen.insert((title.to_lowercase(), date.map(|d| d.year()))) {
            result.push(SeriesGame {
                title: title.to_owned(),
                date: date.map(|d| d.to_string()),
            });
        }
    }
    result.sort_by(|a, b| {
        a.date
            .as_deref()
            .unwrap_or("~")
            .cmp(b.date.as_deref().unwrap_or("~"))
    });
    Ok(result)
}

/// Optional public series lookup, independent of the active Xbox account.
#[module]
pub struct Series;

#[module]
impl Series {
    /// IGDB credentials never cross the bridge.
    pub fn available() -> bool {
        igdb::credentials().is_some()
    }

    /// Send only a user-selected series name; never send the library or wishlist.
    pub async fn collection(token: u32, name: String) -> Result<Vec<SeriesGame>, String> {
        if !text(&name, 80) {
            return Err("sync.igdbFailed".into());
        }
        if crate::library::read(|index| index.meta["settings"]["online"] != false) != Some(true) {
            return Err("auth.offline".into());
        }
        let (client, secret) = igdb::credentials().ok_or("sync.igdbFailed")?;
        let query = format!(
            "fields name,games.name,games.first_release_date,games.game_type,games.version_parent; where name ~ {}; limit 2;",
            json!(name)
        );
        let data =
            gamepass::cancellable(token, igdb::request("collections", query, &client, &secret))
                .await?;
        members(&data, &name)
    }
}

#[cfg(test)]
#[path = "../tests/unit/series.rs"]
mod tests;
