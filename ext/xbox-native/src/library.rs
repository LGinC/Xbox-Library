use std::sync::Arc;

use futures_util::lock::Mutex;
use nsh_core::{prelude::*, storage::Storage};
use serde_json::{Value, json};

use crate::{backup, index::GameIndex, localize, model, scores};

const KEY: &str = "library";
const PENDING_LOGOUT: &str = "_pendingLogout";

type Current = Option<Instance<GameIndex>>;

#[derive(Default)]
struct LibraryWrites(Arc<Mutex<()>>);

fn writes() -> Arc<Mutex<()>> {
    global::<LibraryWrites>().with(|writes| writes.0.clone())
}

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
    // A background result belongs to the library that is being replaced.
    let _write = writes().try_lock_owned().ok_or("sync.stopped")?;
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
        let _write = writes().lock_owned().await;
        let current = global::<Current>();
        if current.with(Option::is_none) {
            let text = Storage::get_item(KEY).unwrap_or_else(|| "{}".into());
            let raw: Value = serde_json::from_str(&text).map_err(|_| "backup.invalid")?;
            let pending = raw[PENDING_LOGOUT] == true;
            let data = model::open(raw)?;
            if pending {
                crate::sync::Xbox::logout().await?;
                commit(data)?;
            } else {
                publish(data);
            }
        }
        Ok(current)
    }

    /// Validate one intent, then publish only after storage accepts the write.
    pub async fn edit(action: String, args: Value) -> Result<(), String> {
        let _write = writes().lock_owned().await;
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
        let _write = writes().lock_owned().await;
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
        let _write = writes().lock_owned().await;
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
        let _write = writes().lock_owned().await;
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
    let mut next = model::open(raw)?;
    if sign_out {
        let previous = Storage::get_item(KEY);
        // Startup completes the logout if the process exits during keyring access.
        next[PENDING_LOGOUT] = Value::Bool(true);
        Storage::set_item(KEY, next.to_string()).map_err(|_| "quota")?;
        if let Err(reason) = crate::sync::Xbox::logout().await {
            match previous {
                Some(text) => Storage::set_item(KEY, text).map_err(|_| "quota")?,
                None => Storage::remove_item(KEY),
            }
            return Err(reason);
        }
        next.as_object_mut().unwrap().remove(PENDING_LOGOUT);
    } else {
        crate::sync::Xbox::cancel().await;
    }
    commit(next)?;
    scores::invalidate();
    Ok(())
}
