use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    future::Future,
    rc::Rc,
};

use futures_channel::oneshot;
use futures_util::future::{AbortHandle, AbortRegistration, Abortable, Either, select};
use futures_util::lock::Mutex;
use nsh_core::{
    element::{JsHost, JsIn, JsOwned, JsValue, PropError, TsTypes},
    prelude::*,
};
use serde_json::{Value, json};

use crate::{
    achievements, auth,
    database::Store,
    library, localize,
    merge::Inventory,
    oauth,
    playlist::{TrailerRendition, captions},
    vault, xbox,
};

#[derive(JsObject)]
pub struct SyncProgress {
    stage: String,
    current: usize,
    total: usize,
}

pub(crate) fn report(progress: &Callback<SyncProgress>, stage: &str, current: usize, total: usize) {
    progress.post(SyncProgress {
        stage: stage.into(),
        current,
        total,
    });
}

#[derive(Debug, PartialEq, JsObject)]
pub struct SyncResult {
    owned: usize,
    gold: usize,
    history: usize,
    time_unavailable: bool,
    extras_unavailable: bool,
    extras: usize,
    added: usize,
    hidden: usize,
}

#[derive(Default)]
struct Login {
    generation: Cell<u64>,
    pending: Cell<Option<oneshot::Sender<()>>>,
    gate: Rc<Mutex<()>>,
}

// History and achievements share the account's live ticket until sign-out.
type LiveTicket = Option<(String, String)>;

pub(crate) fn live_ticket(xuid: &str) -> Option<String> {
    global::<LiveTicket>().with(|value| {
        value
            .as_ref()
            .filter(|(id, _)| id == xuid)
            .map(|(_, ticket)| ticket.clone())
    })
}

fn cancel_pending() -> u64 {
    localize::cancel();
    crate::enrich::clear();
    global::<LiveTicket>().set(None);
    global::<Login>().with(|login| {
        login.pending.take();
        let next = login.generation.get().wrapping_add(1);
        login.generation.set(next);
        next
    })
}

pub(crate) async fn forget_login() -> Result<(), String> {
    vault::delete(cancel_pending()).await
}

pub(crate) fn check_login(generation: u64) -> Result<(), String> {
    if global::<Login>().with(|login| login.generation.get() == generation) {
        Ok(())
    } else {
        Err("auth.cancelled".into())
    }
}

// Only network work can be dropped. A keyring write must finish or roll back.
async fn request<T>(
    generation: u64,
    work: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    check_login(generation)?;
    let (tx, rx) = oneshot::channel();
    global::<Login>().with(|login| login.pending.set(Some(tx)));
    let work = std::pin::pin!(work);
    match select(rx, work).await {
        Either::Left(_) => Err("auth.cancelled".into()),
        Either::Right((result, _)) => result,
    }
}

fn check_account(snapshot: &Value, xuid: &str) -> Result<(), String> {
    match snapshot["account"]["xuid"].as_str() {
        Some(existing) if !existing.is_empty() && existing != xuid => {
            Err("account.mismatch".into())
        }
        _ => Ok(()),
    }
}

fn check_catalog(snapshot: &Value, inventory: &Inventory) -> Result<(), String> {
    if inventory.unknown.is_empty() {
        return Ok(());
    }
    let hidden = snapshot["hidden"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .map(|entry| &entry["game"]);
    let mut previous = snapshot["games"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(hidden)
        .chain(snapshot["extras"].as_array().into_iter().flatten());
    let unknown = |id: &Value| id.as_str().is_some_and(|id| inventory.unknown.contains(id));
    if previous.any(|item| {
        unknown(&item["productId"])
            || item["baseProductIds"]
                .as_array()
                .into_iter()
                .flatten()
                .any(unknown)
    }) {
        return Err("sync.incomplete".into());
    }
    Ok(())
}

async fn authorize(
    generation: u64,
    show: Option<&Callback<String>>,
) -> Result<auth::Session, String> {
    let refresh = vault::read(generation).await?;
    let grant = if let Some(token) = &refresh {
        match request(generation, oauth::refresh(token)).await {
            Err(reason) if matches!(reason.as_str(), "auth.expired" | "auth.denied") => {
                vault::delete(generation).await?;
                return Err("auth.expired".into());
            }
            result => result?,
        }
    } else {
        request(generation, oauth::interactive(show.ok_or("auth.expired")?)).await?
    };
    if refresh.is_some() {
        vault::write(&grant.refresh, generation).await?;
    }
    let session = request(generation, oauth::exchange(&grant.access)).await?;
    if let Some(Err(reason)) = library::read(|index| {
        if index.has_profile(&session.xuid) {
            Err("account.mismatch".into())
        } else {
            check_account(&index.meta, &session.xuid)
        }
    }) {
        if refresh.is_some() {
            vault::delete(generation).await?;
        }
        return Err(reason);
    }
    if refresh.is_none() {
        vault::write(&grant.refresh, generation).await?;
    }
    Ok(session)
}

pub(crate) async fn with_live_ticket<T>(
    load: impl AsyncFn(&str, &str) -> Result<T, String>,
) -> Result<T, String> {
    let xuid = library::read(|index| auth::text(&index.meta["account"]["xuid"]).map(str::to_owned))
        .flatten()
        .ok_or("auth.expired")?;
    let (generation, gate) =
        global::<Login>().with(|login| (login.generation.get(), login.gate.clone()));
    // A silent renewal must not replace the pending sync request or rotate its grant twice.
    let _guard = gate.lock().await;
    check_login(generation)?;
    if let Some(xbl) = live_ticket(&xuid) {
        let result = request(generation, load(&xuid, &xbl)).await;
        if !matches!(&result, Err(reason) if reason == "HTTP 401") {
            return result;
        }
        global::<LiveTicket>().set(None);
    }
    let session = authorize(generation, None).await?;
    check_login(generation)?;
    global::<LiveTicket>().set(Some((session.xuid, session.xbl.clone())));
    request(generation, load(&xuid, &session.xbl)).await
}

// Listen on the caller's own signal so closing a player or sheet cancels only its requests.
pub struct AbortSignal(pub(crate) AbortRegistration);

impl AbortSignal {
    pub(crate) fn is_aborted(&self) -> bool {
        self.0.handle().is_aborted()
    }
}

impl JsValue for AbortSignal {
    fn ts_type(_: &mut TsTypes) -> String {
        "AbortSignal".into()
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        let (handle, registration) = AbortHandle::new_pair();
        if bool::from_js(value.field("aborted")?.get())? {
            handle.abort();
        } else {
            let host = value.host();
            let event = JsOwned::new(host, host.new_string("abort")?);
            let listener = JsOwned::new(host, host.new_function(Box::new(move || handle.abort()))?);
            let options = JsOwned::new(host, host.new_object()?);
            host.set_field(options.get().raw(), "once", host.new_bool(true))?;
            value.invoke(
                "addEventListener",
                &[event.get(), listener.get(), options.get()],
            )?;
        }
        Ok(Self(registration))
    }

    fn to_js<'a>(&self, _: &'a dyn JsHost) -> Result<JsOwned<'a>, PropError> {
        Err(PropError("AbortSignal is input-only".into()))
    }
}

/// Microsoft device sign-in and Store inventory sync.
#[module]
pub struct Xbox;

#[module]
impl Xbox {
    /// Only the short user code crosses the UI bridge.
    pub async fn connect(
        #[args(code)] show: Callback<String>,
        progress: Callback<SyncProgress>,
    ) -> Result<SyncResult, String> {
        let generation = cancel_pending();
        let gate = global::<Login>().with(|login| login.gate.clone());
        let _guard = gate.lock().await;
        let session = authorize(generation, Some(&show)).await?;
        check_login(generation)?;
        show.post(String::new());
        let resume = Store::current()?.resume_sync(&session.xuid).await?;
        let inventory = request(generation, xbox::owned(&session, &progress, &resume)).await?;
        let write = library::lock().await;
        check_login(generation)?;
        report(&progress, "saving", 0, 0);
        let snapshot = library::snapshot();
        check_account(&snapshot, &session.xuid)?;
        check_catalog(&snapshot, &inventory)?;
        let account = json!({"xuid":session.xuid, "gamertag":session.gamertag});
        let next_sync_time = nsh_core::time::unix_ms() as i64;
        let (patch, summary) = combine(&snapshot, account, inventory, next_sync_time);
        localize::cancel();
        let mut next = snapshot.clone();
        let Value::Object(fields) = patch else {
            return Err("backup.invalid".into());
        };
        next.as_object_mut().ok_or("backup.invalid")?.extend(fields);
        if next["settings"]["hunter"]["xuid"] == "" {
            next["settings"]["hunter"]["xuid"] = next["account"]["xuid"].clone();
        }
        crate::wishlist::archive_owned(&mut next, next_sync_time);
        library::commit(write, snapshot, next).await?;
        check_login(generation)?;
        global::<LiveTicket>().set(Some((session.xuid, session.xbl)));
        Ok(summary)
    }

    /// Cancel pending authorization and inventory requests.
    pub async fn cancel() {
        cancel_pending();
    }

    /// Check for a saved grant without unlocking the keyring.
    pub async fn signed_in() -> bool {
        vault::present()
    }

    /// Forget the protected refresh token.
    pub async fn logout() -> Result<(), String> {
        let generation = cancel_pending();
        let gate = global::<Login>().with(|login| login.gate.clone());
        let _guard = gate.lock().await;
        vault::delete(generation).await?;
        if let Ok(store) = Store::current() {
            store.clear_sync().await?;
        }
        Ok(())
    }

    /// Load one game's achievements without starting interactive sign-in or a library sync.
    pub async fn achievements(
        title_id: String,
        lang: String,
    ) -> Result<Vec<achievements::Achievement>, String> {
        let title = title_id
            .parse::<u32>()
            .ok()
            .filter(|id| *id != 0)
            .ok_or("sync.incomplete")?;
        let locale = localize::region(&lang)?;
        with_live_ticket(async |xuid, xbl| achievements::load(xuid, xbl, title, locale).await).await
    }

    /// Resolve a public guide without returning a secret's English name to the list.
    pub async fn achievement_guide(
        game: String,
        item: achievements::Achievement,
        lang: String,
        signal: AbortSignal,
    ) -> String {
        achievements::guide(&game, item, &lang, signal.0).await
    }

    /// Load the preferred caption track or the nearest usable language.
    pub async fn trailer_captions(
        tracks: Vec<TrailerRendition>,
        selected: String,
        signal: AbortSignal,
    ) -> captions::TrailerCaptions {
        Abortable::new(captions::load(tracks, &selected), signal.0)
            .await
            .unwrap_or_default()
    }

    /// Public Store details for the selected game. No account ticket is sent.
    pub async fn media(
        product_id: String,
        lang: String,
    ) -> Result<crate::media::StoreMedia, String> {
        crate::media::load(product_id, localize::region(&lang)?).await
    }

    /// Bypass the Store cache and update only the selected game.
    pub async fn refresh_store(id: String) -> Result<crate::media::StoreMedia, String> {
        crate::media::refresh(&id).await
    }

    /// Resolve product titles in the selected language.
    pub async fn localize(force: bool, progress: Callback<SyncProgress>) -> Result<String, String> {
        let lang = library::read(|index| index.meta["lang"].clone()).unwrap_or_default();
        localize::run(lang.as_str().unwrap_or("zh-CN"), force, &progress).await
    }
}

fn merge_marks(target: &mut Value, source: Value) {
    let (Value::Object(target), Value::Object(mark)) = (target, source) else {
        return;
    };
    let source_status = mark.get("statusAt").and_then(Value::as_u64);
    let local_status = target.get("statusAt").and_then(Value::as_u64);
    for (field, mut value) in mark {
        if matches!(field.as_str(), "status" | "statusAt") {
            if local_status > source_status
                || target.get("unplayed").and_then(Value::as_u64) > source_status
            {
                continue;
            }
            target.remove("unplayed");
        }
        if matches!(field.as_str(), "played" | "unplayed") {
            if ["played", "unplayed"]
                .into_iter()
                .any(|key| target.get(key).and_then(Value::as_u64) > value.as_u64())
            {
                continue;
            }
            target.remove("played");
            target.remove("unplayed");
            if field == "unplayed" {
                if local_status > value.as_u64() {
                    continue;
                }
                target.remove("status");
                target.remove("statusAt");
            }
        }
        if field == "note"
            && let Some(existing) = target.get("note").and_then(Value::as_str)
            && let Some(note) = value.as_str()
            && existing != note
        {
            value = json!(format!("{existing}\n\n{note}"));
        }
        target.insert(field, value);
    }
}

pub(crate) fn move_personal_data(snapshot: &Value, patch: &mut Value, from: &str, to: &str) {
    for key in ["marks", "stamps", "overrides", "mc", "hltb", "hidden"] {
        // The cache belongs to the chosen Metacritic match, even when it is still empty.
        let move_match = key == "mc" && snapshot["overrides"].get(from).is_some();
        let deletion = key == "marks" && snapshot["stamps"].get(from).is_some();
        if snapshot[key].get(from).is_none()
            && !((move_match || deletion) && snapshot[key].get(to).is_some())
        {
            continue;
        }
        if patch.get(key).is_none() {
            patch[key] = snapshot[key].clone();
        }
        let Some(entries) = patch[key].as_object_mut() else {
            continue;
        };
        if move_match {
            entries.remove(to);
        }
        if key == "marks" {
            let mut source = entries.remove(from).unwrap_or_else(|| json!({}));
            let mut target = entries.remove(to).unwrap_or_else(|| json!({}));
            // A stamped empty group is a deletion, not a missing edit.
            for (group, fields) in crate::personal::GROUPS {
                let incoming = snapshot["stamps"][from][*group]
                    .as_u64()
                    .unwrap_or_default();
                let local = snapshot["stamps"][to][*group].as_u64().unwrap_or_default();
                if *group == "note" && target["note"].is_string() && source["note"].is_string() {
                    continue;
                }
                let older = if local > incoming {
                    &mut source
                } else if incoming > 0 {
                    &mut target
                } else {
                    continue;
                };
                if let Some(mark) = older.as_object_mut() {
                    mark.retain(|key, _| !fields.contains(&key.as_str()));
                }
            }
            merge_marks(&mut target, source);
            if target.as_object().is_some_and(|mark| !mark.is_empty()) {
                entries.insert(to.to_owned(), target);
            }
            continue;
        }
        let Some(source) = entries.remove(from) else {
            continue;
        };
        if key == "mc" && !move_match && snapshot["overrides"].get(to).is_some() {
            continue;
        }
        let Some(target) = entries.get_mut(to) else {
            entries.insert(to.to_owned(), source);
            continue;
        };
        // The source is the active game. Its edits take precedence over an inactive ID.
        match key {
            "stamps" => {
                if let (Some(old), Value::Object(incoming)) = (target.as_object_mut(), source) {
                    for (key, value) in incoming {
                        if old.get(&key).and_then(Value::as_u64) < value.as_u64() {
                            old.insert(key, value);
                        }
                    }
                }
            }
            "overrides" => *target = source,
            "hltb"
                if source["manual"] == true
                    && (target["manual"] != true
                        || source["ts"].as_u64() >= target["ts"].as_u64()) =>
            {
                *target = source
            }
            _ => {}
        }
    }
}

pub(crate) fn remap_history(data: &mut Value, moved: &HashMap<&str, &str>) {
    if moved.is_empty() {
        return;
    }
    let remap = |id: &mut Value| {
        if let Some(to) = id.as_str().and_then(|id| moved.get(id)) {
            *id = json!(to);
        }
    };
    if let Some(series) = data.pointer_mut("/settings/series") {
        crate::series::remap(series, moved);
    }
    for path in ["/home/challenge/base", "/settings/passBudget/confirmed"] {
        let Some(ids) = data.pointer_mut(path).and_then(Value::as_array_mut) else {
            continue;
        };
        let mut seen = HashSet::new();
        ids.retain_mut(|id| {
            remap(id);
            seen.insert(id.clone())
        });
    }
    if data["activity"]["log"].is_array() {
        for log in data["activity"]["log"].as_array_mut().unwrap() {
            for change in log["changes"].as_array_mut().into_iter().flatten() {
                remap(&mut change["id"]);
            }
        }
    }
}

fn extra_key(extra: &Value) -> Option<(&str, &str)> {
    Some((
        extra["productId"].as_str()?,
        extra["parentProductId"].as_str()?,
    ))
}

fn combine(
    snapshot: &Value,
    account: Value,
    mut inventory: Inventory,
    now: i64,
) -> (Value, SyncResult) {
    if inventory.extras_unavailable {
        let known: HashMap<_, _> = snapshot["extras"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|extra| Some((extra_key(extra)?, extra["igdbId"].as_u64()?)))
            .collect();
        for extra in &mut inventory.extras {
            if extra["igdbId"].is_null()
                && let Some(id) = extra_key(extra).and_then(|key| known.get(&key))
            {
                extra["igdbId"] = json!(id);
            }
        }
    }
    crate::merge::filter_consumables(&mut inventory);
    let Inventory {
        mut games,
        mut orders,
        extras,
        time_unavailable,
        extras_unavailable,
        mut editions,
        ..
    } = inventory;
    crate::enrich::retain(snapshot, &mut games);
    let previous = snapshot["games"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut patch =
        json!({"account": account, "sync":snapshot["sync"], "hidden":snapshot["hidden"]});
    // Unhiding must never restore a revoked product from a stale snapshot.
    if let Some(hidden) = patch["hidden"].as_object_mut() {
        for entry in hidden.values_mut() {
            if entry["game"]["source"] == "xbox" {
                entry["game"] = Value::Null;
            }
        }
    }
    let mut added = 0;
    let mut changes = Vec::new();
    let before_hidden = games.len();
    let old: HashMap<_, _> = crate::merge::library_games(snapshot)
        .filter_map(|game| Some((game["id"].as_str()?, game)))
        .collect();
    let current: HashSet<_> = games
        .iter()
        .filter_map(|game| game["id"].as_str())
        .collect();
    let identities = old.values().copied().chain(games.iter());
    editions.include_editions(identities.clone());
    let mut moved: HashMap<_, _> = editions.moves(&current).collect();
    let prior = |id: &str| {
        old.get(id)
            .copied()
            .or_else(|| snapshot["hidden"].get(id).map(|entry| &entry["game"]))
    };
    // A product may also be known by a history ID, but only one previous game can win.
    let mut by_target: HashMap<_, _> = moved
        .iter()
        .filter_map(|(&from, &to)| Some((to, prior(from)?)))
        .collect();
    let titles = crate::merge::ProductLinks::titles(identities);
    let mut selected = crate::merge::ProductLinks::default();
    // A manual Store selection may later arrive as an owned product or just a
    // history title. Only an exact product match may carry its personal data.
    let manual_products: HashMap<_, _> = old
        .iter()
        .filter(|(_, game)| game["source"] == "manual")
        .filter_map(|(&id, game)| Some((game["productId"].as_str()?, id)))
        .collect();
    if !manual_products.is_empty() {
        for game in &games {
            if let Some(from) = game["productId"]
                .as_str()
                .and_then(|id| manual_products.get(id))
                && let Some(to) = game["id"].as_str()
                && *from != to
            {
                selected.link(from, to);
            }
        }
    }
    for (from, to) in selected.moves(&current).chain(titles.moves(&current)) {
        if !moved.contains_key(from)
            && !by_target.contains_key(to)
            && !old.contains_key(to)
            && let Some(previous) = prior(from)
        {
            by_target.insert(to, previous);
            moved.insert(from, to);
        }
    }
    moved.retain(|from, to| !by_target.contains_key(*to) || prior(from).is_some());
    for (from, to) in &moved {
        move_personal_data(snapshot, &mut patch, from, to);
    }
    let manual = previous
        .iter()
        .filter(|game| {
            game["source"] == "manual"
                && game["id"]
                    .as_str()
                    .is_some_and(|id| !current.contains(id) && !moved.contains_key(id))
        })
        .collect::<Vec<_>>();
    games.retain_mut(|game| {
        let id = game["id"].as_str().unwrap();
        let previous = old.get(id).copied().or_else(|| by_target.get(id).copied());
        let hidden = patch["hidden"].get_mut(id);
        if let Some(previous) = previous {
            let same_page = previous["id"] == id
                || id.starts_with("t:")
                || previous["id"]
                    .as_str()
                    .is_some_and(|id| id.starts_with("t:"));
            if game["productId"].is_null()
                && id.starts_with("t:")
                && previous["id"] == id
                && previous["productId"].is_string()
            {
                game["productId"] = previous["productId"].clone();
            }
            if same_page && let Some(localized) = previous.get("localized") {
                game["localized"] = localized.clone();
            }
            if previous["source"] == "manual" && game["productId"] == previous["productId"] {
                if game["img"].is_null() && previous["img"].is_string() {
                    game["img"] = previous["img"].clone();
                }
                if game["devices"].as_array().is_none_or(Vec::is_empty) {
                    game["devices"] = previous["devices"].clone();
                }
            }
            crate::merge::copy_metadata(game, previous);
            if time_unavailable
                && game["titleId"] == previous["titleId"]
                && previous["minutes"].is_number()
            {
                game["minutes"] = previous["minutes"].clone();
            }
        }
        if let Some(entry) = hidden.and_then(Value::as_object_mut) {
            entry.insert("name".into(), game["name"].clone());
            entry.insert("game".into(), game.take());
            return false;
        }
        if previous.is_none() && !old.is_empty() {
            added += 1;
        }
        if snapshot["sync"]["libAt"].is_number()
            && let Some(change) = crate::activity::change(game, previous, time_unavailable)
        {
            changes.push(change);
        }
        true
    });
    let owned = games.iter().filter(|game| game["owned"] == true).count();
    let gold = games
        .iter()
        .filter(|game| game["subscription"] == "GamesWithGold")
        .count();
    let summary = SyncResult {
        owned,
        gold,
        history: games.len() - owned - gold,
        time_unavailable,
        extras_unavailable,
        extras: extras.len(),
        added,
        hidden: before_hidden - games.len(),
    };
    games.extend(manual.into_iter().cloned());
    patch["games"] = Value::Array(games);
    crate::exchange::retain_prices(&snapshot["orders"], &mut orders);
    patch["orders"] = Value::Array(orders);
    patch["extras"] = Value::Array(extras);
    patch["sync"]["libAt"] = json!(now);
    patch["activity"] = crate::activity::record(snapshot, now, changes);
    if !moved.is_empty() && snapshot["home"]["challenge"]["base"].is_array() {
        patch["home"] = snapshot["home"].clone();
    }
    if !moved.is_empty()
        && (snapshot["settings"]["series"].is_array()
            || snapshot["settings"]["passBudget"]["confirmed"].is_array())
    {
        patch["settings"] = snapshot["settings"].clone();
    }
    remap_history(&mut patch, &moved);
    (patch, summary)
}

#[cfg(test)]
#[path = "../tests/unit/sync.rs"]
mod tests;
