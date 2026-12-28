use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use nsh_core::prelude::{Callback, HttpRequest};
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::{
    auth::{Session, text},
    database::SyncResume,
    matching::{clean_title, normalize},
    sync::{SyncProgress, report},
    urls::{PLAY, PLAY_REFERER, USERSTATS_BATCH},
    xbox::{product_id, xbox_json},
};

pub(crate) fn title_id(value: &Value) -> Option<String> {
    let id = value
        .as_u64()
        .or_else(|| value.as_str()?.parse::<u64>().ok())?;
    (id != 0).then(|| id.to_string())
}

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|v| v.is_finite())
}

fn count(value: &Value) -> u64 {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .unwrap_or_default()
}

pub(crate) fn game(title: &Value) -> Option<Value> {
    let name = text(&title["name"])?;
    if text(&title["type"]).is_some_and(|kind| kind != "Game") {
        return None;
    }
    let id = title_id(&title["titleId"]).or_else(|| title_id(&title["modernTitleId"]));
    let ach = &title["achievement"];
    let earned = count(&ach["currentAchievements"]);
    let total = count(&ach["totalAchievements"]);
    let progress = number(&ach["progressPercentage"]).filter(|v| (0.0..=100.0).contains(v));
    let products: Vec<_> = title["detail"]["availabilities"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| product_id(&a["ProductId"]).ok())
        .collect();
    Some(json!({
        "titleId":id,"name":name, "products":products, "type":title["type"],
        "devices":title["devices"].as_array().cloned().unwrap_or_default(),
        "img":text(&title["displayImage"]), "lastPlayed":text(&title["titleHistory"]["lastTimePlayed"]),
        "gamePass": title["gamePass"]["isGamePass"] == true, "played":true,
        "progress":progress, "ach":ach.is_object().then(||json!({
            "cur":earned, "total":(total > 0 && total >= earned).then_some(total),
            "gs":count(&ach["currentGamerscore"]), "gsTotal":count(&ach["totalGamerscore"])
        })),
    }))
}

fn key(game: &Value) -> String {
    normalize(&clean_title(game["name"].as_str().unwrap_or_default()))
}

pub(crate) fn merge(
    games: &mut Vec<Value>,
    played: Vec<Value>,
    catalog: &Map<String, Value>,
    grants: &Map<String, Value>,
) {
    static EXTRA: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(add-?on|upgrade|soundtrack|artbook|season pass|expansion pass|friend'?s pass|dlc|demo|beta|test server|trial|playtest)\b").unwrap()
    });
    let mut by_title = HashMap::new();
    let mut by_product = HashMap::new();
    let mut by_name = HashMap::new();
    for (index, game) in games.iter().enumerate() {
        let mut has_title = false;
        let id = game["productId"].as_str().unwrap();
        by_product.insert(id.to_owned(), index);
        for pid in std::iter::once(id).chain(
            game["baseProductIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        ) {
            by_product.entry(pid.to_owned()).or_insert(index);
            if let Some(tid) = catalog
                .get(pid)
                .and_then(|p| text(&p["titleId"]))
                .or_else(|| grants.get(pid).and_then(|g| text(&g["titleId"])))
            {
                has_title = true;
                by_title.entry(tid.to_owned()).or_insert(index);
            }
        }
        let name = key(game);
        if !name.is_empty() {
            by_name
                .entry(name)
                .and_modify(|slot| *slot = None)
                .or_insert(Some((index, has_title)));
        }
    }

    let mut seen = HashSet::new();
    for mut item in played {
        let products = item.as_object_mut().unwrap().remove("products").unwrap();
        let title = item["titleId"].as_str();
        let name = key(&item);
        let id = if let Some(tid) = title {
            format!("t:{tid}")
        } else if !name.is_empty() {
            format!("n:{name}")
        } else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        let matched = title
            .and_then(|tid| by_title.get(tid).copied())
            .or_else(|| {
                products
                    .as_array()?
                    .iter()
                    .find_map(|p| by_product.get(p.as_str()?).copied())
            })
            .or_else(|| {
                let (index, has_title) = by_name.get(&name).copied().flatten()?;
                (!has_title || title.is_none()).then_some(index)
            });
        if let Some(index) = matched.filter(|&i| games[i]["played"] != true) {
            let game = &mut games[index];
            let fields = item.as_object_mut().unwrap();
            fields.remove("name");
            fields.remove("type");
            if text(&game["img"]).is_some() {
                fields.remove("img");
            }
            if game["devices"].as_array().is_some_and(|d| !d.is_empty()) {
                fields.remove("devices");
            }
            game.as_object_mut().unwrap().append(fields);
        } else if item["type"] == "Game" || !EXTRA.is_match(item["name"].as_str().unwrap()) {
            if let Some(product) = products.get(0) {
                item["productId"] = product.clone();
            }
            item["id"] = json!(id);
            item["owned"] = json!(false);
            item["source"] = json!("xbox");
            item["type"] = json!("Game");
            games.push(item);
        }
    }
}

fn cached_minutes(value: Value, chunk: &[&str]) -> Option<HashMap<String, f64>> {
    serde_json::from_value::<HashMap<String, f64>>(value)
        .ok()
        .filter(|values| {
            values.iter().all(|(id, value)| {
                chunk.contains(&id.as_str()) && value.is_finite() && *value > 0.0
            })
        })
}

fn batch_minutes(response: &Value, chunk: &[&str]) -> Result<HashMap<String, f64>, String> {
    let mut values = HashMap::new();
    for list in response["statlistscollection"]
        .as_array()
        .ok_or("sync.incomplete")?
    {
        for stat in list["stats"].as_array().ok_or("sync.incomplete")? {
            if let Some(id) = title_id(&stat["titleid"])
                && chunk.contains(&id.as_str())
                && let Some(value) = number(&stat["value"]).filter(|v| *v > 0.0)
            {
                values.insert(id, value);
            }
        }
    }
    Ok(values)
}

pub(crate) async fn playtime(
    session: &Session,
    games: &mut [Value],
    progress: &Callback<SyncProgress>,
    resume: &SyncResume,
) -> Result<(), String> {
    let ids: Vec<_> = games.iter().filter_map(|g| text(&g["titleId"])).collect();
    let mut minutes = HashMap::new();
    for (i, chunk) in ids.chunks(100).enumerate() {
        report(progress, "playtime", i * 100, ids.len());
        let checkpoint_key = format!("playtime/{}", json!(chunk));
        let cached = resume
            .get(&checkpoint_key)
            .await?
            .and_then(|value| cached_minutes(value, chunk));
        let values = if let Some(values) = cached {
            values
        } else {
            let stats: Vec<_> = chunk
                .iter()
                .map(|id| json!({"name":"MinutesPlayed","titleid":id}))
                .collect();
            let body = json!({"arrangebyfield":"xuid","xuids":[&session.xuid],"stats":stats});
            let request = HttpRequest::post(USERSTATS_BATCH, body.to_string().into_bytes())
                .header("Origin", PLAY)
                .header("Referer", PLAY_REFERER)
                .header("Authorization", &session.xbl)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .header("x-xbl-contract-version", "2");
            let response = xbox_json(request).await?;
            let values = batch_minutes(&response, chunk)?;
            resume.put(&checkpoint_key, json!(&values)).await?;
            values
        };
        minutes.extend(values);
        report(
            progress,
            "playtime",
            (i * 100 + chunk.len()).min(ids.len()),
            ids.len(),
        );
    }
    for game in games {
        if let Some(value) = text(&game["titleId"]).and_then(|id| minutes.get(id)) {
            game["minutes"] = json!(value);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../tests/unit/history.rs"]
mod tests;

#[cfg(test)]
mod checkpoint_tests {
    use super::*;

    #[test]
    fn playtime_checkpoint_contains_only_valid_minutes_from_its_batch() {
        let chunk = ["1", "2"];
        let response = json!({"statlistscollection": [{"stats": [
            {"titleid": 1, "value": "12.5", "private": "ignored"},
            {"titleid": 2, "value": 0},
            {"titleid": 3, "value": 99}
        ]}]});
        let values = batch_minutes(&response, &chunk).unwrap();
        assert_eq!(values, HashMap::from([("1".to_owned(), 12.5)]));
        assert_eq!(cached_minutes(json!(values), &chunk).unwrap()["1"], 12.5);
        assert!(cached_minutes(json!({"3": 99}), &chunk).is_none());
        assert!(cached_minutes(json!({"1": -1}), &chunk).is_none());
        assert!(
            batch_minutes(&json!({"statlistscollection": [{"stats": []}, {}]}), &chunk).is_err()
        );
    }
}
