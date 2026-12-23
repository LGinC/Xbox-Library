use crate::truthy;
use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Value, json};

use crate::matching::{clean_title, normalize};

fn value_string(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| value.to_string())
}

fn extra(name: &str) -> bool {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"(?i)(?-u:\b)(?:add-?on|upgrade|soundtrack|artbook|season pass|expansion pass|friend'?s pass|dlc|demo|beta|test server|trial|playtest)(?-u:\b)").unwrap()).is_match(name)
}

fn name_key(name: &str) -> String {
    normalize(&clean_title(name))
}

pub(crate) fn merge_library(owned: &[Value], played: &[Value]) -> Vec<Value> {
    let mut games: Vec<Value> = Vec::new();
    let mut by_title: HashMap<String, usize> = HashMap::new();
    let mut by_name: HashMap<String, usize> = HashMap::new();

    for item in owned {
        let Some(name) = item["name"].as_str().filter(|name| !name.is_empty()) else {
            continue;
        };
        if extra(name) {
            continue;
        }
        let key = name_key(name);
        let title_id = item
            .get("titleId")
            .filter(|value| truthy(value))
            .map(value_string);
        let existing = title_id
            .as_ref()
            .and_then(|id| by_title.get(id))
            .or_else(|| by_name.get(&key))
            .copied();
        if let Some(index) = existing {
            if !truthy(&games[index]["img"]) && truthy(&item["img"]) {
                games[index]["img"] = item["img"].clone();
            }
            continue;
        }
        let id = title_id
            .as_ref()
            .map(|id| format!("t:{id}"))
            .unwrap_or_else(|| {
                format!(
                    "p:{}",
                    item.get("productId")
                        .map(value_string)
                        .unwrap_or_else(|| "undefined".to_owned())
                )
            });
        let index = games.len();
        games.push(json!({
            "id": id, "name": name, "titleId": title_id, "productId": item.get("productId"),
            "type": "Game", "devices": [], "img": item.get("img").filter(|value| truthy(value)),
            "lastPlayed": null, "gamePass": false, "progress": null, "owned": true,
            "acquired": item.get("acquired").filter(|value| truthy(value)), "source": "xbox"
        }));
        if let Some(id) = title_id {
            by_title.insert(id, index);
        }
        by_name.insert(key, index);
    }

    for item in played {
        if item
            .get("type")
            .is_some_and(|value| truthy(value) && value != "Game")
        {
            continue;
        }
        let Some(name) = item["name"].as_str().filter(|name| !name.is_empty()) else {
            continue;
        };
        let id = item
            .get("id")
            .filter(|value| truthy(value))
            .map(value_string);
        let title_id = id.filter(|id| id.bytes().all(|byte| byte.is_ascii_digit()));
        let key = name_key(name);
        let existing = title_id
            .as_ref()
            .and_then(|id| by_title.get(id))
            .or_else(|| by_name.get(&key))
            .copied();
        if let Some(index) = existing {
            let game = &mut games[index];
            for field in ["devices", "lastPlayed", "ach"] {
                if item.get(field).is_some_and(truthy) {
                    game[field] = item[field].clone();
                }
            }
            if item.get("progress").is_some_and(|value| !value.is_null()) {
                game["progress"] = item["progress"].clone();
            }
            if !truthy(&game["gamePass"]) && item.get("gamePass").is_some_and(truthy) {
                game["gamePass"] = item["gamePass"].clone();
            }
            if !truthy(&game["img"]) && item.get("img").is_some_and(truthy) {
                game["img"] = item["img"].clone();
            }
            game["played"] = json!(true);
            if !truthy(&game["titleId"])
                && let Some(id) = title_id
            {
                game["titleId"] = json!(id);
                by_title.insert(id, index);
            }
            continue;
        }
        if extra(name) {
            continue;
        }
        let id = title_id
            .as_ref()
            .map(|id| format!("t:{id}"))
            .unwrap_or_else(|| format!("n:{key}"));
        let index = games.len();
        games.push(json!({
            "id": id, "name": name, "titleId": title_id, "type": "Game",
            "devices": item.get("devices").filter(|value| truthy(value)).cloned().unwrap_or_else(|| json!([])),
            "img": item.get("img").filter(|value| truthy(value)),
            "lastPlayed": item.get("lastPlayed").filter(|value| truthy(value)),
            "gamePass": item.get("gamePass").is_some_and(truthy),
            "progress": item.get("progress"), "ach": item.get("ach").filter(|value| truthy(value)),
            "owned": false, "played": true, "source": "xbox"
        }));
        if let Some(id) = title_id {
            by_title.insert(id, index);
        }
        by_name.insert(key, index);
    }
    games
}

#[cfg(test)]
#[path = "../tests/unit/merge.rs"]
mod tests;
