use std::collections::HashMap;

use serde_json::{Value, json};

use crate::{ratings, truthy};

fn one_of(v: &Value, options: &[&str]) -> bool {
    v.as_str().is_some_and(|s| options.contains(&s))
}

pub(crate) const PLAY_STATUSES: [&str; 4] = ["playing", "finished", "paused", "dropped"];

pub(crate) fn valid_status(v: &Value) -> bool {
    one_of(v, &PLAY_STATUSES)
}

pub(crate) fn valid_tags(v: &Value) -> bool {
    v.as_array().is_some_and(|items| {
        items.len() <= 32
            && items.iter().all(|item| {
                item.as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 40)
            })
    })
}

fn valid_sort(value: &Value) -> bool {
    one_of(
        &value["key"],
        &[
            "user",
            "name",
            "meta",
            "year",
            "hltb",
            "mine",
            "mine_rating",
            "lastPlayed",
            "acquired",
            "userCount",
        ],
    ) && one_of(&value["dir"], &["asc", "desc"])
}

fn valid_filters(value: &Value) -> bool {
    value.as_object().is_some_and(|fields| {
        fields.iter().all(|(k, v)| match k.as_str() {
            "device" => one_of(
                v,
                &[
                    "",
                    "PC",
                    "Xbox",
                    "XboxOne",
                    "XboxSeries",
                    "Xbox360",
                    "XboxOriginal",
                    "Mobile",
                ],
            ),
            "ownership" => one_of(v, &["", "owned", "notowned"]),
            "language" => one_of(v, &["", "hans", "hant", "zh", "unknown"]),
            "status" => valid_status(v) || one_of(v, &["", "new", "perfect"]),
            "tag" => v.as_str().is_some_and(|s| s.chars().count() <= 40),
            "collection" => one_of(
                v,
                &[
                    "", "weekend", "gems", "picks", "almost", "dust", "replay", "recent",
                ],
            ),
            "issues" => one_of(v, &["", "all", "unmatched", "suspect", "error"]),
            "genre" => v.is_string(),
            "min100" | "hideNoScore" | "gpOnly" | "hideApps" => v.is_boolean(),
            "minUser" | "minHours" | "maxHours" => v
                .as_f64()
                .or_else(|| v.as_str()?.parse().ok())
                .is_some_and(|n| n.is_finite() && n >= 0.0 && (k != "minUser" || n <= 10.0)),
            _ => false,
        })
    })
}

const SETTINGS: &[&str] = &[
    "streamPresets",
    "rule",
    "online",
    "minPct",
    "minHours",
    "daily",
    "goal",
    "localCurrency",
    "streamRegion",
    "markets",
    "passBudget",
    "hunter",
    "series",
];

pub(crate) fn preference(data: &mut Value, key: &str, value: Value) -> Result<(), String> {
    let valid = match key {
        "streamPresets" => crate::stream_presets::valid(&value),
        "layout" => one_of(&value, &["list", "grid"]),
        "view" => one_of(
            &value,
            &[
                "all", "played", "unplayed", "later", "discover", "stats", "orders",
            ],
        ),
        "lang" => value
            .as_str()
            .is_some_and(|lang| crate::localize::region(lang).is_ok()),
        "pickScope" => one_of(&value, &["all", "later"]),
        "statsScope" => one_of(&value, &["all", "owned"]),
        "backlogList" => one_of(&value, &["backlog", "later", "good", "all"]),
        "home" => value.as_object().is_some_and(|fields| {
            fields.iter().all(|(k, v)| match k.as_str() {
                "collapsed" => v.is_boolean(),
                "challenge" => {
                    v["month"].is_string()
                        && v["base"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().all(Value::is_string))
                        && v.get("celebrated").is_none_or(Value::is_boolean)
                        && v.get("goal").is_none_or(Value::is_u64)
                }
                _ => false,
            })
        }),
        "pickMood" => one_of(&value, &["any", "gem", "short", "long", "classic"]),
        "sort" => valid_sort(&value),
        "filters" => valid_filters(&value),
        "lists" => value.as_object().is_some_and(|obj| {
            obj.len() <= 100
                && obj.iter().all(|(name, list)| {
                    crate::backup::safe_key(name)
                        && !name.trim().is_empty()
                        && name.chars().count() <= 64
                        && valid_filters(&list["filters"])
                        && list["query"].as_str().is_some_and(|s| s.len() <= 4096)
                        && one_of(&list["view"], &["all", "played", "unplayed", "later"])
                        && valid_sort(&list["sort"])
                })
        }),
        "applyList" => data["lists"]
            .get(value.as_str().unwrap_or_default())
            .is_some(),
        "rule" | "online" => value.is_boolean(),
        "markets" => crate::markets::valid(&value),
        "passBudget" => crate::pass_value::valid(&value),
        "hunter" => {
            crate::hunter::valid(&value)
                && value["xuid"] == data["account"]["xuid"].as_str().unwrap_or_default()
        }
        "series" => crate::series::valid(&value),
        "localCurrency" => value
            .as_str()
            .is_some_and(|v| v == "auto" || crate::exchange::currency(v)),
        "streamRegion" => value.as_str().is_some_and(|region| {
            (1..=64).contains(&region.len())
                && region
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        }),
        "minPct" => value.as_f64().is_some_and(|v| (0.0..=100.0).contains(&v)),
        "minHours" => value.as_f64().is_some_and(|v| v >= 0.0),
        "daily" => value.as_f64().is_some_and(|v| v > 0.0 && v <= 24.0),
        "goal" => value.as_f64().is_some_and(|v| v >= 1.0 && v.fract() == 0.0),
        _ => false,
    };
    if !valid {
        return Err("backup.invalid".into());
    }
    match key {
        "applyList" => {
            let list = data["lists"][value.as_str().unwrap()].clone();
            data["view"] = list["view"].clone();
            data["libraryView"] = list["view"].clone();
            data["filters"] = list["filters"].clone();
            data["sort"] = list["sort"].clone();
        }
        "statsScope" => data["statsPrefs"]["scope"] = value,
        "backlogList" => data["statsPrefs"]["list"] = value,
        "view" => {
            if !one_of(&value, &["discover", "stats", "orders"]) {
                data["libraryView"] = value.clone();
            }
            data["view"] = value;
        }
        _ if SETTINGS.contains(&key) => data["settings"][key] = value,
        _ => data[key] = value,
    }
    Ok(())
}

pub(crate) fn default_settings() -> Value {
    json!({"rule":true, "online":true, "minHours":2, "minPct":1, "goal":3, "daily":2, "localCurrency":"auto", "markets":["US"]})
}

// Hidden products participate in edition selection, but never become visible on reopen.
pub(crate) fn resolve_games(data: &mut Value, mut games: Vec<Value>) {
    if let Some(hidden) = data["hidden"].as_object_mut() {
        for (id, entry) in hidden {
            if id.starts_with("p:")
                && entry["game"]["id"] == *id
                && entry["game"]["source"] == "xbox"
                && !entry["game"]["baseProductIds"]
                    .as_array()
                    .is_some_and(|ids| ids.len() > 1)
            {
                games.push(entry["game"].take());
            }
        }
    }
    let editions = crate::merge::deduplicate(&mut games);
    let current = games
        .iter()
        .filter_map(|game| game["id"].as_str())
        .collect();
    let moved: HashMap<_, _> = editions.moves(&current).collect();
    if !moved.is_empty() {
        let mut patch = json!({});
        for (from, to) in &moved {
            crate::sync::move_personal_data(data, &mut patch, from, to);
        }
        data.as_object_mut()
            .unwrap()
            .append(patch.as_object_mut().unwrap());
        crate::sync::remap_history(data, &moved);
    }
    games.retain_mut(|game| {
        let id = game["id"].as_str().unwrap();
        if !truthy(&data["hidden"][id]) {
            return true;
        }
        if game["source"] == "xbox"
            && let Some(entry) = data["hidden"].get_mut(id).filter(|entry| entry.is_object())
        {
            entry["name"] = game["name"].clone();
            entry["game"] = game.take();
        }
        false
    });
    data["games"] = Value::Array(games);
}

/// Local storage and extension backups pass through the same migrations.
pub(crate) fn open(mut raw: Value) -> Result<Value, String> {
    let mut data = json!({
        "games":[], "extras":[], "orders":[], "account":null, "marks":{}, "hidden":{}, "overrides":{}, "mc":{}, "hltb":{}, "sync":{},
        "settings":default_settings(), "lists":{}, "wishlist":{}, "wishLists":{}, "wishStamps":{},
        "activity":{}, "_profiles":{}, "stamps":{},
        "view":"all", "libraryView":"all", "layout":"list", "sort":{"key":"user","dir":"desc"}, "filters":{},
        "home":{}, "statsPrefs":{"scope":"all","list":"backlog"}, "pickScope":"all", "pickMood":"any", "lang":"zh-CN"
    });
    if !raw.is_object() {
        return Err("backup.invalid".into());
    }
    for key in [
        "marks",
        "activity",
        "wishlist",
        "wishLists",
        "wishStamps",
        "_profiles",
        "stamps",
        "hidden",
        "overrides",
        "mc",
        "hltb",
        "sync",
        "account",
    ] {
        if raw[key].is_object() {
            data[key] = raw[key].take();
        } else if !raw[key].is_null() {
            return Err("backup.invalid".into());
        }
    }
    if !crate::activity::valid(&data["activity"])
        || !crate::wishlist::restore(&mut data)
        || !data["stamps"]
            .as_object()
            .unwrap()
            .iter()
            .all(|(id, entry)| {
                crate::backup::safe_key(id)
                    && entry
                        .as_object()
                        .is_some_and(|m| m.values().all(crate::activity::valid_time))
            })
    {
        return Err("backup.invalid".into());
    }
    if let Some(id) = data["account"]["xuid"].as_u64() {
        data["account"]["xuid"] = json!(id.to_string());
    }
    if !data["account"]["xuid"].is_null()
        && !data["account"]["xuid"]
            .as_str()
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("backup.invalid".into());
    }
    if raw["sort"]["key"] == "progress" {
        raw["sort"]["key"] = json!("mine");
    }
    if one_of(&raw["libraryView"], &["all", "played", "unplayed", "later"]) {
        data["libraryView"] = raw["libraryView"].take();
    }
    for key in [
        "layout",
        "view",
        "sort",
        "filters",
        "lists",
        "pickScope",
        "pickMood",
        "home",
        "lang",
    ] {
        let _ = preference(&mut data, key, raw[key].take());
    }
    let _ = preference(&mut data, "statsScope", raw["statsPrefs"]["scope"].clone());
    let _ = preference(&mut data, "backlogList", raw["statsPrefs"]["list"].clone());
    for &key in SETTINGS {
        if let Some(value) = raw["settings"].get_mut(key)
            && let Err(error) = preference(&mut data, key, value.take())
            && matches!(
                key,
                "markets" | "passBudget" | "hunter" | "series" | "streamPresets"
            )
        {
            return Err(error);
        }
    }
    if let Some(orders) = raw["orders"].as_array() {
        data["orders"] = Value::Array(
            orders
                .iter()
                .filter_map(crate::exchange::restore_order)
                .collect(),
        );
    }
    if !raw["extras"].is_null() {
        if !crate::backup::valid_extras(&raw["extras"]) {
            return Err("backup.invalid".into());
        }
        data["extras"] = raw["extras"].take();
    }
    if !raw["games"].is_null() {
        let Value::Array(games) = raw["games"].take() else {
            return Err("backup.invalid".into());
        };
        if games
            .iter()
            .any(|g| !g["name"].is_string() || !g["id"].is_string())
        {
            return Err("backup.invalid".into());
        }
        resolve_games(&mut data, games);
    } else if data["hidden"]
        .as_object()
        .is_some_and(|hidden| !hidden.is_empty())
    {
        resolve_games(&mut data, Vec::new());
    }
    if crate::activity::valid_time(&data["sync"]["libAt"]) {
        let at = data["sync"]["libAt"].as_i64().unwrap();
        crate::wishlist::archive_owned(&mut data, at);
    }
    let year = time::OffsetDateTime::now_utc().year() as i64;
    data["mc"].as_object_mut().unwrap().retain(|_, entry| {
        if entry["status"] == "ok" {
            for field in ["user", "meta"] {
                if entry[field].as_f64() == Some(0.0) {
                    entry[field] = Value::Null;
                }
            }
            if entry["year"].as_i64().is_some_and(|v| v > year) {
                entry["year"] = json!(ratings::year_of(&[&entry["releaseDate"]]));
            }
        }
        entry["status"] != "loading"
    });
    Ok(data)
}

#[cfg(test)]
#[path = "../tests/unit/model.rs"]
mod tests;
