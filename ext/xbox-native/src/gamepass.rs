use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
};

use futures_util::future::{AbortHandle, abortable, join};
use nsh_core::{prelude::*, time::unix_ms};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    database::Store,
    index::GameIndex,
    library, media,
    products::{self, PC, PassPlans, RETIRED, Schedule, ULTIMATE, valid_id},
};

const FEED: &str = "https://catalog.gamepass.com/sigls/v3?language=en-us&market=US";
const ARRIVALS: &str = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const CONSOLE_LEAVING: &str = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
const PC_LEAVING: &str = "cc7fc951-d00f-410e-9e02-5e4628e04163";
const ARRIVAL_KEY: &str = "gamepass.arrivals.US.en-US.v1";
const LEAVING_KEY: &str = "gamepass.leaving.US.en-US.v1";
pub(crate) const CACHE_KEYS: [&str; 2] = [ARRIVAL_KEY, LEAVING_KEY];
const DAY: i64 = 86_400_000;
const YEAR_2100: i64 = 4_102_444_800_000;

fn catalog_ids(bytes: &[u8], expected: &str) -> Option<Vec<String>> {
    let rows: Vec<Value> = serde_json::from_slice(bytes).ok()?;
    if rows.len() > 5000
        || !rows.first()?["siglId"]
            .as_str()?
            .eq_ignore_ascii_case(expected)
    {
        return None;
    }
    rows[1..]
        .iter()
        .map(|row| {
            let id = row["id"].as_str()?;
            valid_id(id).then(|| id.to_ascii_uppercase())
        })
        .collect()
}

pub(crate) async fn feed(id: &str, context: &str, subscription: &str) -> Option<Vec<String>> {
    let url =
        format!("{FEED}&id={id}&platformContext={context}&subscriptionContext={subscription}");
    let (status, bytes) = crate::http::limited(HttpRequest::get(url), 10, 1_000_000)
        .await
        .ok()?;
    if !(200..300).contains(&status) || status == 206 {
        return None;
    }
    catalog_ids(&bytes, id)
}

#[derive(Serialize, Deserialize)]
struct Platforms {
    console: Option<Vec<String>>,
    pc: Option<Vec<String>>,
}

impl Platforms {
    async fn load(console: &str, pc: &str) -> Result<Self, String> {
        let (console, pc) = join(
            feed(console, "ConsoleGen8%3BConsoleGen9", "cfq7ttc0khs0"),
            feed(pc, "pc", "cfq7ttc0kgq8"),
        )
        .await;
        if console.is_none() && pc.is_none() {
            return Err("Game Pass catalog unavailable".into());
        }
        Ok(Self { console, pc })
    }

    fn ids(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        self.console
            .iter()
            .chain(&self.pc)
            .flatten()
            .filter(|id| seen.insert(id.as_str()))
            .cloned()
            .collect()
    }

    fn partial(&self) -> bool {
        self.console.is_none() || self.pc.is_none()
    }
}

pub(crate) fn title(raw: &str) -> Option<&str> {
    let name = raw.trim();
    (!name.is_empty() && raw.encode_utf16().take(501).count() <= 500).then_some(name)
}

fn valid_strings(values: &[String]) -> bool {
    values.len() <= 10_000
        && values
            .iter()
            .all(|s| s.encode_utf16().take(501).count() <= 500)
}

fn cached_id(id: &str) -> bool {
    valid_id(id) && !id.bytes().any(|b| b.is_ascii_lowercase())
}

fn plausible(date: &i64) -> bool {
    (1..YEAR_2100).contains(date)
}

fn expiry(checked: i64, dates: impl Iterator<Item = i64>) -> i64 {
    dates
        .filter(|&date| date > checked)
        .fold(checked + 5 * DAY, i64::min)
}

#[derive(JsObject, Serialize, Deserialize, Debug, PartialEq)]
pub struct ArrivalEntry {
    platforms: Vec<String>,
    date: Option<i64>,
    plans: Vec<String>,
}

#[derive(JsObject, Serialize, Deserialize)]
pub struct Arrival {
    id: String,
    title: String,
    entries: Vec<ArrivalEntry>,
}

#[derive(JsObject, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArrivalCatalog {
    games: Vec<Arrival>,
    checked_at: i64,
    partial: bool,
    #[serde(skip)]
    expires_at: i64,
}

fn add_platform(entries: &mut Vec<ArrivalEntry>, names: &[&str], schedule: &[Schedule], now: i64) {
    let pc = names == ["PC"];
    let console = names
        .iter()
        .any(|name| matches!(*name, "Xbox One" | "Xbox Series X|S"));
    let mut relevant: Vec<_> = schedule
        .iter()
        .filter(|pass| (pass.id != PC || pc) && (pass.id != RETIRED || console))
        .collect();
    if !relevant.is_empty() {
        // A platform-specific PC date wins over the platform-unspecified Ultimate date.
        let explicit_pc = pc && relevant.iter().any(|pass| pass.id == PC);
        relevant.retain(|pass| {
            pass.exit.is_none_or(|date| date > now) && !(explicit_pc && pass.id == ULTIMATE)
        });
        if relevant.is_empty() {
            return;
        }
    }
    let mut dates: Vec<_> = relevant.iter().map(|pass| pass.entry).collect();
    if dates.is_empty() {
        dates.push(None);
    }
    dates.sort_unstable_by_key(|d| d.unwrap_or(i64::MAX));
    dates.dedup();
    let mut previous = None;
    for date in dates {
        let selected = products::minimum(pc, |id| {
            !names.is_empty()
                && relevant.iter().any(|pass| {
                    pass.id == id
                        && match date {
                            Some(at) => {
                                pass.entry.is_some_and(|d| d <= at)
                                    && pass.exit.is_none_or(|exit| exit > at)
                            }
                            None => pass.entry.is_none(),
                        }
                })
        });
        let changed = previous.replace(selected) != Some(selected);
        if date.is_some_and(|d| d <= now || !changed) {
            continue;
        }
        let plans = products::labels(selected);
        if let Some(existing) = entries
            .iter_mut()
            .find(|entry| entry.date == date && entry.plans == plans)
        {
            existing
                .platforms
                .extend(names.iter().map(|name| name.to_string()));
        } else {
            entries.push(ArrivalEntry {
                platforms: names.iter().map(|name| name.to_string()).collect(),
                date,
                plans,
            });
        }
    }
}

fn arrival_entries(item: &Value, now: i64) -> Vec<ArrivalEntry> {
    let mut console = Vec::new();
    let (mut pc, mut cloud) = (false, false);
    for name in item["availableOn"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        match name {
            "XboxOne" if !console.contains(&"Xbox One") => console.push("Xbox One"),
            "XboxSeriesX" if !console.contains(&"Xbox Series X|S") => {
                console.push("Xbox Series X|S")
            }
            "PC" => pc = true,
            "XCloud" => cloud = true,
            _ => {}
        }
    }
    let schedule: Vec<_> = products::schedules(item)
        .map(|mut p| {
            p.entry = p.entry.filter(plausible);
            p.exit = p.exit.filter(plausible);
            p
        })
        .collect();
    let mut entries = Vec::new();
    if !console.is_empty() || (!pc && !cloud) {
        add_platform(&mut entries, &console, &schedule, now);
    }
    if pc {
        add_platform(&mut entries, &["PC"], &schedule, now);
    }
    if cloud {
        add_platform(&mut entries, &["Xbox Cloud Gaming"], &schedule, now);
    }
    entries.sort_by_key(|entry| entry.date.unwrap_or(i64::MAX));
    entries
}

impl ArrivalCatalog {
    fn valid(&self) -> bool {
        !self.partial
            && self.games.len() <= 10_000
            && self.games.iter().all(|game| {
                cached_id(&game.id)
                    && title(&game.title).is_some()
                    && (1..=100).contains(&game.entries.len())
                    && game.entries.iter().all(|entry| {
                        valid_strings(&entry.platforms)
                            && valid_strings(&entry.plans)
                            && entry
                                .date
                                .is_none_or(|date| date > self.checked_at && plausible(&date))
                    })
            })
    }

    fn expiry(&self) -> i64 {
        expiry(
            self.checked_at,
            self.games
                .iter()
                .flat_map(|g| &g.entries)
                .filter_map(|entry| entry.date),
        )
    }

    fn batch(&mut self, ids: &[String], items: &[Value]) -> usize {
        let mut wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
        for item in items {
            let Some(id) = item["productId"].as_str().filter(|id| valid_id(id)) else {
                continue;
            };
            let Some(name) = item["title"].as_str().and_then(title) else {
                continue;
            };
            let id = id.to_ascii_uppercase();
            if !wanted.remove(id.as_str()) {
                continue;
            }
            let entries = arrival_entries(item, self.checked_at);
            if !entries.is_empty() {
                self.games.push(Arrival {
                    id,
                    title: name.into(),
                    entries,
                });
            }
        }
        self.partial |= !wanted.is_empty();
        ids.len() - wanted.len()
    }

    async fn load(
        checked_at: i64,
        collate: Callback<Vec<String>, Vec<u32>>,
    ) -> Result<Self, String> {
        let platforms = Platforms::load(ARRIVALS, ARRIVALS).await?;
        let ids = platforms.ids();
        let mut data = Self {
            checked_at,
            partial: platforms.partial(),
            games: Vec::new(),
            expires_at: 0,
        };
        let mut loaded = 0;
        for batch in ids.chunks(products::BATCH) {
            match products::load(batch).await {
                Ok(items) => loaded += data.batch(batch, &items),
                Err(_) => data.partial = true,
            }
        }
        if !ids.is_empty() && loaded == 0 {
            return Err("Game Pass products unavailable".into());
        }
        // Ask the runtime for locale collation once, and only when dates tie.
        let first = |game: &Arrival| game.entries[0].date.unwrap_or(i64::MAX);
        data.games.sort_by_key(first);
        if data
            .games
            .windows(2)
            .any(|pair| first(&pair[0]) == first(&pair[1]))
        {
            let titles = data.games.iter().map(|game| game.title.clone()).collect();
            let ranks = collate.call_async(titles).await?;
            if ranks.len() != data.games.len() {
                return Err("Invalid title order".into());
            }
            let by_id: HashMap<_, _> = data
                .games
                .iter()
                .map(|game| game.id.clone())
                .zip(ranks)
                .collect();
            for group in data.games.chunk_by_mut(|a, b| first(a) == first(b)) {
                group.sort_unstable_by_key(|game| by_id[&game.id]);
            }
        }
        data.expires_at = data.expiry();
        Ok(data)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeavingData {
    #[serde(flatten)]
    platforms: Platforms,
    titles: HashMap<String, String>,
    exit_dates: HashMap<String, i64>,
    plans: HashMap<String, PassPlans>,
    details_failed: bool,
    checked_at: i64,
}

#[derive(JsObject)]
pub struct Departure {
    id: String,
    title: String,
    console: bool,
    pc: bool,
    day: Option<i64>,
    plans: Option<PassPlans>,
}

#[derive(JsObject)]
pub struct LeavingCatalog {
    games: Vec<Departure>,
    partial: bool,
    checked_at: i64,
    expires_at: i64,
}

// Xbox's licence typically ends at 10:00 UTC the day after the announced date.
fn departure_day(exit: i64) -> i64 {
    (exit - 11 * 3_600_000).div_euclid(DAY) * DAY
}

fn earliest_exit(item: &Value) -> Option<i64> {
    item["passMetadataByPassProductId"]
        .as_object()?
        .values()
        .filter_map(|p| products::utc_date(&p["exitDateUTC"]))
        .filter(plausible)
        .min()
}

impl LeavingData {
    fn valid(&self) -> bool {
        !self.details_failed
            && !self.platforms.partial()
            && self
                .platforms
                .console
                .iter()
                .chain(&self.platforms.pc)
                .all(|ids| {
                    ids.len() <= 10_000
                        && ids.iter().all(|id| {
                            cached_id(id) && self.titles.get(id).is_some_and(|v| title(v).is_some())
                        })
                })
            && self
                .exit_dates
                .iter()
                .all(|(id, date)| cached_id(id) && plausible(date))
            && self.plans.iter().all(|(id, plans)| {
                cached_id(id) && valid_strings(&plans.console) && valid_strings(&plans.pc)
            })
    }

    async fn expiry(&self, deadlines: &Callback<Vec<i64>, Vec<i64>>) -> Result<i64, String> {
        let mut days: Vec<_> = self
            .exit_dates
            .values()
            .copied()
            .map(departure_day)
            .collect();
        days.sort_unstable();
        days.dedup();
        let local = if days.is_empty() {
            days
        } else {
            deadlines.call_async(days).await?
        };
        Ok(expiry(
            self.checked_at,
            self.exit_dates.values().copied().chain(local),
        ))
    }

    fn batch(&mut self, ids: &[String], items: &[Value], now: i64) {
        let wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
        for item in items {
            let Some(id) = item["productId"].as_str().filter(|id| valid_id(id)) else {
                continue;
            };
            let id = id.to_ascii_uppercase();
            if !wanted.contains(id.as_str()) {
                continue;
            }
            if let Some(name) = item["title"].as_str().and_then(title) {
                self.titles.insert(id.clone(), name.into());
            }
            if let Some(date) = earliest_exit(item) {
                self.exit_dates.insert(id.clone(), date);
            }
            self.plans.insert(id, products::current_plans(item, now));
        }
        self.details_failed |= ids.iter().any(|id| !self.titles.contains_key(id));
    }

    async fn load(checked_at: i64) -> Result<Self, String> {
        let platforms = Platforms::load(CONSOLE_LEAVING, PC_LEAVING).await?;
        let mut data = Self {
            platforms,
            checked_at,
            titles: HashMap::new(),
            plans: HashMap::new(),
            exit_dates: HashMap::new(),
            details_failed: false,
        };
        for batch in data.platforms.ids().chunks(products::BATCH) {
            match products::load(batch).await {
                Ok(items) => data.batch(batch, &items, unix_ms() as i64),
                Err(_) => data.details_failed = true,
            }
        }
        Ok(data)
    }

    fn view(mut self, expires_at: i64) -> LeavingCatalog {
        let partial = self.platforms.partial() || self.details_failed;
        let console: HashSet<_> = self.platforms.console.iter().flatten().collect();
        let pc: HashSet<_> = self.platforms.pc.iter().flatten().collect();
        let games = self
            .platforms
            .ids()
            .into_iter()
            .map(|id| Departure {
                console: console.contains(&id),
                pc: pc.contains(&id),
                day: self.exit_dates.get(&id).copied().map(departure_day),
                title: self.titles.remove(&id).unwrap_or_else(|| "-".into()),
                plans: self.plans.remove(&id),
                id,
            })
            .collect();
        LeavingCatalog {
            games,
            checked_at: self.checked_at,
            expires_at,
            partial,
        }
    }
}

#[derive(JsObject)]
pub struct LeavingMatch {
    game_id: Option<String>,
    base: bool,
    remaining: Option<f64>,
}

fn remaining(row: &Value) -> Option<f64> {
    if row["status"] == "finished" {
        return Some(0.0);
    }
    let minutes = row["minutes"].as_f64().filter(|&n| n >= 0.0)?;
    let main = row["main"].as_f64().filter(|&n| n > 0.0)?;
    Some((main - minutes / 60.0).max(0.0))
}

pub(crate) fn leaving_matches(index: &GameIndex, ids: Vec<String>) -> Vec<LeavingMatch> {
    if ids.is_empty() {
        return Vec::new();
    }
    let mut candidates: HashMap<_, _> = ids
        .iter()
        .map(|id| (id.as_str(), (None, None, false)))
        .collect();
    for (i, record) in index.records.iter().enumerate() {
        let g = &record.game;
        if let Some(id) = products::canonical_id(&g["productId"])
            && let Some((direct, _, _)) = candidates.get_mut(id.as_ref())
        {
            direct.get_or_insert(i);
        }
        if let Some([id]) = g["baseProductIds"].as_array().map(Vec::as_slice)
            && let Some(id) = products::canonical_id(id)
            && let Some((_, base, ambiguous)) = candidates.get_mut(id.as_ref())
        {
            *ambiguous |= base.replace(i).is_some();
        }
    }
    ids.iter()
        .map(|id| {
            let (direct, base, ambiguous) = candidates[id.as_str()];
            let row = direct
                .or(base.filter(|_| !ambiguous))
                .map(|i| index.rows[i].as_ref());
            LeavingMatch {
                game_id: row.and_then(|r| r["id"].as_str()).map(str::to_owned),
                base: direct.is_none() && row.is_some(),
                remaining: row.and_then(remaining),
            }
        })
        .collect()
}

#[derive(Default)]
struct Pending(RefCell<HashMap<u32, AbortHandle>>);

pub(crate) async fn cancellable<T>(
    token: u32,
    work: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let (task, handle) = abortable(work);
    let pending = global::<Pending>();
    pending.with(|p| p.0.borrow_mut().insert(token, handle));
    let result = task.await;
    pending.with(|p| p.0.borrow_mut().remove(&token));
    result.map_err(|_| "Catalog request cancelled".to_string())?
}

async fn remember(key: &'static str, generation: u64, raw: Option<String>) {
    if let Some(raw) = raw {
        let _write = library::lock().await;
        if media::generation() == generation
            && let Ok(store) = Store::current()
        {
            // Optional cache writes must not discard successful network results.
            let _ = store.write_catalog(key, raw, false).await;
        }
    }
}

/// Regional public Store offers and US Game Pass catalogs, independent of the signed-in account.
#[module]
pub struct Catalog;

#[module]
impl Catalog {
    /// Stop the catalog request with this caller-assigned token.
    pub async fn cancel(token: u32) {
        if let Some(handle) = global::<Pending>().with(|p| p.0.borrow_mut().remove(&token)) {
            handle.abort();
        }
    }

    /// Read live offers and subscription details for a Store product ID.
    pub async fn product(
        token: u32,
        id: String,
        market: String,
    ) -> Result<Option<products::StoreProduct>, String> {
        cancellable(token, products::product(id, &market)).await
    }

    /// Read the last complete arrivals catalog without a network request.
    pub async fn cached_arrivals() -> Option<ArrivalCatalog> {
        let generation = media::generation();
        let mut data = Store::current()
            .ok()?
            .catalog::<ArrivalCatalog>(ARRIVAL_KEY)
            .await?;
        if !(0..=unix_ms() as i64).contains(&data.checked_at)
            || !data.valid()
            || media::generation() != generation
        {
            return None;
        }
        data.expires_at = data.expiry();
        Some(data)
    }

    /// Read the last complete departures catalog without a network request.
    pub async fn cached_leaving(
        #[args(days)] deadlines: Callback<Vec<i64>, Vec<i64>>,
    ) -> Result<Option<LeavingCatalog>, String> {
        let generation = media::generation();
        let Ok(store) = Store::current() else {
            return Ok(None);
        };
        let Some(data) = store.catalog::<LeavingData>(LEAVING_KEY).await else {
            return Ok(None);
        };
        if !(0..=unix_ms() as i64).contains(&data.checked_at) || !data.valid() {
            return Ok(None);
        }
        let expires_at = data.expiry(&deadlines).await?;
        Ok((media::generation() == generation).then(|| data.view(expires_at)))
    }

    /// Upcoming games, with title ties ordered by the caller's locale.
    pub async fn arrivals(
        token: u32,
        force: bool,
        #[args(titles)] collate: Callback<Vec<String>, Vec<u32>>,
    ) -> Result<ArrivalCatalog, String> {
        let generation = media::generation();
        let (data, raw) = cancellable(token, async {
            if !force
                && let Ok(store) = Store::current()
                && let Some(mut data) = store.catalog::<ArrivalCatalog>(ARRIVAL_KEY).await
                && (0..=unix_ms() as i64).contains(&data.checked_at)
                && data.valid()
            {
                data.expires_at = data.expiry();
                if data.expires_at > unix_ms() as i64 && media::generation() == generation {
                    return Ok((data, None));
                }
            }
            let data = ArrivalCatalog::load(unix_ms() as i64, collate).await?;
            let raw = if data.valid() {
                serde_json::to_string(&data).ok()
            } else {
                None
            };
            Ok((data, raw))
        })
        .await?;
        remember(ARRIVAL_KEY, generation, raw).await;
        Ok(data)
    }

    /// Departures with cache deadlines based on the caller's local calendar.
    pub async fn leaving(
        token: u32,
        force: bool,
        #[args(days)] deadlines: Callback<Vec<i64>, Vec<i64>>,
    ) -> Result<LeavingCatalog, String> {
        let generation = media::generation();
        let (data, raw) = cancellable(token, async {
            if !force
                && let Ok(store) = Store::current()
                && let Some(data) = store.catalog::<LeavingData>(LEAVING_KEY).await
                && (0..=unix_ms() as i64).contains(&data.checked_at)
                && data.valid()
            {
                let expires_at = data.expiry(&deadlines).await?;
                if expires_at > unix_ms() as i64 && media::generation() == generation {
                    return Ok((data.view(expires_at), None));
                }
            }
            let data = LeavingData::load(unix_ms() as i64).await?;
            let expires_at = data.expiry(&deadlines).await?;
            let raw = if data.valid() {
                serde_json::to_string(&data).ok()
            } else {
                None
            };
            Ok((data.view(expires_at), raw))
        })
        .await?;
        remember(LEAVING_KEY, generation, raw).await;
        Ok(data)
    }
}

#[cfg(test)]
#[path = "../tests/unit/gamepass.rs"]
mod tests;
