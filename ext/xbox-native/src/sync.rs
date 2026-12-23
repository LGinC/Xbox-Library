use std::{collections::HashMap, rc::Rc};

use nsh_core::prelude::*;
use serde_json::{Value, json};
use time::OffsetDateTime;

use crate::{
    auth::{self, Session},
    library, localize,
    merge::merge_library,
    oauth, vault, xbox,
};

type Login = Option<Rc<Session>>;

#[derive(Clone, Default)]
struct Generations {
    login: u64,
    sync: u64,
}

impl Generations {
    fn start_login(&mut self) -> u64 {
        self.login = self.login.wrapping_add(1);
        self.sync = self.sync.wrapping_add(1);
        self.login
    }

    fn start_sync(&mut self) -> u64 {
        self.sync = self.sync.wrapping_add(1);
        self.sync
    }

    fn sync_current(
        &self,
        generation: u64,
        session: &Rc<Session>,
        active: Option<&Rc<Session>>,
    ) -> bool {
        self.sync == generation && active.is_some_and(|active| Rc::ptr_eq(active, session))
    }
}

fn current() -> Option<Rc<Session>> {
    global::<Login>()
        .with(Clone::clone)
        .filter(|session| session.expires_at > OffsetDateTime::now_utc().unix_timestamp() + 60)
}

fn cancel_pending() -> u64 {
    oauth::cancel();
    localize::cancel();
    global::<Generations>().update(|state| {
        state.start_login();
    });
    global::<Generations>().with(|state| state.login)
}

fn start_sync() -> u64 {
    global::<Generations>().update(|state| {
        state.start_sync();
    });
    global::<Generations>().with(|state| state.sync)
}

fn login_current(generation: u64) -> bool {
    global::<Generations>().with(|state| state.login == generation)
}

fn check_sync(generation: u64, session: &Rc<Session>) -> Result<(), String> {
    let active = global::<Login>().with(Clone::clone);
    let valid = global::<Generations>()
        .with(|state| state.sync_current(generation, session, active.as_ref()));
    if !valid {
        Err("auth.cancelled".into())
    } else if session.expires_at <= OffsetDateTime::now_utc().unix_timestamp() {
        Err("auth.expired".into())
    } else {
        Ok(())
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

fn check_login(generation: u64) -> Result<(), String> {
    if login_current(generation) {
        Ok(())
    } else {
        Err("auth.cancelled".into())
    }
}

async fn authorize(
    generation: u64,
    show: Option<&Callback<String>>,
) -> Result<Rc<Session>, String> {
    check_login(generation)?;
    if let Some(session) = current() {
        check_account(&library::snapshot(), &session.xuid)?;
        return Ok(session);
    }
    let mut renewed = None;
    let saved = oauth::saved().await?;
    check_login(generation)?;
    if let Some(grant) = saved {
        check_account(&library::snapshot(), &grant.xuid)?;
        let result = oauth::refresh(&grant).await;
        check_login(generation)?;
        match result {
            Err(reason) if reason == "auth.expired" => vault::delete().await?,
            result => {
                let tokens = result?;
                // Keep a rotated grant even if Xbox is temporarily unavailable.
                oauth::remember(&grant.xuid, &tokens).await?;
                renewed = Some((tokens, grant.xuid));
            }
        }
        check_login(generation)?;
    }

    let (tokens, expected) = match renewed {
        Some((tokens, xuid)) => (tokens, Some(xuid)),
        None => (oauth::interactive(show.ok_or("auth.expired")?).await?, None),
    };
    check_login(generation)?;
    let session = Rc::new(auth::exchange(&tokens.access, || !login_current(generation)).await?);
    check_login(generation)?;
    if expected.as_ref().is_some_and(|xuid| xuid != &session.xuid) {
        vault::delete().await?;
        return Err("account.mismatch".into());
    }
    check_account(&library::snapshot(), &session.xuid)?;
    if expected.is_none() {
        oauth::remember(&session.xuid, &tokens).await?;
        check_login(generation)?;
    }
    global::<Login>().set(Some(session.clone()));
    Ok(session)
}

pub(crate) async fn silent_session() -> Result<Rc<Session>, String> {
    let generation = global::<Generations>().with(|state| state.login);
    authorize(generation, None).await
}

/// Only the Microsoft authorization page and its redirect cross the UI bridge.
#[module]
pub struct Xbox;

#[module]
impl Xbox {
    /// Acquire a session on demand, retrying rejected or expired tickets once.
    pub async fn connect(#[args(url)] show: Callback<String>) -> Result<Value, String> {
        let generation = cancel_pending();
        let session = authorize(generation, Some(&show)).await?;
        show.post(String::new());
        let result = sync(session, true).await;
        match result {
            Err(reason) if matches!(reason.as_str(), "HTTP 401" | "auth.expired") => {
                check_login(generation)?;
                global::<Login>().set(None);
                let session = authorize(generation, Some(&show)).await?;
                show.post(String::new());
                sync(session, false).await
            }
            result => result,
        }
    }

    /// Pass navigation events to the pending one-shot authorization.
    pub async fn navigate(url: String) -> bool {
        oauth::navigate(&url)
    }

    /// Close a pending sign-in without discarding a previously saved grant.
    pub async fn cancel() {
        cancel_pending();
    }

    /// Check for a session or a local grant without prompting to unlock the keyring.
    pub async fn signed_in() -> bool {
        current().is_some() || vault::present()
    }

    /// Forget the protected refresh token and all live tickets.
    pub async fn logout() -> Result<(), String> {
        Self::cancel().await;
        global::<Login>().set(None);
        vault::delete().await
    }

    /// Resolve Xbox titles in the library's selected locale.
    pub async fn localize(force: bool) -> Result<String, String> {
        let snapshot = library::snapshot();
        let lang = snapshot["lang"].as_str().unwrap_or("zh-CN").to_owned();
        localize::run(&lang, force).await
    }
}

async fn sync(session: Rc<Session>, can_renew: bool) -> Result<Value, String> {
    check_account(&library::snapshot(), &session.xuid)?;
    let generation = start_sync();

    let history = xbox::played(&session, "en-US").await;
    check_sync(generation, &session)?;
    let history = history?;
    let history = history.as_array().ok_or("sync.empty")?;

    let owned = xbox::owned(&session).await;
    check_sync(generation, &session)?;
    if can_renew && owned.as_ref().is_err_and(|e| e == "HTTP 401") {
        return Err("auth.expired".into());
    }
    let ids = history
        .iter()
        .filter(|game| game["type"].is_null() || game["type"] == "Game")
        .filter_map(|game| game["id"].as_str().map(str::to_owned))
        .collect();
    let minutes = xbox::playtime(&session, ids).await;
    check_sync(generation, &session)?;

    if can_renew && minutes.as_ref().is_err_and(|e| e == "HTTP 401") {
        return Err("auth.expired".into());
    }
    let snapshot = library::snapshot();
    check_account(&snapshot, &session.xuid)?;
    let account = json!({"xuid": session.xuid, "gamertag": session.gamertag});
    let (patch, summary) = combine(
        &snapshot,
        &account,
        history,
        owned,
        minutes.ok(),
        nsh_core::time::unix_ms() as i64,
    )?;
    localize::cancel();
    library::patch(patch)?;
    Ok(summary)
}

fn combine(
    snapshot: &Value,
    account: &Value,
    history: &[Value],
    owned: Result<Value, String>,
    minutes: Option<Value>,
    now: i64,
) -> Result<(Value, Value), String> {
    let previous = snapshot["games"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let purchases = owned.as_ref().ok().and_then(Value::as_array);
    let cached;
    let items = match purchases {
        Some(items) => items,
        None => {
            cached = previous
                .iter()
                .filter(|game| game["source"] == "xbox" && game["owned"] == true)
                .cloned()
                .collect();
            &cached
        }
    };
    let mut games = merge_library(items, history);
    if games.is_empty() {
        return Err("sync.empty".into());
    }
    let by_id: HashMap<_, _> = previous
        .iter()
        .filter_map(|game| Some((game["id"].as_str()?, game)))
        .collect();
    for game in &mut games {
        let old = by_id.get(game["id"].as_str().unwrap_or_default());
        let played = minutes
            .as_ref()
            .and_then(|map| map.get(game["titleId"].as_str()?));
        if let Some(value) = played.or_else(|| old?.get("minutes")) {
            game["minutes"] = value.clone();
        }
        if let Some(localized) = old
            .filter(|game_before| game_before["productId"] == game["productId"])
            .and_then(|game_before| game_before.get("localized"))
        {
            game["localized"] = localized.clone();
        }
    }

    let before_hidden = games.len();
    games.retain(|game| {
        !game["id"]
            .as_str()
            .and_then(|id| snapshot["hidden"].get(id))
            .is_some_and(crate::truthy)
    });
    let hidden = before_hidden - games.len();
    let owned_count = games.iter().filter(|game| game["owned"] == true).count();
    let played_count = games.len() - owned_count;
    let added = if previous.is_empty() {
        0
    } else {
        games
            .iter()
            .filter(|game| {
                game["id"]
                    .as_str()
                    .is_some_and(|id| !by_id.contains_key(id))
            })
            .count()
    };
    games.extend(
        previous
            .iter()
            .filter(|game| game["source"] == "manual")
            .cloned(),
    );

    let total = minutes
        .as_ref()
        .and_then(Value::as_object)
        .map(|map| map.values().filter_map(Value::as_f64).sum::<f64>());
    let mut sync = snapshot["sync"].as_object().cloned().unwrap_or_default();
    sync.insert("libAt".into(), json!(now));
    if let Some(total) = total {
        sync.insert("playAt".into(), json!(now));
        sync.insert("totalMinutes".into(), json!(total));
    }
    let patch = json!({"account": account, "games": games, "sync": sync});
    let summary = json!({
        "owned": owned_count,
        "played": played_count,
        "added": added,
        "hidden": hidden,
        "total": total,
        "purchases": purchases.is_some(),
        "purchaseError": owned.as_ref().err(),
    });
    Ok((patch, summary))
}

#[cfg(test)]
#[path = "../tests/unit/sync.rs"]
mod tests;
