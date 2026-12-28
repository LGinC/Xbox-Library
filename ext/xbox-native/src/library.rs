use std::{sync::Arc, time::Duration};

use futures_util::lock::Mutex;
use nsh_core::{
    prelude::*,
    time::{Instant, now},
};
use serde_json::{Value, json};

use crate::{
    backup,
    database::{Patch, Store},
    index::GameIndex,
    localize, model, scores,
};

pub(crate) const PENDING_LOGOUT: &str = "_pendingLogout";

type Current = Option<Instance<GameIndex>>;

#[derive(Default)]
struct ScrollUntil(Option<Instant>);

pub(crate) fn scroll_delay() -> Duration {
    global::<ScrollUntil>().with(|s| {
        s.0.map(|until| until.saturating_duration_since(now()))
            .unwrap_or_default()
    })
}

// Give row recycling priority over publishing background updates.
pub(crate) async fn after_scroll() {
    loop {
        let delay = scroll_delay();
        if delay.is_zero() {
            break;
        }
        timer(delay).await;
    }
}

#[derive(Default)]
struct LibraryWrites(Arc<Mutex<()>>);

pub(crate) async fn lock() -> futures_util::lock::OwnedMutexGuard<()> {
    global::<LibraryWrites>()
        .with(|writes| writes.0.clone())
        .lock_owned()
        .await
}

pub(crate) fn read<T>(f: impl FnOnce(&GameIndex) -> T) -> Option<T> {
    global::<Current>().with(|current| current.as_ref().map(|index| index.with(f)))
}

pub(crate) fn snapshot() -> Value {
    read(GameIndex::snapshot).unwrap_or_default()
}

fn publish(data: Value) {
    crate::media::invalidate();
    global::<Current>().set(Some(Instance::new(GameIndex::build(data))));
}

pub(crate) async fn apply(
    _write: futures_util::lock::OwnedMutexGuard<()>,
    mut patch: Patch,
) -> Result<(), String> {
    // A background lookup can complete after the user hid the game.
    read(|index| {
        patch.fields.retain(|(key, id), value| {
            index
                .get(id)
                .is_some_and(|(_, r)| r.fields.get(*key) != value.as_ref())
        })
    })
    .ok_or("storage.failed")?;
    if patch.translations.is_empty()
        && patch.media.is_none()
        && patch.fields.is_empty()
        && patch.meta.is_empty()
    {
        return Ok(());
    }
    let patch = Store::current()?.apply(patch).await?;
    let next = read(|index| index.updated(patch)).ok_or("storage.failed")?;
    global::<Current>().set(Some(Instance::new(next)));
    Ok(())
}

pub(crate) async fn commit(
    _write: futures_util::lock::OwnedMutexGuard<()>,
    old: Value,
    data: Value,
) -> Result<(), String> {
    if !data.is_object() {
        return Err("backup.invalid".into());
    }
    let data = Store::current()?.write(Some(old), data, false).await?;
    let next = read(|index| GameIndex::reconcile(data, Some(index))).ok_or("storage.failed")?;
    global::<Current>().set(Some(Instance::new(next)));
    Ok(())
}

/// Local library. A failed write leaves the previous snapshot intact.
#[module]
pub struct Library;

#[module]
impl Library {
    /// Reserve a short quiet period for the list, including wheel and momentum scrolling.
    pub async fn scrolled() {
        global::<ScrollUntil>().set(ScrollUntil(Some(now() + Duration::from_millis(160))));
    }

    /// Subscribe once to the current, read-only revision of the library.
    pub async fn observe(sys: System) -> Result<Signal<Option<Instance<GameIndex>>>, String> {
        let _write = lock().await;
        let current = global::<Current>();
        if current.with(Option::is_none) {
            let (store, mut data, fresh, pending) = Store::init(sys).await?;
            if pending {
                data = store.replace(data, crate::sync::forget_login()).await?;
            }
            global::<InitialSync>().set(InitialSync(fresh && crate::vault::present()));
            global::<Option<Store>>().set(Some(store));
            publish(data);
        }
        Ok(current)
    }

    /// A new database can reuse an existing protected Xbox grant.
    pub async fn initial_sync() -> bool {
        global::<InitialSync>().with(|s| s.0)
    }

    /// Validate one intent, then publish only after storage accepts the write.
    pub async fn edit(action: String, args: Value) -> Result<(), String> {
        let write = lock().await;
        let now = nsh_core::time::unix_ms() as i64;
        if matches!(action.as_str(), "add" | "hide" | "unhide") {
            let old = snapshot();
            let mut next = old.clone();
            crate::edits::edit(&mut next, &action, &args, now)?;
            commit(write, old, next).await?;
        } else {
            let patch = read(|index| index.edit(&action, &args, now)).ok_or("backup.invalid")??;
            apply(write, patch).await?;
        }
        if matches!(action.as_str(), "match" | "lengths" | "add") {
            scores::invalidate();
        }
        Ok(())
    }

    /// Apply local prices only to the order snapshot that produced them.
    pub async fn save_order_prices(
        revision: u32,
        currency: String,
        prices: Value,
    ) -> Result<(), String> {
        let write = lock().await;
        if read(|index| index.library_revision) != Some(revision) {
            return Ok(());
        }
        let old = snapshot();
        let mut next = old.clone();
        crate::exchange::save(&mut next["orders"], &currency, &prices)?;
        if next["orders"] != old["orders"] {
            commit(write, old, next).await?;
        }
        Ok(())
    }

    /// Validate and persist one supported preference.
    pub async fn preference(key: String, value: Value) -> Result<(), String> {
        let write = lock().await;
        let mut next = read(|index| index.meta.clone()).ok_or("backup.invalid")?;
        model::preference(&mut next, &key, value)?;
        let Value::Object(mut meta) = next else {
            return Err("backup.invalid".into());
        };
        read(|index| meta.retain(|key, value| index.meta[key] != *value));
        apply(
            write,
            Patch {
                meta,
                ..Default::default()
            },
        )
        .await?;
        if key == "lang" {
            localize::cancel();
        }
        Ok(())
    }

    /// Bytes held by downloaded images and cached Store details.
    pub async fn cache_size() -> Result<f64, String> {
        Ok(Store::current()?.cache_size().await? as f64)
    }

    /// Remove only data that can be downloaded again.
    pub async fn clear_cache() -> Result<(), String> {
        let _write = lock().await;
        crate::media::invalidate();
        Store::current()?.clear_cache().await
    }

    /// Remove the collection, optionally resetting all personal data.
    pub async fn clear(reset: bool) -> Result<(), String> {
        let _write = lock().await;
        let mut raw = json!({});
        if !reset {
            let mut data = snapshot();
            for key in [
                "lang",
                "account",
                "settings",
                "marks",
                "hidden",
                "lists",
                "activity",
                "_profiles",
                "stamps",
            ] {
                raw[key] = data[key].take();
            }
        }
        replace(raw, reset).await
    }

    /// Validate a portable backup before replacing the local library.
    pub async fn restore(sys: System, text: String) -> Result<(), String> {
        Self::observe(sys).await?;
        let _write = lock().await;
        let mut next = backup::parse(&text)?;
        let current = snapshot();
        if let Some(id) = model::open(next.clone())?["account"]["xuid"].as_str()
            && current["_profiles"].get(id).is_some()
        {
            return Err("account.mismatch".into());
        }
        next["_profiles"] = current["_profiles"].clone();
        replace(next, true).await
    }

    /// Swap the active library and the saved profile in the same write transaction.
    pub async fn switch_profile(id: String) -> Result<(), String> {
        let _write = lock().await;
        let next = crate::personal::switch(snapshot(), &id, nsh_core::time::unix_ms() as i64)?;
        replace(next, true).await
    }

    /// Remove one inactive local profile.
    pub async fn delete_profile(id: String) -> Result<(), String> {
        let write = lock().await;
        let old = snapshot();
        let mut next = old.clone();
        next["_profiles"]
            .as_object_mut()
            .and_then(|p| p.remove(&id))
            .ok_or("backup.invalid")?;
        commit(write, old, next).await
    }

    /// Export the current profile's marks and their edit times.
    pub async fn personal_data() -> String {
        crate::personal::export(&snapshot())
    }

    /// Preview or merge validated changes from another device.
    pub async fn merge_personal(text: String, choice: String) -> Result<Value, String> {
        let write = lock().await;
        let old = snapshot();
        let mut next = old.clone();
        let result =
            crate::personal::merge(&mut next, &text, &choice, nsh_core::time::unix_ms() as i64)?;
        if choice != "preview" && next != old {
            commit(write, old, next).await?;
        }
        Ok(result)
    }

    /// Export a portable extension-format backup without session data.
    pub async fn backup() -> String {
        read(|index| backup::create(&index.snapshot())).unwrap_or_default()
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
    let store = Store::current()?;
    let data = if sign_out {
        store.replace(next, crate::sync::forget_login()).await?
    } else {
        crate::sync::Xbox::cancel().await;
        store.write(None, next, true).await?
    };
    publish(data);
    scores::invalidate();
    Ok(())
}

#[derive(Default)]
struct InitialSync(bool);
