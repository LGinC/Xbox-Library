use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicU32, Ordering},
};

use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::{
    auth::text,
    backcompat, history, http, library, localize, media, merge, products,
    sync::{self, AbortSignal, SyncProgress, report},
    urls::{ACHIEVEMENTS, PLAY, PLAY_REFERER, TITLEHUB},
};

const INCOMPLETE: &str = "sync.incomplete";
const BATCH: usize = 50;

struct Pending {
    key: u32,
    account: String,
    revision: u32,
    changes: Vec<(Option<usize>, Value)>,
}

pub(crate) fn clear() {
    global::<Option<Pending>>().set(None);
}

fn active(xuid: &str) -> Result<(), String> {
    if library::read(|i| i.meta["account"]["xuid"] == xuid && i.meta["settings"]["online"] != false)
        != Some(true)
    {
        return Err("auth.cancelled".into());
    }
    Ok(())
}

struct Audit<'a> {
    xuid: &'a str,
    ticket: &'a str,
    locale: &'a str,
    signal: &'a AbortSignal,
    progress: &'a Callback<SyncProgress>,
}

impl Audit<'_> {
    fn check(&self) -> Result<(), String> {
        if self.signal.is_aborted() {
            return Err("auth.cancelled".into());
        }
        active(self.xuid)
    }

    async fn request(&self, request: HttpRequest) -> Result<Value, String> {
        self.check()?;
        let (status, bytes) = http::limited(request, 15, 4 * 1024 * 1024)
            .await
            .map_err(|_| "auth.offline")?;
        self.check()?;
        if status != 200 {
            return Err(format!("HTTP {status}"));
        }
        let data: Value = serde_json::from_slice(&bytes).map_err(|_| INCOMPLETE)?;
        if !data["xuid"].is_null() && history::title_id(&data["xuid"]).as_deref() != Some(self.xuid)
        {
            return Err(INCOMPLETE.into());
        }
        Ok(data)
    }

    async fn history(&self) -> Result<Vec<Value>, String> {
        let base = format!(
            "{ACHIEVEMENTS}/users/xuid({})/history/titles?maxItems=200",
            self.xuid
        );
        let mut url = base.clone();
        let mut tokens = HashSet::new();
        let mut seen = HashSet::new();
        let mut total = 0;
        let mut history = Vec::new();
        loop {
            report(self.progress, "history", tokens.len() + 1, 0);
            let page = self
                .request(backcompat::live_request(url, self.ticket, self.locale))
                .await?;
            let titles = page["titles"].as_array().ok_or(INCOMPLETE)?;
            total += titles.len();
            if total > 10_000 {
                return Err(INCOMPLETE.into());
            }
            for title in titles {
                let id = title_id(title).ok_or(INCOMPLETE)?;
                if seen.insert(id.clone()) {
                    history.push(json!({
                        "titleId":id, "currentAchievements":count(&title["earnedAchievements"]),
                        "currentGamerscore":count(&title["currentGamerscore"]),
                        "totalGamerscore":count(&title["maxGamerscore"]),
                    }));
                }
            }
            let Some(next) = backcompat::next_page(&page, &mut tokens, titles.len(), total)? else {
                return Ok(history);
            };
            if next.len() > 2048 {
                return Err(INCOMPLETE.into());
            }
            url = format!("{base}&continuationToken={}", http::encode(&next));
        }
    }

    async fn batch(&self, path: &str, ids: &[&str]) -> Result<HashMap<String, Value>, String> {
        let body = json!({"titleIds":ids,"pfns":null});
        let request = HttpRequest::post(format!("{TITLEHUB}{path}"), body.to_string().into_bytes())
            .header("Origin", PLAY)
            .header("Referer", PLAY_REFERER)
            .header("Authorization", self.ticket)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header("Accept-Language", self.locale)
            .header("x-xbl-contract-version", "2");
        let mut response = self.request(request).await?;
        let mut cards = HashMap::new();
        for card in response["titles"].as_array_mut().ok_or(INCOMPLETE)? {
            let id = title_id(card).ok_or(INCOMPLETE)?;
            if !ids.contains(&id.as_str()) || cards.insert(id, card.take()).is_some() {
                return Err(INCOMPLETE.into());
            }
        }
        Ok(cards)
    }

    async fn run(&self) -> Result<HistoryCheck, String> {
        let mut history = self.history().await?;
        let checked = history.len();
        library::read(|index| {
            let targets = targets(index.records.iter().map(|r| &r.game), &index.rest["hidden"]);
            history.retain(|entry| {
                let key = format!("t:{}", entry["titleId"].as_str().unwrap());
                match targets.get(&key) {
                    None => true,
                    Some(None) => false,
                    Some(Some(i)) => {
                        let game = &index.records[*i].game;
                        !game["ach"]["total"].is_number()
                            || !game["minutes"].is_number()
                            || text(&game["productId"]).is_none()
                            || text(&game["img"]).is_none()
                            || count(&game["ach"]["cur"]) < count(&entry["currentAchievements"])
                            || count(&game["ach"]["gs"]) < count(&entry["currentGamerscore"])
                    }
                }
            });
        })
        .ok_or("storage.failed")?;
        let path = format!(
            "/users/xuid({})/titles/batch/decoration/GamePass,Achievement,Stats",
            self.xuid
        );
        let mut verified = Vec::new();
        let mut unresolved = 0;
        if !history.is_empty() {
            report(self.progress, "verify", 0, history.len());
        }
        for (page, chunk) in history.chunks(BATCH).enumerate() {
            let ids: Vec<_> = chunk
                .iter()
                .map(|t| t["titleId"].as_str().unwrap())
                .collect();
            let mut cards = self.batch(&path, &ids).await?;
            let missing: Vec<_> = ids
                .iter()
                .copied()
                .filter(|id| {
                    cards.get(*id).is_none_or(|card| {
                        card["type"].is_null()
                            || (card["type"] == "Game"
                                && (text(&card["name"]).is_none()
                                    || product(card).is_none()
                                    || text(&card["displayImage"]).is_none()))
                    })
                })
                .collect();
            let mut details = if missing.is_empty() {
                HashMap::new()
            } else {
                self.batch("/titles/batch/decoration/detail", &missing)
                    .await?
            };
            for (id, entry) in ids.into_iter().zip(chunk) {
                let card = cards.remove(id).unwrap_or_default();
                let detail = details.remove(id).unwrap_or_default();
                if [&card, &detail]
                    .iter()
                    .any(|v| text(&v["type"]).is_some_and(|kind| kind != "Game"))
                {
                    continue;
                }
                if let Some(game) = verified_game(entry, card, &detail) {
                    verified.push(game);
                } else {
                    unresolved += 1;
                }
            }
            report(
                self.progress,
                "verify",
                page * BATCH + chunk.len(),
                history.len(),
            );
        }
        self.check()?;
        let (revision, changes, games) = library::read(|index| {
            let targets = targets(index.records.iter().map(|r| &r.game), &index.rest["hidden"]);
            let changes = plan(&targets, verified, |i| &index.records[i].game);
            let games = changes
                .iter()
                .map(|(target, game)| {
                    let id = target.map_or(&game["id"], |i| &index.records[i].game["id"]);
                    json!({"id":id,"added":target.is_none(),"name":game["name"],
                    "devices":game["devices"],"productId":game["productId"],
                    "minutes":game["minutes"],"gamePass":game["gamePass"],"ach":game["ach"]})
                })
                .collect();
            (index.library_revision, changes, games)
        })
        .ok_or("storage.failed")?;
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let key = NEXT.fetch_add(1, Ordering::Relaxed);
        global::<Option<Pending>>().set((!changes.is_empty()).then(|| Pending {
            key,
            account: self.xuid.to_owned(),
            revision,
            changes,
        }));
        Ok(HistoryCheck {
            key,
            checked,
            unresolved,
            games,
        })
    }
}

fn title_id(title: &Value) -> Option<String> {
    history::title_id(&title["titleId"]).filter(|id| id.parse::<u32>().is_ok())
}

fn count(value: &Value) -> u32 {
    value
        .as_u64()
        .and_then(|n| n.try_into().ok())
        .or_else(|| value.as_str()?.parse().ok())
        .unwrap_or_default()
}

fn product(card: &Value) -> Option<&str> {
    std::iter::once(&card["productId"])
        .chain(card["productIds"].as_array().into_iter().flatten())
        .chain(
            card["detail"]["availabilities"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| &v["ProductId"]),
        )
        .filter_map(Value::as_str)
        .find(|id| products::valid_id(id))
}

fn minutes(stats: &Value) -> Option<f64> {
    let value = stats
        .get("minutesPlayed")
        .or_else(|| stats.get("MinutesPlayed"))
        .or_else(|| {
            stats
                .as_array()?
                .iter()
                .find(|s| s["name"] == "MinutesPlayed")?
                .get("value")
        })?;
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| n.is_finite() && *n > 0.0)
}

fn verified_game(entry: &Value, mut card: Value, detail: &Value) -> Option<Value> {
    let id = entry["titleId"].as_str()?;
    for field in ["type", "name", "devices", "displayImage"] {
        if card[field].is_null() || card[field] == "" {
            card[field] = detail[field].clone();
        }
    }
    if card["type"] != "Game" || text(&card["name"])?.len() > 1024 {
        return None;
    }
    card["titleId"] = json!(id);
    let ach = &mut card["achievement"];
    if !ach.is_null() && !ach.is_object() {
        return None;
    }
    for key in [
        "currentAchievements",
        "currentGamerscore",
        "totalGamerscore",
    ] {
        ach[key] = json!(count(&ach[key]).max(count(&entry[key])));
    }
    let mut game = history::game(&card)?;
    game.as_object_mut()?.remove("products");
    game["id"] = json!(format!("t:{id}"));
    game["owned"] = json!(false);
    game["source"] = json!("xbox");
    game["historyAudit"] = json!(true);
    game["productId"] = json!(
        product(&card)
            .or_else(|| product(detail))
            .map(str::to_ascii_uppercase)
    );
    game["img"] = json!(
        text(&card["displayImage"])
            .filter(|url| url.len() <= 4096)
            .and_then(media::image_url)
    );
    let devices = game["devices"].as_array_mut()?;
    devices.retain(|v| text(v).is_some_and(|name| name.len() <= 64));
    devices.truncate(16);
    game["minutes"] = json!(minutes(&card["stats"]));
    if !card["gamePass"]["isGamePass"].is_boolean() {
        game["gamePass"] = Value::Null;
    }
    Some(game)
}

// Never infer ownership or identity from a matching name. Hidden keys also survive a sync gap.
type Targets = HashMap<String, Option<usize>>;

fn targets<'a>(games: impl Iterator<Item = &'a Value>, hidden: &Value) -> Targets {
    let mut targets = Targets::new();
    let mut add = |game: &Value, index: Option<usize>| {
        let index = index.filter(|_| game["source"] == "xbox");
        let mut mark = |id: String| {
            targets
                .entry(id)
                .and_modify(|old| {
                    if *old != index {
                        *old = None
                    }
                })
                .or_insert(index);
        };
        if let Some(id) = text(&game["id"]) {
            mark(id.to_owned());
        }
        if let Some(title) = title_id(game) {
            mark(format!("t:{title}"));
        }
        if let Some(id) = text(&game["productId"]) {
            mark(format!("p:{id}"));
        }
        // A multi-game bundle is not a safe destination for one game's progress.
        if let Some([base]) = game["baseProductIds"].as_array().map(Vec::as_slice)
            && let Some(id) = text(base)
        {
            mark(format!("p:{id}"));
        }
    };
    for (i, game) in games.enumerate() {
        add(game, Some(i));
    }
    if let Some(hidden) = hidden.as_object() {
        for entry in hidden.values() {
            add(&entry["game"], None);
        }
        for id in hidden.keys() {
            targets.insert(id.clone(), None);
        }
    }
    targets
}

fn supplement(game: &mut Value, evidence: &Value, live: bool) {
    for field in [
        "titleId",
        "img",
        "productId",
        "devices",
        "minutes",
        "lastPlayed",
        "progress",
        "gamePass",
        "ach",
        "played",
    ] {
        let missing = game[field].is_null() || game[field].as_array().is_some_and(Vec::is_empty);
        if !evidence[field].is_null()
            && (missing || (live && matches!(field, "gamePass" | "played")))
        {
            game[field] = evidence[field].clone();
        }
    }
    if !live || !game["ach"].is_object() {
        return;
    }
    let ach = &mut game["ach"];
    let fresh = &evidence["ach"];
    for field in ["cur", "gs", "gsTotal"] {
        if count(&fresh[field]) > count(&ach[field]) {
            ach[field] = fresh[field].clone();
        }
    }
    if count(&fresh["total"]) >= count(&ach["cur"]) && count(&fresh["total"]) > 0 {
        ach["total"] = fresh["total"].clone();
    } else if count(&ach["total"]) < count(&ach["cur"]) {
        ach["total"] = Value::Null;
    }
    if count(&fresh["cur"]) == count(&ach["cur"]) && evidence["progress"].is_number() {
        game["progress"] = evidence["progress"].clone();
    }
}

fn plan<'a>(
    targets: &Targets,
    games: Vec<Value>,
    current: impl Fn(usize) -> &'a Value,
) -> Vec<(Option<usize>, Value)> {
    let mut changes = Vec::new();
    let mut used = HashSet::new();
    for game in games {
        let product = text(&game["productId"]).map(|id| format!("p:{id}"));
        let matched = targets
            .get(game["id"].as_str().unwrap())
            .or_else(|| product.as_ref().and_then(|id| targets.get(id)));
        match matched {
            Some(None) => continue,
            Some(Some(i)) => {
                let old = current(*i);
                if !old["titleId"].is_null() && old["titleId"] != game["titleId"]
                    || !used.insert(*i)
                {
                    continue;
                }
                let mut next = old.clone();
                supplement(&mut next, &game, true);
                if next != *old {
                    changes.push((Some(*i), game));
                }
            }
            None => changes.push((None, game)),
        }
    }
    changes
}

// Keep verified play history across a normal inventory refresh. Never carry a licence forward.
pub(crate) fn retain(snapshot: &Value, games: &mut Vec<Value>) {
    let mut audited = merge::library_games(snapshot)
        .filter(|g| g["historyAudit"] == true && g["source"] == "xbox")
        .peekable();
    if audited.peek().is_none() {
        return;
    }
    let targets = targets(games.iter(), &Value::Null);
    let mut seen = HashSet::new();
    for old in audited {
        let Some(title) = title_id(old) else { continue };
        if !seen.insert(title.clone()) {
            continue;
        }
        let id = format!("t:{title}");
        let target = targets
            .get(&id)
            .or_else(|| targets.get(&format!("p:{}", text(&old["productId"])?)));
        match target {
            Some(Some(i)) if games[*i]["titleId"].is_null() || games[*i]["titleId"] == title => {
                supplement(&mut games[*i], old, false);
                games[*i]["historyAudit"] = json!(true);
            }
            None => {
                // A hidden edition without its own history key must not reappear as a new game.
                if old["id"] != id
                    && text(&old["id"]).is_some_and(|k| snapshot["hidden"].get(k).is_some())
                {
                    continue;
                }
                let mut game = json!({"id":id,"titleId":title,"name":old["name"],"type":"Game",
                    "source":"xbox","historyAudit":true,"owned":false});
                supplement(&mut game, old, false);
                games.push(game);
            }
            _ => {}
        }
    }
}

#[derive(JsObject)]
pub struct HistoryCheck {
    key: u32,
    checked: usize,
    unresolved: usize,
    games: Vec<Value>,
}

/// Review achievement history without changing the library until explicitly saved.
#[module]
pub struct Enrich;

#[module]
impl Enrich {
    /// Check missing or incomplete games against the current player's TitleHub data.
    pub async fn scan(
        lang: String,
        signal: AbortSignal,
        progress: Callback<SyncProgress>,
    ) -> Result<HistoryCheck, String> {
        let locale = localize::region(&lang)?;
        let account = library::read(|i| text(&i.meta["account"]["xuid"]).map(str::to_owned))
            .flatten()
            .filter(|id| id.parse::<u64>().is_ok_and(|n| n > 0))
            .ok_or("auth.expired")?;
        active(&account)?;
        sync::with_live_ticket(async |xuid, ticket| {
            if xuid != account {
                return Err("account.mismatch".into());
            }
            Audit {
                xuid,
                ticket,
                locale,
                signal: &signal,
                progress: &progress,
            }
            .run()
            .await
        })
        .await
    }

    /// Apply the preview only to the account and library revision that produced it.
    pub async fn save(key: u32) -> Result<(), String> {
        let write = library::lock().await;
        let snapshot = library::snapshot();
        let revision = library::read(|i| i.library_revision).ok_or("storage.failed")?;
        let next = global::<Option<Pending>>()
            .with(|audit| {
                let pending = audit.as_ref().filter(|p| {
                    p.key == key
                        && p.revision == revision
                        && snapshot["account"]["xuid"] == p.account
                        && snapshot["settings"]["online"] != false
                })?;
                let mut next = snapshot.clone();
                let games = next["games"].as_array_mut()?;
                for (target, evidence) in &pending.changes {
                    if let Some(i) = target {
                        supplement(&mut games[*i], evidence, true);
                        games[*i]["historyAudit"] = json!(true);
                    } else {
                        games.push(evidence.clone());
                    }
                }
                Some(next)
            })
            .ok_or(INCOMPLETE)?;
        library::commit(write, snapshot, next).await?;
        Self::discard(key).await;
        Ok(())
    }

    /// Release a preview on the engine thread, including during component teardown.
    pub async fn discard(key: u32) {
        if global::<Option<Pending>>().with(|audit| audit.as_ref().is_some_and(|p| p.key == key)) {
            clear();
        }
    }
}

#[cfg(test)]
#[path = "../tests/unit/enrich.rs"]
mod tests;
