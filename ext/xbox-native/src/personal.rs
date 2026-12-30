use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

use crate::{
    backup::safe_key,
    merge::{ProductLinks, library_games},
};

pub(crate) const GROUPS: &[(&str, &[&str])] = &[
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
    let mut editions = ProductLinks::default();
    editions.include_editions(library_games(data));
    let titles = ProductLinks::titles(library_games(data));
    let mut file = json!({"format":"xbox-personal-1","account":data["account"]["xuid"]});
    for (edition, base) in editions.unique() {
        if entries.get(edition).is_some() && entries.get(base).is_none() {
            file["aliases"][edition] = json!(base);
        }
    }
    for (title, product) in titles.unique() {
        if entries.get(product).is_some() && entries.get(title).is_none() {
            file["aliases"][title] = json!(product);
        }
    }
    file["entries"] = entries;
    for key in ["wishlist", "wishLists", "wishStamps"] {
        if data[key].as_object().is_some_and(|obj| !obj.is_empty()) {
            file[key] = data[key].clone();
        }
    }
    file.to_string()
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
    let mut incoming: Value = serde_json::from_str(text).map_err(|_| invalid)?;
    if incoming["format"] != "xbox-personal-1" || !matches!(choice, "preview" | "local" | "remote")
    {
        return Err(invalid.into());
    }
    if incoming["account"] != data["account"]["xuid"] {
        return Err("devices.mismatch".into());
    }
    crate::wish_sync::validate(&mut incoming, now)?;
    let entries = incoming["entries"].as_object().ok_or(invalid)?;
    let mut editions = ProductLinks::default();
    editions.include_editions(library_games(data));
    let mut titles = ProductLinks::titles(library_games(data));
    if let Some(aliases) = incoming.get("aliases") {
        let product = |id: &str| id.strip_prefix("p:").is_some_and(|s| !s.trim().is_empty());
        for (edition, base) in aliases.as_object().ok_or(invalid)? {
            let base = base.as_str().ok_or(invalid)?;
            if !product(base) || edition == base {
                return Err(invalid.into());
            }
            if product(edition) && entries.contains_key(edition) {
                editions.link(edition, base);
            } else if edition
                .strip_prefix("t:")
                .is_some_and(|id| !id.trim().is_empty())
                && entries.contains_key(base)
            {
                titles.link(edition, base);
            } else {
                return Err(invalid.into());
            }
        }
    }
    let current = library_games(data)
        .filter(|game| game["source"] == "xbox")
        .filter_map(|game| game["id"].as_str())
        .collect();
    // Two explicit entries are independent. Never merge them in JSON iteration order.
    let eligible =
        |(from, to): &(&str, &str)| entries.contains_key(*from) && !entries.contains_key(*to);
    let mut moved: HashMap<_, _> = editions.moves(&current).filter(eligible).collect();
    let products: HashSet<_> = moved.values().copied().collect();
    for (from, to) in titles.moves(&current).filter(eligible) {
        if !products.contains(to) {
            moved.entry(from).or_insert(to);
        }
    }
    let mut count = 0;
    let mut conflicts = 0;
    for (id, groups) in entries {
        if !safe_key(id) {
            return Err(invalid.into());
        }
        let id = moved.get(id.as_str()).copied().unwrap_or(id);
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
                if at > old && choice != "preview" {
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
    let (changes, clashes) = if choice == "preview" {
        let mut preview = json!({"wishlist":data["wishlist"],"wishLists":data["wishLists"],"wishStamps":data["wishStamps"]});
        crate::wish_sync::merge(&mut preview, &incoming, choice, now)?
    } else {
        crate::wish_sync::merge(data, &incoming, choice, now)?
    };
    Ok(json!({"count":count + changes,"conflicts":conflicts + clashes}))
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
        || ["passBudget", "series", "hunter"]
            .iter()
            .any(|key| !active["settings"][*key].is_null())
        || active["settings"]["markets"]
            .as_array()
            .is_some_and(|list| list.len() > 1 || list.first().is_some_and(|market| market != "US"))
        || [
            "games",
            "marks",
            "hidden",
            "lists",
            "orders",
            "activity",
            "wishlist",
            "wishLists",
            "wishStamps",
        ]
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
    fn device_preview_and_merge_resolve_editions_both_ways_including_deletions() {
        let mut base = open(json!({
            "games":[{"id":"p:B","name":"Base","source":"xbox","productId":"B"}],
            "marks":{"p:B":{"note":"local","rating":8}},"stamps":{"p:B":{"rating":2}}
        }))
        .unwrap();
        let mut edition = open(json!({
            "games":[],"hidden":{"p:E":{"game":{"id":"p:E","name":"Deluxe","source":"xbox","productId":"E","baseProductIds":["B"]}}},
            "marks":{"p:E":{"note":"remote"}},"stamps":{"p:E":{"rating":3,"note":3}}
        })).unwrap();
        let file = export(&edition);
        let before = base.clone();
        let preview = merge(&mut base, &file, "preview", 10).unwrap();
        assert_eq!(preview, json!({"count":2,"conflicts":1}));
        assert_eq!(base, before);
        assert_eq!(merge(&mut base, &file, "remote", 10).unwrap(), preview);
        assert_eq!(base["marks"], json!({"p:B":{"note":"remote"}}));
        assert_eq!(base["stamps"]["p:B"]["rating"], 3);
        base["marks"]["p:B"]["tags"] = json!(["rpg"]);
        let legacy = export(&base);
        assert!(!legacy.contains("aliases"));
        assert_eq!(
            merge(&mut edition, &legacy, "preview", 11).unwrap()["count"],
            1
        );
        merge(&mut edition, &legacy, "remote", 11).unwrap();
        assert_eq!(
            edition["marks"],
            json!({"p:E":{"note":"remote","tags":["rpg"]}})
        );
    }

    #[test]
    fn shares_unique_title_links_but_not_between_different_products_with_the_same_title() {
        let mut history = open(json!({
            "games":[{"id":"t:42","name":"Game","source":"xbox","titleId":"42"}],
            "marks":{"t:42":{"rating":7}}
        }))
        .unwrap();
        let mut product = open(json!({
            "games":[{"id":"p:A","name":"Game","source":"xbox","titleId":"42","productId":"A"}],
            "marks":{"p:A":{"note":"local"}}
        }))
        .unwrap();
        merge(&mut product, &export(&history), "remote", 10).unwrap();
        assert_eq!(product["marks"], json!({"p:A":{"rating":7,"note":"local"}}));
        let file = export(&product);
        merge(&mut history, &file, "remote", 11).unwrap();
        assert_eq!(
            history["marks"],
            json!({"t:42":{"rating":7,"note":"local"}})
        );
        let mut other = open(json!({
            "games":[{"id":"p:B","name":"Game","source":"xbox","titleId":"42","productId":"B"}]
        }))
        .unwrap();
        merge(&mut other, &file, "remote", 12).unwrap();
        assert!(other["marks"].get("p:B").is_none());
        assert_eq!(other["marks"]["p:A"]["rating"], 7);
    }

    #[test]
    fn aliases_cannot_target_manual_games_or_collapse_ambiguous_editions() {
        let mut data = open(json!({"games":[
            {"id":"p:B","name":"Base","source":"xbox","productId":"B"}
        ]}))
        .unwrap();
        let mut file = json!({"format":"xbox-personal-1","account":null,
            "aliases":{"p:E":"p:B","p:F":"p:B"},
            "entries":{"p:E":{"note":{"at":1,"values":{"note":"E"}}},"p:F":{"note":{"at":1,"values":{"note":"F"}}}}});
        merge(&mut data, &file.to_string(), "remote", 2).unwrap();
        assert_eq!(
            data["marks"],
            json!({"p:E":{"note":"E"},"p:F":{"note":"F"}})
        );
        file["aliases"]["p:E"] = json!("m:local");
        assert!(merge(&mut data, &file.to_string(), "preview", 3).is_err());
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
