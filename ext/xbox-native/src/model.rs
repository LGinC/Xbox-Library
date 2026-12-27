use serde_json::{Value, json};

use crate::{ratings, truthy};

fn one_of(v: &Value, options: &[&str]) -> bool {
    v.as_str().is_some_and(|s| options.contains(&s))
}

pub(crate) fn valid_status(v: &Value) -> bool {
    one_of(v, &["playing", "finished", "paused", "dropped"])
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
                &["", "weekend", "gems", "almost", "dust", "replay", "recent"],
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
    "rule",
    "online",
    "minPct",
    "minHours",
    "daily",
    "goal",
    "localCurrency",
];

pub(crate) fn preference(data: &mut Value, key: &str, value: Value) -> Result<(), String> {
    let valid = match key {
        "layout" => one_of(&value, &["list", "grid"]),
        "view" => one_of(
            &value,
            &["all", "played", "unplayed", "later", "stats", "orders"],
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
        "localCurrency" => value.as_str().is_some_and(|v| {
            v == "auto" || (v.len() == 3 && v.bytes().all(|byte| byte.is_ascii_uppercase()))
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
            if value != "stats" && value != "orders" {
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
    json!({"rule":true, "online":true, "minHours":2, "minPct":1, "goal":3, "daily":2, "localCurrency":"auto"})
}

/// Local storage and extension backups pass through the same migrations.
pub(crate) fn open(mut raw: Value) -> Result<Value, String> {
    let mut data = json!({
        "games":[], "extras":[], "orders":[], "account":null, "marks":{}, "hidden":{}, "overrides":{}, "mc":{}, "hltb":{}, "sync":{},
        "settings":default_settings(), "lists":{}, "activity":{}, "_profiles":{}, "stamps":{},
        "view":"all", "libraryView":"all", "layout":"list", "sort":{"key":"user","dir":"desc"}, "filters":{},
        "home":{}, "statsPrefs":{"scope":"all","list":"backlog"}, "pickScope":"all", "pickMood":"any", "lang":"zh-CN"
    });
    if !raw.is_object() {
        return Err("backup.invalid".into());
    }
    for key in [
        "marks",
        "activity",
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
    for key in SETTINGS {
        let _ = preference(&mut data, key, raw["settings"][*key].clone());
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
        let Value::Array(mut games) = raw["games"].take() else {
            return Err("backup.invalid".into());
        };
        if games
            .iter()
            .any(|g| !g["name"].is_string() || !g["id"].is_string())
        {
            return Err("backup.invalid".into());
        }
        crate::merge::deduplicate(&mut games);
        games.retain(|g| !truthy(&data["hidden"][g["id"].as_str().unwrap()]));
        data["games"] = Value::Array(games);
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
