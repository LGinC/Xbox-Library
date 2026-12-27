use serde_json::{Value, json};
use std::collections::BTreeSet;

use crate::backup::safe_key;

const GROUPS: &[(&str, &[&str])] = &[
    ("play", &["status", "statusAt", "played", "unplayed"]),
    ("rating", &["rating"]),
    ("later", &["later"]),
    ("note", &["note"]),
    ("tags", &["tags"]),
];

fn fields(mark: &Value, keys: &[&str]) -> Value {
    let mut group = json!({});
    for key in keys {
        if !mark[*key].is_null() {
            group[*key] = mark[*key].clone();
        }
    }
    group
}

pub(crate) fn stamp(data: &mut Value, id: &str, before: &Value, now: i64) {
    for (name, keys) in GROUPS {
        if fields(before, keys) != fields(&data["marks"][id], keys) {
            let old = data["stamps"][id][*name].as_i64().unwrap_or_default();
            data["stamps"][id][*name] = json!(now.max(old.saturating_add(1)));
        }
    }
}

pub(crate) fn export(data: &Value) -> String {
    let ids: BTreeSet<_> = ["marks", "stamps"]
        .iter()
        .flat_map(|k| data[*k].as_object().into_iter().flat_map(|m| m.keys()))
        .collect();
    let mut entries = json!({});
    for id in ids {
        for (name, keys) in GROUPS {
            let values = fields(&data["marks"][id], keys);
            let at = data["stamps"][id][*name].as_i64().unwrap_or(0);
            if at > 0 || values != json!({}) {
                entries[id][*name] = json!({"at":at,"values":values});
            }
        }
    }
    json!({"format":"xbox-personal-1","account":data["account"]["xuid"],"entries":entries})
        .to_string()
}

fn valid(k: &str, v: &Value) -> bool {
    match k {
        "note" => v.is_string(),
        "tags" => crate::model::valid_tags(v),
        "status" => crate::model::valid_status(v),
        "rating" => v.as_u64().is_some_and(|n| (1..=10).contains(&n)),
        "statusAt" | "later" | "played" | "unplayed" => v
            .as_u64()
            .is_some_and(|n| (1..=8_640_000_000_000_000).contains(&n)),
        _ => false,
    }
}

pub(crate) fn merge(data: &mut Value, text: &str, choice: &str, now: i64) -> Result<Value, String> {
    let invalid = "backup.invalid";
    let incoming: Value = serde_json::from_str(text).map_err(|_| invalid)?;
    if incoming["format"] != "xbox-personal-1" || !matches!(choice, "preview" | "local" | "remote")
    {
        return Err(invalid.into());
    }
    if incoming["account"] != data["account"]["xuid"] {
        return Err("devices.mismatch".into());
    }
    let mut count = 0;
    let mut conflicts = 0;
    for (id, groups) in incoming["entries"].as_object().ok_or(invalid)? {
        if !safe_key(id) {
            return Err(invalid.into());
        }
        for (name, item) in groups.as_object().ok_or(invalid)? {
            let (_, keys) = GROUPS.iter().find(|(n, _)| n == name).ok_or(invalid)?;
            let at = item["at"]
                .as_i64()
                .filter(|n| (0..=now.saturating_add(86_400_000)).contains(n))
                .ok_or(invalid)?;
            let values = item["values"].as_object().ok_or(invalid)?;
            if !values
                .iter()
                .all(|(k, v)| keys.contains(&k.as_str()) && valid(k, v))
                || (values.contains_key("unplayed")
                    && (values.contains_key("played") || values.contains_key("status")))
                || values.contains_key("statusAt") != values.contains_key("status")
            {
                return Err(invalid.into());
            }
            let old = data["stamps"][id][name].as_i64().unwrap_or_default();
            let local = fields(&data["marks"][id], keys);
            if at < old {
                continue;
            }
            if local == item["values"] {
                if at > old {
                    data["stamps"][id][name] = json!(at);
                }
                continue;
            }
            let conflict = (old > 0 || local != json!({})) && (at == old || name == "note");
            count += 1;
            if conflict {
                conflicts += 1;
                if choice == "local" {
                    data["stamps"][id][name] = json!(now.max(at + 1));
                    continue;
                }
            }
            if choice == "preview" {
                continue;
            }
            let mut mark = data["marks"][id].as_object().cloned().unwrap_or_default();
            mark.retain(|k, _| !keys.contains(&k.as_str()));
            mark.extend(values.clone());
            if mark.is_empty() {
                data["marks"].as_object_mut().ok_or(invalid)?.remove(id);
            } else {
                data["marks"][id] = Value::Object(mark);
            }
            data["stamps"][id][name] = json!(if conflict { now.max(at + 1) } else { at });
        }
    }
    Ok(json!({"count":count,"conflicts":conflicts}))
}

pub(crate) fn switch(mut active: Value, id: &str, now: i64) -> Result<Value, String> {
    let mut profiles = active["_profiles"].take();
    active.as_object_mut().unwrap().remove("_profiles");
    let saved = profiles.as_object_mut().ok_or("backup.invalid")?;
    let mut next = if id.is_empty() {
        json!({"lang":active["lang"]})
    } else {
        saved.remove(id).ok_or("backup.invalid")?
    };
    if active["account"]["xuid"].is_string()
        || ["games", "marks", "hidden", "lists", "orders", "activity"]
            .iter()
            .any(|k| {
                active[*k].as_array().is_some_and(|v| !v.is_empty())
                    || active[*k].as_object().is_some_and(|v| !v.is_empty())
            })
    {
        let key = active["account"]["xuid"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("local-{now}"));
        if saved.insert(key, active).is_some() {
            return Err("account.mismatch".into());
        }
    }
    next["_profiles"] = profiles;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::open;
    #[test]
    fn scopes_profiles_and_never_exports_other_accounts() {
        let a = open(json!({"account":{"xuid":"1"},"marks":{"x":{"note":"private"}}})).unwrap();
        let mut b = open(switch(a, "", 11).unwrap()).unwrap();
        b["account"] = json!({"xuid":"2"});
        assert!(!export(&b).contains("private"));
        assert!(!crate::backup::create(&b).contains("private"));
        let a = open(switch(b, "1", 12).unwrap()).unwrap();
        assert_eq!(a["marks"]["x"]["note"], "private");
        assert_eq!(a["_profiles"]["2"]["account"]["xuid"], "2");
        assert!(a["_profiles"]["2"].get("_profiles").is_none());
    }
    #[test]
    fn merges_fields_including_deletions_and_rejects_bad_input() {
        let mut a = open(
            json!({"marks":{"g":{"note":"alpha","status":"finished","statusAt":5,"tags":["rpg"]}}}),
        )
        .unwrap();
        let mut b = open(json!({"marks":{"g":{"note":"beta","rating":9,"later":1}}})).unwrap();
        stamp(&mut a, "g", &json!({"later":1}), 10);
        let changes = export(&a);
        assert_eq!(
            merge(&mut b, &changes, "preview", 20).unwrap()["conflicts"],
            1
        );
        assert_eq!(b["marks"]["g"]["note"], "beta");
        merge(&mut b, &changes, "local", 20).unwrap();
        assert_eq!(
            b["marks"]["g"],
            json!({"note":"beta","rating":9,"status":"finished","statusAt":5,"tags":["rpg"]})
        );
        assert_eq!(merge(&mut b, &changes, "remote", 21).unwrap()["count"], 0);
        assert!(merge(&mut b, &changes.replace("finished", "bad"), "remote", 21).is_err());
        b["account"] = json!({"xuid":"1"});
        assert_eq!(
            merge(&mut b, &changes, "remote", 21).unwrap_err(),
            "devices.mismatch"
        );
    }
}
