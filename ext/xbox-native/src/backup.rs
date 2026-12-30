use crate::truthy;
use std::collections::HashSet;

use serde_json::{Map, Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(crate) const TRANSFER_LIMIT: usize = 32 * 1024 * 1024;

pub(crate) fn check_size(text: &str) -> Result<(), String> {
    if text.len() > TRANSFER_LIMIT {
        return Err("backup.tooLarge".into());
    }
    Ok(())
}

pub(crate) fn checked_export(text: String) -> Result<String, String> {
    check_size(&text)?;
    Ok(text)
}

const FIELDS: &[&str] = &[
    "account",
    "games",
    "extras",
    "mc",
    "hltb",
    "overrides",
    "marks",
    "stamps",
    "hidden",
    "settings",
    "sort",
    "filters",
    "lists",
    "wishlist",
    "wishLists",
    "wishStamps",
    "activity",
    "view",
    "libraryView",
    "home",
    "layout",
    "sync",
    "statsPrefs",
    "lang",
    "pickMood",
    "pickScope",
];

pub(crate) fn safe_key(key: &str) -> bool {
    !key.is_empty()
        && !matches!(
            key,
            "constructor"
                | "__defineGetter__"
                | "__defineSetter__"
                | "hasOwnProperty"
                | "__lookupGetter__"
                | "__lookupSetter__"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "toString"
                | "valueOf"
                | "__proto__"
        )
}

fn optional_text(value: Option<&Value>) -> bool {
    value.is_none_or(|value| value.is_null() || value.is_string())
}

fn optional_strings(value: Option<&Value>) -> bool {
    value.is_none_or(|value| {
        value.is_null()
            || value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string))
    })
}

fn valid_game(game: &Value) -> bool {
    let Some(game) = game.as_object() else {
        return false;
    };
    let id = game.get("id").and_then(Value::as_str);
    let name = game.get("name").and_then(Value::as_str);
    if !id.is_some_and(safe_key) || !name.is_some_and(|name| !name.trim().is_empty()) {
        return false;
    }
    if !optional_strings(game.get("devices"))
        || !optional_strings(game.get("genres"))
        || !optional_strings(game.get("supportedLanguages"))
        || !optional_strings(game.get("skuIds"))
        || !optional_strings(game.get("baseProductIds"))
        || [
            "img",
            "productId",
            "titleId",
            "developer",
            "publisher",
            "releaseDate",
        ]
        .iter()
        .any(|key| !optional_text(game.get(*key)))
    {
        return false;
    }
    game.get("localized").is_none_or(|localized| {
        !truthy(localized)
            || localized.as_object().is_some_and(|entries| {
                entries.values().all(|entry| {
                    entry.as_object().is_some_and(|entry| {
                        optional_text(entry.get("name")) && optional_text(entry.get("img"))
                    })
                })
            })
    })
}

pub(crate) fn valid_extras(value: &Value) -> bool {
    value.as_array().is_some_and(|extras| {
        extras.iter().all(|extra| {
            ["name", "productId", "parentProductId"]
                .iter()
                .all(|key| extra[key].as_str().is_some_and(|s| !s.trim().is_empty()))
                && optional_text(extra.get("parentName"))
                && optional_strings(extra.get("devices"))
                && optional_strings(extra.get("genres"))
                && optional_strings(extra.get("supportedLanguages"))
                && ["developer", "publisher", "releaseDate"]
                    .iter()
                    .all(|key| optional_text(extra.get(*key)))
                && extra.get("igdbId").is_none_or(Value::is_u64)
        })
    })
}

fn filtered(data: &Value) -> Map<String, Value> {
    let mut result = Map::new();
    for field in FIELDS {
        if let Some(value) = data.get(*field) {
            result.insert((*field).to_string(), value.clone());
        }
    }
    if let Some(Value::Object(account)) = result.get_mut("account") {
        account.retain(|key, _| matches!(key.as_str(), "xuid" | "gamertag"));
    }
    result
}

pub(crate) fn parse(text: &str) -> Result<Value, String> {
    check_size(text)?;
    let invalid = || "backup.invalid".to_string();
    let backup: Value = serde_json::from_str(text.strip_prefix('\u{feff}').unwrap_or(text))
        .map_err(|_| invalid())?;
    if backup.get("app").and_then(Value::as_str) != Some("xbox-metacritic") {
        return Err(invalid());
    }
    if backup
        .get("format")
        .is_some_and(|format| !format.is_null() && format.as_f64() != Some(1.0))
    {
        return Err(invalid());
    }
    let data = backup
        .get("data")
        .and_then(Value::as_object)
        .ok_or_else(invalid)?;
    let games = data
        .get("games")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?;
    if data
        .get("extras")
        .is_some_and(|extras| !valid_extras(extras))
    {
        return Err(invalid());
    }
    let mut ids = HashSet::new();
    for game in games {
        if !valid_game(game) || !ids.insert(game["id"].as_str().ok_or_else(invalid)?) {
            return Err(invalid());
        }
    }
    for key in [
        "mc",
        "hltb",
        "marks",
        "stamps",
        "hidden",
        "overrides",
        "settings",
        "sort",
        "sync",
        "filters",
        "lists",
        "activity",
        "statsPrefs",
        "account",
    ] {
        if data
            .get(key)
            .is_some_and(|value| !value.is_null() && !value.is_object())
        {
            return Err(invalid());
        }
    }
    for key in ["mc", "hltb", "marks", "hidden", "overrides"] {
        let Some(entries) = data.get(key).and_then(Value::as_object) else {
            continue;
        };
        for (id, value) in entries {
            if !safe_key(id) {
                return Err(invalid());
            }
            if key == "overrides" {
                if !value.is_string() {
                    return Err(invalid());
                }
                continue;
            }
            let entry = value.as_object().ok_or_else(invalid)?;
            if key == "mc"
                && (!optional_strings(entry.get("genres"))
                    || !optional_text(entry.get("title"))
                    || !optional_text(entry.get("slug")))
            {
                return Err(invalid());
            }
            if key == "marks"
                && (!optional_text(entry.get("note"))
                    || entry
                        .get("status")
                        .is_some_and(|s| !crate::model::valid_status(s))
                    || entry
                        .get("tags")
                        .is_some_and(|s| !crate::model::valid_tags(s))
                    || entry
                        .get("statusAt")
                        .is_some_and(|v| !crate::activity::valid_time(v)))
            {
                return Err(invalid());
            }
            if key == "hidden" {
                if !optional_text(entry.get("name")) {
                    return Err(invalid());
                }
                if let Some(game) = entry.get("game").filter(|game| !game.is_null())
                    && (!valid_game(game) || game["id"].as_str() != Some(id.as_str()))
                {
                    return Err(invalid());
                }
            }
        }
    }
    Ok(Value::Object(filtered(&backup["data"])))
}

pub(crate) fn create(data: &Value) -> String {
    let mut values = filtered(data);
    values
        .entry("games".to_string())
        .or_insert_with(|| json!([]));
    let exported_at = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_default();
    json!({
        "app": "xbox-metacritic",
        "format": 1,
        "version": env!("CARGO_PKG_VERSION"),
        "exportedAt": exported_at,
        "data": values,
    })
    .to_string()
}

#[cfg(test)]
#[path = "../tests/unit/backup.rs"]
mod tests;
