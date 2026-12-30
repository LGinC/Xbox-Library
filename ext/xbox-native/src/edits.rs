use std::{collections::HashSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Map, Value, json};

use crate::{
    backup::safe_key,
    matching::{self, slug_from_input},
    truthy,
};

type Object = Map<String, Value>;

fn invalid() -> String {
    "backup.invalid".to_string()
}

fn id_arg(args: &Object) -> Result<&str, String> {
    args.get("id")
        .and_then(Value::as_str)
        .filter(|id| safe_key(id))
        .ok_or_else(invalid)
}

fn object_field(data: &Object, key: &str) -> Result<Object, String> {
    match data.get(key) {
        None | Some(Value::Null) => Ok(Object::new()),
        Some(Value::Object(map)) => Ok(map.clone()),
        _ => Err(invalid()),
    }
}

fn games_field(data: &Object) -> Result<Vec<Value>, String> {
    match data.get("games") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(games)) => Ok(games.clone()),
        _ => Err(invalid()),
    }
}

fn record_change(data: &Object, patch: &mut Object, key: &str, after: Value) {
    let empty = after.as_object().is_some_and(|value| value.is_empty())
        || after.as_array().is_some_and(|value| value.is_empty());
    let changed = match data.get(key) {
        None | Some(Value::Null) if empty => false,
        Some(before) => before != &after,
        None => true,
    };
    if changed {
        patch.insert(key.to_owned(), after);
    }
}

fn require_game(data: &Object, args: &Object) -> Result<(), String> {
    let id = id_arg(args)?;
    let games = data
        .get("games")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?;
    if games
        .iter()
        .any(|game| game.get("id").and_then(Value::as_str) == Some(id))
    {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn mark_for(marks: &Object, id: &str) -> Result<Object, String> {
    match marks.get(id) {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Ok(Object::new()),
        Some(Value::Object(mark)) => Ok(mark.clone()),
        _ => Err(invalid()),
    }
}

fn save_mark(marks: &mut Object, id: &str, mark: Object) {
    if mark.is_empty() {
        marks.remove(id);
    } else {
        marks.insert(id.to_owned(), Value::Object(mark));
    }
}

fn update_mark(data: &Object, action: &str, args: &Object, now: i64) -> Result<Object, String> {
    let id = id_arg(args)?;
    let mut marks = object_field(data, "marks")?;
    let mut mark = mark_for(&marks, id)?;

    match action {
        "status" => {
            let value = args.get("status").ok_or_else(invalid)?;
            if value == "" {
                mark.remove("status");
                mark.remove("statusAt");
            } else if crate::model::valid_status(value) {
                mark.remove("unplayed");
                if mark.get("status") != Some(value) {
                    mark.insert("status".into(), value.clone());
                    mark.insert("statusAt".into(), json!(now));
                }
            } else {
                return Err(invalid());
            }
        }
        "tags" => {
            let tags = args
                .get("tags")
                .filter(|v| crate::model::valid_tags(v))
                .ok_or_else(invalid)?;
            if tags.as_array().unwrap().is_empty() {
                mark.remove("tags");
            } else {
                mark.insert("tags".into(), tags.clone());
            }
        }
        "toggle" => {
            let key = args
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(invalid)?;
            if !matches!(key, "played" | "unplayed" | "later") {
                return Err(invalid());
            }
            if mark.get(key).is_some_and(truthy) {
                mark.remove(key);
            } else {
                mark.insert(key.to_owned(), json!(now));
                match key {
                    "played" => {
                        mark.remove("unplayed");
                        mark.remove("later");
                    }
                    "unplayed" => {
                        mark.remove("played");
                        mark.remove("status");
                        mark.remove("statusAt");
                    }
                    _ => {}
                }
            }
        }
        "rate" => {
            let rating = args
                .get("rating")
                .and_then(Value::as_f64)
                .filter(|rating| {
                    rating.is_finite() && *rating >= 1.0 && *rating <= 10.0 && rating.fract() == 0.0
                })
                .ok_or_else(invalid)?;
            if mark.get("rating").and_then(Value::as_f64) == Some(rating) {
                mark.remove("rating");
            } else {
                mark.insert("rating".to_owned(), json!(rating as i64));
            }
            clean_mark(&mut mark);
        }
        "note" => {
            let note = args
                .get("note")
                .and_then(Value::as_str)
                .ok_or_else(invalid)?;
            mark.insert("note".to_owned(), json!(note));
            clean_mark(&mut mark);
        }
        _ => return Err(invalid()),
    }

    save_mark(&mut marks, id, mark);
    let mut patch = Object::new();
    record_change(data, &mut patch, "marks", Value::Object(marks));
    Ok(patch)
}

fn clean_mark(mark: &mut Object) {
    mark.retain(|_, value| {
        !value.is_null() && value.as_bool() != Some(false) && value.as_str() != Some("")
    });
}

fn hide(data: &Object, args: &Object, now: i64) -> Result<Object, String> {
    let id = id_arg(args)?;
    let mut games = games_field(data)?;
    let game = games
        .iter()
        .find(|game| game.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
        .ok_or_else(invalid)?;
    let name = game
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty())
        .ok_or_else(invalid)?;
    let mut hidden = object_field(data, "hidden")?;
    hidden.insert(
        id.to_owned(),
        json!({"name": name, "ts": now, "game": game}),
    );
    games.retain(|game| game.get("id").and_then(Value::as_str) != Some(id));
    let mut patch = Object::new();
    record_change(data, &mut patch, "games", Value::Array(games));
    record_change(data, &mut patch, "hidden", Value::Object(hidden));
    Ok(patch)
}

fn unhide(data: &mut Value, args: &Object) -> Result<(), String> {
    let root = data.as_object().ok_or_else(invalid)?;
    let selected = match args.get("id") {
        None => None,
        Some(_) => Some(id_arg(args)?.to_owned()),
    };
    let mut games = games_field(root)?;
    let mut ids = HashSet::new();
    for game in &games {
        let id = game
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| safe_key(id))
            .ok_or_else(invalid)?;
        ids.insert(id.to_owned());
    }
    let mut hidden = object_field(root, "hidden")?;
    let keys: Vec<_> = selected.map_or_else(|| hidden.keys().cloned().collect(), |id| vec![id]);
    for id in keys {
        let Some(entry) = hidden.remove(&id) else {
            continue;
        };
        let entry = entry.as_object().ok_or_else(invalid)?;
        let game = match entry.get("game") {
            Some(Value::Object(game)) => {
                if game.get("id").and_then(Value::as_str) != Some(id.as_str())
                    || game
                        .get("name")
                        .and_then(Value::as_str)
                        .is_none_or(|name| name.trim().is_empty())
                {
                    return Err(invalid());
                }
                Some(Value::Object(game.clone()))
            }
            None | Some(Value::Null) => {
                let name = entry
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty());
                if id.starts_with("m:") {
                    name.map(|name| json!({"id": id.clone(), "name": name, "source": "manual", "type": "Game", "devices": []}))
                } else {
                    None
                }
            }
            _ => return Err(invalid()),
        };
        if let Some(game) = game
            && ids.insert(id)
        {
            games.push(game);
        }
    }
    data["hidden"] = Value::Object(hidden);
    crate::model::resolve_games(data, games);
    Ok(())
}

fn parse_hours(text: &str) -> Result<Option<f64>, String> {
    let text = text.trim().replacen(',', ".", 1);
    if text.is_empty() {
        return Ok(None);
    }
    let mut parts = text.split('.');
    let whole = parts.next().unwrap_or_default();
    let fraction = parts.next();
    if whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || fraction
            .is_some_and(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
        || parts.next().is_some()
    {
        return Err("invalidLength".to_owned());
    }
    let hours = text
        .parse::<f64>()
        .map_err(|_| "invalidLength".to_owned())?;
    if !hours.is_finite() || hours <= 0.0 {
        return Err("invalidLength".to_owned());
    }
    Ok(Some(hours))
}

fn lengths(data: &Object, args: &Object, now: i64) -> Result<Object, String> {
    let id = id_arg(args)?;
    let mut hltb = object_field(data, "hltb")?;
    match args.get("values") {
        None => {
            hltb.remove(id);
        }
        Some(values) => {
            let values = values
                .as_object()
                .ok_or_else(|| "invalidLength".to_owned())?;
            let mut entry = Object::new();
            for key in ["main", "plus", "full"] {
                if let Some(value) = values.get(key) {
                    let value = value.as_str().ok_or_else(|| "invalidLength".to_owned())?;
                    if let Some(hours) = parse_hours(value)? {
                        entry.insert(key.to_owned(), json!(hours));
                    }
                }
            }
            if entry.is_empty() {
                return Err("invalidLength".to_owned());
            }
            entry.insert("status".to_owned(), json!("ok"));
            entry.insert("manual".to_owned(), json!(true));
            entry.insert("ts".to_owned(), json!(now));
            hltb.insert(id.to_owned(), Value::Object(entry));
        }
    }
    let mut patch = Object::new();
    record_change(data, &mut patch, "hltb", Value::Object(hltb));
    Ok(patch)
}

fn change_match(data: &Object, args: &Object) -> Result<Object, String> {
    let id = id_arg(args)?;
    let slug = match args.get("input") {
        None => None,
        Some(input) => {
            let slug = input
                .as_str()
                .and_then(slug_from_input)
                .filter(|slug| {
                    !slug.is_empty()
                        && slug.bytes().all(|byte| {
                            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                        })
                })
                .ok_or_else(|| "match.invalidUrl".to_owned())?;
            Some(slug)
        }
    };

    let mut overrides = object_field(data, "overrides")?;
    let mut mc = object_field(data, "mc")?;
    let clear_cache = match slug {
        Some(slug) => {
            let changed = overrides.get(id).and_then(Value::as_str) != Some(slug.as_str());
            let mismatched = mc
                .get(id)
                .and_then(|entry| entry.get("slug"))
                .and_then(Value::as_str)
                .is_some_and(|cached| cached != slug.as_str());
            overrides.insert(id.to_owned(), json!(slug));
            changed || mismatched
        }
        None => {
            overrides.remove(id);
            true
        }
    };
    if clear_cache {
        mc.remove(id);
    }

    let mut patch = Object::new();
    record_change(data, &mut patch, "overrides", Value::Object(overrides));
    record_change(data, &mut patch, "mc", Value::Object(mc));
    Ok(patch)
}

fn manual(text: &str, existing: &[&str]) -> Vec<Value> {
    static PREFIX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:[-*•]|\d+[.)])\s+").unwrap());
    let mut seen: HashSet<_> = existing.iter().map(|s| matching::normalize(s)).collect();
    text.lines().filter_map(|line| {
        let name = PREFIX.replace(line, "");
        let name = name.trim();
        let key = matching::normalize(name);
        if key.is_empty() || !seen.insert(key.clone()) {
            return None;
        }
        Some(json!({"id": format!("m:{key}"), "name": name, "type": "Game", "devices": [], "source": "manual"}))
    }).collect()
}

fn add_product(games: &mut Vec<Value>, hidden: &mut Object, mut game: Value) -> bool {
    let product = game["productId"].as_str().unwrap();
    let matches = |g: &Value| {
        g["productId"]
            .as_str()
            .is_some_and(|id| id.eq_ignore_ascii_case(product))
    };
    if games.iter().any(|g| g["id"] == game["id"] || matches(g)) {
        return false;
    }
    // Restore the full record, including any Xbox license and play history.
    if let Some((_, entry)) = hidden
        .iter_mut()
        .find(|(id, entry)| entry["game"]["id"] == **id && matches(&entry["game"]))
    {
        let mut restored = entry["game"].take();
        if restored["img"].is_null() && game["img"].is_string() {
            restored["img"] = game["img"].take();
        }
        if restored["devices"].as_array().is_none_or(Vec::is_empty) {
            restored["devices"] = game["devices"].take();
        }
        game = restored;
    } else {
        // Enrich a text-only game in place so its marks, notes and score match survive.
        let key = format!("m:{}", matching::normalize(game["name"].as_str().unwrap()));
        if let Some(old) = games
            .iter_mut()
            .find(|g| g["id"] == key && g["source"] == "manual" && g["productId"].is_null())
        {
            game["id"] = old["id"].take();
            *old = game;
            return true;
        }
    }
    hidden.remove(game["id"].as_str().unwrap());
    games.push(game);
    true
}

fn add(data: &Object, args: &Object) -> Result<Object, String> {
    let products = match args.get("products") {
        Some(Value::Array(items)) => items.as_slice(),
        None => &[],
        _ => return Err(invalid()),
    };
    // Direct adds from Discover append without changing the active view or settings.
    let (text, append, online) = if !args.contains_key("text") && products.len() == 1 {
        ("", true, None)
    } else {
        (
            args.get("text")
                .and_then(Value::as_str)
                .ok_or_else(invalid)?,
            args.get("append")
                .and_then(Value::as_bool)
                .ok_or_else(invalid)?,
            Some(
                args.get("online")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?,
            ),
        )
    };
    let mut existing = games_field(data)?;
    if !append {
        existing.retain(|game| game["source"] == "xbox");
    }
    let mut hidden = object_field(data, "hidden")?;
    let mut selected = false;
    for item in products {
        let game = crate::search::manual_game(item).ok_or_else(invalid)?;
        selected |= add_product(&mut existing, &mut hidden, game);
    }
    let mut ids = HashSet::new();
    let mut names = Vec::new();
    for game in &existing {
        let id = game
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| safe_key(id))
            .ok_or_else(invalid)?;
        let name = game
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(invalid)?;
        if !ids.insert(id.to_owned()) {
            return Err(invalid());
        }
        names.push(name);
    }
    let added = if text.is_empty() {
        Vec::new()
    } else {
        manual(text, &names)
    };
    if !selected && added.is_empty() {
        return Err("duplicate".to_owned());
    }
    for game in &added {
        let id = game
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| safe_key(id))
            .ok_or_else(invalid)?;
        if !ids.insert(id.to_owned()) {
            return Err("duplicate".to_owned());
        }
        hidden.remove(id);
    }
    existing.extend(added);
    let mut patch = Object::new();
    record_change(data, &mut patch, "games", Value::Array(existing));
    record_change(data, &mut patch, "hidden", Value::Object(hidden));
    let Some(online) = online else {
        return Ok(patch);
    };
    let mut settings = crate::model::default_settings()
        .as_object()
        .unwrap()
        .clone();
    settings.extend(object_field(data, "settings")?);
    settings.insert("online".to_owned(), json!(online));

    record_change(data, &mut patch, "settings", Value::Object(settings));
    patch.insert("libraryView".into(), json!("all"));
    if data
        .get("filters")
        .is_some_and(|filters| !filters.is_null() && filters != &json!({}))
    {
        patch.insert("filters".to_owned(), json!({}));
    }
    if data
        .get("view")
        .is_some_and(|view| !view.is_null() && view != "all")
    {
        patch.insert("view".to_owned(), json!("all"));
    }
    Ok(patch)
}

pub(crate) fn edit(data: &mut Value, action: &str, args: &Value, now: i64) -> Result<(), String> {
    let root = data.as_object().ok_or_else(invalid)?;
    let args = args.as_object().ok_or_else(invalid)?;
    if matches!(
        action,
        "toggle" | "rate" | "note" | "status" | "tags" | "match" | "lengths"
    ) {
        require_game(root, args)?;
    }
    let patch = match action {
        "toggle" | "rate" | "note" | "status" | "tags" => update_mark(root, action, args, now)?,
        "hide" => hide(root, args, now)?,
        "unhide" => return unhide(data, args),
        "lengths" => lengths(root, args, now)?,
        "match" => change_match(root, args)?,
        "add" => add(root, args)?,
        _ => return Err(invalid()),
    };
    data.as_object_mut().ok_or_else(invalid)?.extend(patch);
    Ok(())
}

#[cfg(test)]
#[path = "../tests/unit/edits.rs"]
mod tests;
