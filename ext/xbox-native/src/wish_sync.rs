use crate::wishlist::{self, MAX_CHANGES, lowest};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const INVALID: &str = "backup.invalid";

pub(crate) fn validate(file: &mut Value, now: i64) -> Result<(), String> {
    let fields = file.as_object_mut().ok_or(INVALID)?;
    for key in ["wishlist", "wishLists", "wishStamps"] {
        fields.entry(key).or_insert_with(|| json!({}));
    }
    let future = |at: &Value| {
        at.as_i64()
            .is_some_and(|t| t > now.saturating_add(86_400_000))
    };
    if !wishlist::restore(file)
        || file["wishStamps"].as_object().unwrap().values().any(future)
        || file["wishlist"].as_object().unwrap().values().any(|item| {
            future(&item["archiveAt"])
                || item["regions"].as_object().unwrap().values().any(|h| {
                    future(&h["goalAt"])
                        || future(&h["passAt"])
                        || future(&h["checked"])
                        || future(&h["low"][0])
                        || crate::money::items(&h["prices"])
                            .iter()
                            .any(|p| future(&p[0]))
                })
        })
    {
        return Err(INVALID.into());
    }
    Ok(())
}

// Polling is not an edit. The newest observation supplies the public offer, while
// targets and the archive flag follow user edits even on a less recently polled device.
fn combine_history(preferred: &mut Value, other: &Value) {
    if preferred == other {
        return;
    }
    let newer = other["checked"].as_i64() > preferred["checked"].as_i64();
    let pass_changed = other["passAt"].as_i64() > preferred["passAt"].as_i64();
    let goal_changed = other["goalAt"].as_i64() > preferred["goalAt"].as_i64();
    let low = [lowest(preferred), lowest(other)]
        .into_iter()
        .flatten()
        .min_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)));
    if preferred["prices"] != other["prices"] {
        let latest = if newer { other } else { &*preferred };
        // The newest poll may have confirmed an unchanged price, so its last
        // recorded change can predate a different offer on the other device.
        let confirmed = latest["prices"]
            .as_array()
            .unwrap()
            .last()
            .filter(|_| latest["unavailable"] != true)
            .map(|price| json!([latest["checked"], price[1], price[2]]));
        let prices = preferred["prices"].as_array_mut().unwrap();
        let incoming = other["prices"].as_array().unwrap();
        if newer {
            prices.splice(..0, incoming.iter().cloned());
        } else {
            prices.extend_from_slice(incoming);
        }
        prices.sort_by_key(|row| row[0].as_i64());
        prices.dedup_by(|a, b| a[0] == b[0]);
        if let Some(price) = confirmed {
            prices.retain(|row| row[0].as_i64() < price[0].as_i64());
            prices.push(price);
        }
        prices.dedup_by(|a, b| a[1].as_f64() == b[1].as_f64());
        if prices.len() > MAX_CHANGES {
            prices.drain(..prices.len() - MAX_CHANGES);
        }
    }
    for (changed, keys) in [
        (newer, ["checked", "original", "unavailable"]),
        (pass_changed, ["pass", "passAt", "passAlert"]),
        (goal_changed, ["targetMinor", "discount", "goalAt"]),
    ] {
        if changed {
            for key in keys {
                if let Some(value) = other.get(key) {
                    preferred[key] = value.clone();
                } else {
                    preferred.as_object_mut().unwrap().remove(key);
                }
            }
        }
    }
    if preferred["unavailable"] == true {
        preferred.as_object_mut().unwrap().remove("original");
    }
    if let Some(low) = low {
        preferred["low"] = json!(low);
    }
}

fn combined(winner: &Value, other: &Value) -> Value {
    let mut merged = winner.clone();
    if other["archiveAt"].as_i64() > winner["archiveAt"].as_i64() {
        merged["archiveAt"] = other["archiveAt"].clone();
        merged["archived"] = other["archived"].clone();
    }
    for (market, h) in other["regions"].as_object().unwrap() {
        if let Some(existing) = merged["regions"].get_mut(market) {
            combine_history(existing, h);
        } else {
            merged["regions"][market] = h.clone();
        }
    }
    merged
}

fn conflict(a: &Value, b: &Value) -> bool {
    if a == b {
        return false;
    }
    if !a["regions"].is_object() || !b["regions"].is_object() || a["archived"] != b["archived"] {
        return true;
    }
    a["regions"].as_object().unwrap().iter().any(|(market, h)| {
        b["regions"].get(market).is_some_and(|other| {
            h["targetMinor"] != other["targetMinor"] || h["discount"] != other["discount"]
        })
    })
}

// Product keys and colon-prefixed list keys share one edit clock. A stamp without
// the corresponding value is a removal; an absent key in a legacy file is not.
pub(crate) fn merge(
    data: &mut Value,
    file: &Value,
    choice: &str,
    now: i64,
) -> Result<(usize, usize), String> {
    let entries = |key: &str| file[key].as_object().unwrap().keys();
    let keys: BTreeSet<_> = entries("wishStamps")
        .chain(entries("wishlist"))
        .cloned()
        .chain(entries("wishLists").map(|name| format!(":{name}")))
        .collect();
    if keys.is_empty() {
        return Ok((0, 0));
    }
    let mut count = 0;
    let mut conflicts = 0;
    for key in keys {
        let (field, id) = match key.strip_prefix(':') {
            Some(name) => ("wishLists", name),
            None => ("wishlist", key.as_str()),
        };
        let local = &data[field][id];
        let remote = &file[field][id];
        let old = data["wishStamps"][&key].as_i64().unwrap_or_default();
        let at = file["wishStamps"][&key].as_i64().unwrap_or_default();
        let accept = at > old || (at == old && (old == 0 || local == remote));
        let clash = (old > 0 || !local.is_null()) && at == old && conflict(local, remote);
        let use_file = if clash { choice != "local" } else { accept };
        let (winner, other) = if use_file {
            (remote, local)
        } else {
            (local, remote)
        };
        let merged =
            if field == "wishlist" && !winner.is_null() && !other.is_null() && winner != other {
                Some(combined(winner, other))
            } else {
                None
            };
        let result = merged.as_ref().unwrap_or(winner);
        count += usize::from(result != local || clash);
        conflicts += usize::from(clash);
        if result != local {
            if result.is_null() {
                data[field].as_object_mut().unwrap().remove(id);
            } else {
                data[field][id] = merged.unwrap_or_else(|| remote.clone());
            }
        }
        if clash || at > old {
            data["wishStamps"][&key] = json!(if clash { now.max(at + 1) } else { at });
        }
    }
    let mut lists = data["wishLists"].take();
    for list in lists.as_object_mut().unwrap().values_mut() {
        list["ids"]
            .as_array_mut()
            .unwrap()
            .retain(|v| data["wishlist"].get(v.as_str().unwrap()).is_some());
    }
    data["wishLists"] = lists;
    if !wishlist::restore(data) {
        return Err(INVALID.into());
    }
    Ok((count, conflicts))
}
