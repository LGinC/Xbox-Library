use std::{sync::Arc, time::Duration};

use futures_channel::oneshot;
use futures_util::{
    future::{Either, select},
    lock::Mutex,
};
use nsh_core::{
    prelude::*,
    storage::Storage,
    time::{Instant, now},
};
use serde_json::{Value, json};

use crate::{
    backup,
    database::{Patch, Store},
    exchange,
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

pub(crate) fn require_online() -> Result<(), String> {
    if read(|index| index.meta["settings"]["online"] == true) == Some(true) {
        Ok(())
    } else {
        Err("auth.offline".into())
    }
}

pub(crate) fn snapshot() -> Value {
    read(GameIndex::snapshot).unwrap_or_default()
}

struct RateLookup {
    revision: u32,
    target: String,
    _cancel: oneshot::Sender<()>,
}

fn publish_index(next: GameIndex) {
    let request = global::<Option<RateLookup>>();
    if request.with(|active| {
        active
            .as_ref()
            .is_some_and(|r| !exchange::current(&next, r.revision, &r.target))
    }) {
        request.set(None);
    }
    global::<Current>().set(Some(Instance::new(next)));
}

fn publish(data: Value) {
    crate::media::invalidate();
    publish_index(GameIndex::build(data));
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
        && patch.orders.is_empty()
        && patch.delete_profile.is_none()
        && patch.media.is_none()
        && patch.fields.is_empty()
        && patch.meta.is_empty()
    {
        return Ok(());
    }
    let patch = Store::current()?.apply(patch).await?;
    let next = read(|index| index.updated(patch)).ok_or("storage.failed")?;
    publish_index(next);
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
    publish_index(next);
    Ok(())
}

#[derive(JsObject)]
pub struct PersonalMerge {
    count: usize,
    conflicts: usize,
}

#[derive(Default)]
struct OpenFailed(bool);

async fn decode_backup(text: String) -> Result<Value, String> {
    blocking(move || model::open(backup::parse(&text)?))
        .await
        .map_err(|_| "storage.failed")?
}

async fn initialize(sys: System, recovery: Option<Value>) -> Result<(), String> {
    let (store, mut data, fresh, pending) = Store::init(sys, recovery).await?;
    if pending {
        data = store.replace(data, crate::sync::forget_login()).await?;
    }
    global::<InitialSync>().set(InitialSync(fresh && crate::vault::present()));
    global::<Option<Store>>().set(Some(store));
    global::<OpenFailed>().set(OpenFailed(false));
    publish(data);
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
        if current.with(Option::is_none)
            && let Err(error) = initialize(sys, None).await
        {
            global::<OpenFailed>().set(OpenFailed(true));
            return Err(error);
        }
        Ok(current)
    }

    /// Recover only after startup failed, preserving the unreadable database separately.
    pub async fn recover(sys: System, text: Option<String>) -> Result<(), String> {
        let _write = lock().await;
        if !global::<OpenFailed>().with(|state| state.0) {
            return Err("storage.failed".into());
        }
        let data = match text {
            Some(text) => decode_backup(text).await?,
            None => model::open(json!({}))?,
        };
        initialize(sys, Some(data)).await
    }

    /// Maximum UTF-8 byte count for both backup and personal data transfers.
    pub fn transfer_limit() -> u32 {
        backup::TRANSFER_LIMIT as u32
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

    /// Default local currency for an app language when no override is set.
    pub fn currency_for_language(lang: String) -> String {
        exchange::language_currency(&lang).into()
    }

    /// Returns false only if transient rate failures exhausted their retries.
    pub async fn refresh_order_prices(revision: u32, currency: String) -> Result<bool, String> {
        let Some(orders) = read(|index| {
            exchange::current(index, revision, &currency).then(|| index.orders.clone())
        })
        .ok_or("storage.failed")?
        else {
            return Ok(true);
        };
        let active = global::<Option<RateLookup>>();
        let (tx, stop) = oneshot::channel();
        active.set(Some(RateLookup {
            revision,
            target: currency.clone(),
            _cancel: tx,
        }));
        // Dropping the sender cancels requests, retry timers and waiting for a
        // writer. Never interrupt an accepted database write before publication.
        let lookup = std::pin::pin!(async {
            let (patch, failed) = exchange::historical_prices(&orders, &currency).await?;
            let write = if patch.orders.is_empty() {
                None
            } else {
                after_scroll().await;
                Some(lock().await)
            };
            Ok::<_, String>((patch, failed, write))
        });
        let Either::Right((result, _)) = select(stop, lookup).await else {
            return Ok(true);
        };
        active.set(None);
        let (patch, failed, write) = result?;
        if read(|index| exchange::current(index, revision, &currency)) != Some(true) {
            return Ok(true);
        }
        if let Some(write) = write {
            apply(write, patch).await?;
        }
        Ok(!failed)
    }

    /// Validate and persist one supported preference.
    pub async fn preference(key: String, value: Value) -> Result<(), String> {
        let write = lock().await;
        let mut next = read(|index| index.meta.as_ref().clone()).ok_or("backup.invalid")?;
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
        if key == "lang" || (key == "online" && require_online().is_err()) {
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
        Store::current()?.clear_cache().await?;
        // Remove legacy Storage entries as well so the next launch cannot re-import them.
        for key in crate::gamepass::CACHE_KEYS {
            Storage::remove_item(key);
        }
        Ok(())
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
                "wishlist",
                "wishLists",
                "wishStamps",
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
        let mut next = decode_backup(text).await?;
        if let Some(id) = next["account"]["xuid"].as_str()
            && read(|index| index.has_profile(id)) == Some(true)
        {
            return Err("account.mismatch".into());
        }
        next["_profiles"] = read(GameIndex::profile_data).ok_or("storage.failed")?;
        replace_validated(next, true).await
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
        if read(|index| index.has_profile(&id)) != Some(true) {
            return Err("backup.invalid".into());
        }
        apply(
            write,
            Patch {
                delete_profile: Some(id),
                ..Default::default()
            },
        )
        .await
    }

    /// Export the current profile's marks, wishes and their edit times.
    pub async fn personal_data() -> Result<String, String> {
        let data = read(GameIndex::personal_data).ok_or("storage.failed")?;
        backup::checked_export(crate::personal::export(&data))
    }

    /// Preview or merge validated changes from another device.
    pub async fn merge_personal(text: String, choice: String) -> Result<PersonalMerge, String> {
        backup::check_size(&text)?;
        let write = lock().await;
        let old = (choice != "preview").then(snapshot);
        let mut next = match &old {
            Some(data) => data.clone(),
            None => read(GameIndex::personal_data).ok_or("storage.failed")?,
        };
        let result =
            crate::personal::merge(&mut next, &text, &choice, nsh_core::time::unix_ms() as i64)?;
        if let Some(old) = old
            && next != old
        {
            commit(write, old, next).await?;
        }
        Ok(PersonalMerge {
            count: result["count"].as_u64().unwrap() as usize,
            conflicts: result["conflicts"].as_u64().unwrap() as usize,
        })
    }

    /// Export a portable extension-format backup without session data.
    pub async fn backup() -> Result<String, String> {
        let data = read(GameIndex::backup_data).ok_or("storage.failed")?;
        blocking(move || backup::checked_export(backup::create(&data)))
            .await
            .map_err(|_| "storage.failed")?
    }

    /// Validate an extension backup before asking to restore it.
    pub async fn inspect_backup(text: String) -> Result<u32, String> {
        Ok(decode_backup(text).await?["games"]
            .as_array()
            .unwrap()
            .len() as u32)
    }
}

async fn replace(raw: Value, sign_out: bool) -> Result<(), String> {
    replace_validated(model::open(raw)?, sign_out).await
}

async fn replace_validated(next: Value, sign_out: bool) -> Result<(), String> {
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
