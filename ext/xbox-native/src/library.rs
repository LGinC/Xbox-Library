use std::{collections::HashSet, sync::LazyLock};

use nsh_core::{prelude::*, storage::Storage};
use regex::Regex;
use serde_json::{Value, json};

use crate::{backup, index::GameIndex, localize, matching, model, scores};

const KEY: &str = "library";

type Current = Option<Instance<GameIndex>>;

pub(crate) fn snapshot() -> Value {
    global::<Current>().with(|current| {
        current
            .as_ref()
            .map_or(Value::Null, |index| index.with(|index| index.data.clone()))
    })
}

fn publish(data: Value) {
    global::<Current>().set(Some(Instance::new(GameIndex::build(data))));
}

pub(crate) fn patch(fields: Value) -> Result<(), String> {
    let Value::Object(fields) = fields else {
        return Err("backup.invalid".into());
    };
    let mut next = snapshot();
    next.as_object_mut().ok_or("backup.invalid")?.extend(fields);
    commit(next)
}

fn commit(data: Value) -> Result<(), String> {
    if !data.is_object() {
        return Err("backup.invalid".into());
    }
    Storage::set_item(KEY, data.to_string()).map_err(|_| "quota")?;
    publish(data);
    Ok(())
}

/// Local library. A failed write leaves the previous snapshot intact.
#[module]
pub struct Library;

#[module]
impl Library {
    /// Subscribe once to the current, read-only revision of the library.
    pub async fn observe() -> Result<Signal<Option<Instance<GameIndex>>>, String> {
        let current = global::<Current>();
        if current.with(Option::is_none) {
            let text = Storage::get_item(KEY).unwrap_or_else(|| "{}".into());
            let raw = serde_json::from_str(&text).map_err(|_| "backup.invalid")?;
            publish(model::open(raw)?);
        }
        Ok(current)
    }

    /// Validate one intent, then publish only after storage accepts the write.
    pub async fn edit(action: String, args: Value) -> Result<(), String> {
        let mut next = snapshot();
        crate::edits::edit(&mut next, &action, &args, nsh_core::time::unix_ms() as i64)?;
        commit(next)?;
        if matches!(action.as_str(), "match" | "lengths" | "add") {
            scores::invalidate();
        }
        Ok(())
    }

    /// Validate and persist one supported preference.
    pub async fn preference(key: String, value: Value) -> Result<(), String> {
        let mut next = snapshot();
        model::preference(&mut next, &key, value)?;
        commit(next)?;
        if key == "lang" {
            localize::cancel();
        }
        Ok(())
    }

    /// Remove the collection, optionally resetting all personal data.
    pub async fn clear(reset: bool) -> Result<(), String> {
        let mut raw = json!({});
        if !reset {
            let mut data = snapshot();
            for key in ["lang", "account", "settings", "marks", "hidden"] {
                raw[key] = data[key].take();
            }
        }
        replace(raw, reset).await
    }

    /// Validate a portable backup before replacing the local library.
    pub async fn restore(text: String) -> Result<(), String> {
        replace(backup::parse(&text)?, true).await
    }

    /// Export a portable extension-format backup without session data.
    pub async fn backup() -> String {
        global::<Current>().with(|current| {
            current.as_ref().map_or_else(String::new, |index| {
                index.with(|index| backup::create(&index.data))
            })
        })
    }

    /// Validate an extension backup before asking to restore it.
    pub fn inspect_backup(text: String) -> Result<u32, String> {
        Ok(model::open(backup::parse(&text)?)?["games"]
            .as_array()
            .unwrap()
            .len() as u32)
    }
}

async fn replace(raw: Value, sign_out: bool) -> Result<(), String> {
    let next = model::open(raw)?;
    if sign_out {
        crate::sync::Xbox::logout().await?;
    } else {
        crate::sync::Xbox::cancel().await;
    }
    commit(next)?;
    scores::invalidate();
    Ok(())
}

impl Library {
    /// Return only new, valid manual games, preserving input order.
    pub(crate) fn manual(text: String, existing: Vec<String>) -> Vec<Value> {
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
}

#[cfg(test)]
#[path = "../tests/unit/library.rs"]
mod tests;
