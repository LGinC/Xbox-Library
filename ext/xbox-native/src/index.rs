use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};

use crate::database::Patch;
use nsh_core::prelude::*;
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::{
    awards, browse,
    matching::{clean_title, normalize},
    profile, summary, trends, truthy,
};

pub(crate) fn timestamp(value: &Value) -> Option<i64> {
    if let Some(ms) = value.as_i64() {
        return Some(ms);
    }
    let date = value.as_str()?;
    let midnight;
    let full = if date.len() == 10 {
        midnight = format!("{date}T00:00:00Z");
        &midnight
    } else {
        date
    };
    OffsetDateTime::parse(full, &Rfc3339)
        .ok()
        .map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
}

fn above(value: f64, minimum: &Value, scale: f64) -> bool {
    let threshold = minimum
        .as_f64()
        .or_else(|| minimum.as_str()?.parse().ok())
        .unwrap_or_default();
    if threshold > 0.0 {
        value >= threshold * scale
    } else {
        value > 0.0
    }
}

fn completed(game: &Value, total: Option<u64>) -> bool {
    let ach = &game["ach"];
    let earned = ach["cur"].as_u64().unwrap_or_default();
    if let Some(total) = total.filter(|&n| n > 0) {
        return earned == total;
    }
    game["progress"].as_f64() == Some(100.0)
        && (ach.is_null()
            || (earned > 0
                && ach["gsTotal"]
                    .as_u64()
                    .is_some_and(|n| n > 0 && Some(n) == ach["gs"].as_u64())))
}

fn row(g: &Value, settings: &Value, fields: &Value) -> Value {
    let id = g["id"].as_str().unwrap_or_default();
    let mark = &fields["marks"];
    let mc = &fields["mc"];
    let h = &fields["hltb"];
    let mc = if mc["status"] == "ok" {
        mc
    } else {
        &Value::Null
    };
    let h = if h["status"] == "ok" { h } else { &Value::Null };
    let minutes = g["minutes"].as_f64().unwrap_or_default();
    // Xbox can round the percentage to 100 before the last unlock, or omit it entirely.
    let progress = match (g["ach"]["cur"].as_u64(), g["ach"]["total"].as_u64()) {
        (Some(cur), Some(total)) if total > 0 && cur <= total => {
            Some(100.0 * cur as f64 / total as f64)
        }
        _ => g["progress"].as_f64().filter(|p| (0.0..=100.0).contains(p)),
    };
    let pct = progress.unwrap_or_default();
    let touched = truthy(&g["played"]) || truthy(&g["lastPlayed"]) || minutes > 0.0 || pct > 0.0;
    let auto = if settings["rule"] == false {
        touched
    } else {
        above(minutes, &settings["minHours"], 60.0) || above(pct, &settings["minPct"], 1.0)
    };
    let played = crate::model::valid_status(&mark["status"])
        || truthy(&mark["played"])
        || (!truthy(&mark["unplayed"]) && auto);
    let year = crate::ratings::year_of(&[&mc["year"], &h["year"], &g["releaseDate"]]);
    let genres = mc["genres"]
        .as_array()
        .filter(|genres| !genres.is_empty())
        .or_else(|| g["genres"].as_array());
    let plus = ["plus", "main", "full"]
        .iter()
        .find_map(|key| h[*key].as_f64());
    let legacy = g["devices"].as_array().is_some_and(|devices| {
        devices
            .iter()
            .any(|d| d == "Xbox" || d == "Xbox360" || d == "XboxOriginal")
    });
    // shortcut: title matches allow ports and same-name reboots, refine when platform release data is available.
    let same_title = mc["title"].as_str().is_some_and(|title| {
        let title = normalize(&clean_title(title));
        !title.is_empty()
            && title == normalize(&clean_title(g["name"].as_str().unwrap_or_default()))
    });
    let suspicious = !truthy(&mc["manual"])
        && mc["year"].as_i64().is_some_and(|year| year < 2005)
        && !legacy
        && !same_title
        && g["owned"] != false;
    let translations = g["localized"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(|item| item["name"].as_str());
    let search = [g["name"].as_str(), mc["title"].as_str()]
        .into_iter()
        .flatten()
        .chain(translations)
        .map(normalize)
        .collect::<Vec<_>>()
        .join("\n");
    let last = timestamp(&g["lastPlayed"]);
    let mut languages = BTreeSet::new();
    for tag in g["supportedLanguages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Some((name, script)) = crate::xbox::locale_parts(&tag.trim().replace('_', "-"))
            && !matches!(name.as_str(), "und" | "neutral")
        {
            languages.insert(if name == "zh" { script } else { name });
        }
    }
    let scores = [&fields["mc"]["status"], &fields["hltb"]["status"]];
    json!({
        "id":id,"name":g["name"],"search":search,"type":g["type"],"devices":g["devices"],
        "gamePass":g["gamePass"],"owned":g["owned"],"played":played,"touched":touched,
        "later":mark["later"],"marked":mark["played"],"rating":mark["rating"],
        "status":mark["status"], "tags":mark["tags"],"languages":languages,
        "unmatched":scores.iter().any(|s| *s=="notfound"),"error":scores.iter().any(|s| *s=="error"),
        "genres":genres,"user":mc["user"],"meta":mc["meta"],"votes":mc["userCount"],
        "year":year,"sus":suspicious,"plus":plus,"main":h["main"],"full":h["full"].as_f64().or(plus),
        "minutes":g["minutes"],"hrs":minutes/60.0,"hasMin":minutes>0.0,"prog":progress,
        "ach":g["ach"], "completed":completed(g, g["ach"]["total"].as_u64()),
        "acq":timestamp(&g["acquired"]),"last":last.or_else(||mark["played"].as_i64()),
    })
}

const FIELDS: [&str; 5] = ["marks", "mc", "hltb", "overrides", "stamps"];

fn rules_changed(before: &Value, after: &Value) -> bool {
    ["rule", "minHours", "minPct"]
        .iter()
        .any(|&key| before["settings"][key] != after["settings"][key])
}

fn order_changed(before: &Value, after: &Value) -> bool {
    ["sort", "libraryView", "filters"]
        .iter()
        .any(|&key| before[key] != after[key])
}

fn revision() -> u32 {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone)]
pub(crate) struct Record {
    pub game: Value,
    pub fields: Value,
    revision: u32,
}

fn genres(row: &Value) -> impl Iterator<Item = &str> {
    row["genres"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

#[derive(Clone, Copy, Default, serde::Serialize, JsObject)]
pub struct GameTotals {
    played: i32,
    later: i32,
    minutes: f64,
    scores: i32,
    lengths: i32,
    missing: i32,
}

impl GameTotals {
    fn count(&mut self, row: &Value, fields: &Value, sign: i32) {
        self.played += sign * i32::from(row["played"] == true);
        self.later += sign * i32::from(truthy(&row["later"]));
        self.minutes += f64::from(sign) * row["minutes"].as_f64().unwrap_or_default();
        self.scores += sign * i32::from(!fields["mc"]["user"].is_null());
        self.lengths += sign * i32::from(fields["hltb"]["status"] == "ok");
        self.missing += sign * i32::from(fields["mc"]["status"] == "notfound");
    }
}

#[derive(JsObject)]
pub struct OrderedGames {
    positions: Option<Vec<u32>>,
    totals: GameTotals,
}

#[derive(Clone)]
struct Listing {
    query: String,
    locale: String,
    revision: u32,
    positions: Arc<Vec<u32>>,
}

/// A read-only revision of the library, including its precomputed search keys.
#[class(interface)]
#[derive(Clone)]
pub struct GameIndex {
    pub(crate) meta: Arc<Value>,
    pub(crate) wishlist: Arc<Value>,
    wish_revision: u32,
    wish_lists_revision: u32,
    settings_revision: u32,
    // Keep receipts and inactive libraries independently shareable across snapshots.
    pub(crate) orders: Arc<Vec<Arc<Value>>>,
    pub(crate) order_search: Option<Arc<crate::orders::Search>>,
    pub(crate) product_lines: Arc<OnceLock<crate::orders::ProductLines>>,
    profiles: Arc<BTreeMap<String, Arc<Value>>>,
    pub(crate) rest: Arc<Value>,
    pub(crate) records: Arc<Vec<Arc<Record>>>,
    positions: Arc<HashMap<String, usize>>,
    pub(crate) rows: Arc<Vec<Arc<Value>>>,
    totals: GameTotals,
    genres: Arc<BTreeMap<String, usize>>,
    revision: u32,
    pub(crate) library_revision: u32,
    pub(crate) orders_revision: u32,
    base: u32,
    parent: u32,
    changed: Arc<[usize]>,
    listing: Option<Listing>,
    seen: Arc<std::collections::HashSet<u32>>,
}

impl GameIndex {
    pub(crate) fn build(data: Value) -> Self {
        Self::reconcile(data, None)
    }

    // Ownership sync and hide/unhide can move games to different list positions.
    pub(crate) fn reconcile(mut data: Value, previous: Option<&Self>) -> Self {
        let revision = revision();
        let raw = data.as_object_mut().unwrap();
        let wishlist = raw.remove("wishlist").unwrap_or_else(|| json!({}));
        let orders = match raw.remove("orders") {
            Some(Value::Array(orders)) => orders,
            _ => Vec::new(),
        };
        let profiles = match raw.remove("_profiles") {
            Some(Value::Object(profiles)) => profiles
                .into_iter()
                .map(|(id, data)| (id, Arc::new(data)))
                .collect(),
            _ => BTreeMap::new(),
        };
        // A library edit must not invalidate an in-flight price check for the same list.
        let (wish_revision, wishlist) = match previous {
            Some(old)
                if old.meta["account"]["xuid"] == data["account"]["xuid"]
                    && *old.wishlist == wishlist =>
            {
                (old.wish_revision, old.wishlist.clone())
            }
            _ => (revision, Arc::new(wishlist)),
        };
        let wish_lists_revision = previous
            .filter(|old| old.meta["wishLists"] == data["wishLists"])
            .map_or(revision, |old| old.wish_lists_revision);
        let settings_revision = previous
            .filter(|old| old.meta["settings"] == data["settings"])
            .map_or(revision, |old| old.settings_revision);
        let (orders_revision, orders) = match previous {
            Some(old)
                if old.meta["account"]["xuid"] == data["account"]["xuid"]
                    && old.orders.iter().map(Arc::as_ref).eq(&orders) =>
            {
                (old.orders_revision, old.orders.clone())
            }
            _ => (
                revision,
                Arc::new(orders.into_iter().map(Arc::new).collect()),
            ),
        };
        let same_orders = previous.filter(|old| old.orders_revision == orders_revision);
        let mut totals = GameTotals::default();
        let mut rest = json!({});
        for key in FIELDS.into_iter().chain(["extras", "hidden", "activity"]) {
            rest[key] = data
                .as_object_mut()
                .unwrap()
                .remove(key)
                .unwrap_or_default();
        }
        let mut positions = HashMap::new();
        let mut records = Vec::new();
        let mut rows = Vec::new();
        let mut counts = BTreeMap::new();
        let mut changed = Vec::new();
        let previous = previous.filter(|old| !rules_changed(&old.meta, &data));
        let games = data.as_object_mut().unwrap().remove("games");
        if let Some(Value::Array(games)) = games {
            for game in games {
                let id = game["id"].as_str().unwrap_or_default();
                positions.insert(id.to_owned(), records.len());
                let mut fields = json!({});
                for key in FIELDS {
                    if let Some(value) = rest[key].as_object_mut().and_then(|map| map.remove(id)) {
                        fields[key] = value;
                    }
                }
                if let Some(old) = previous
                    && let Some((i, record)) = old.get(id)
                    && record.game == game
                    && record.fields == fields
                {
                    rows.push(old.rows[i].clone());
                    records.push(old.records[i].clone());
                } else {
                    if previous.is_some() {
                        changed.push(records.len());
                    }
                    rows.push(Arc::new(row(&game, &data["settings"], &fields)));
                    records.push(Arc::new(Record {
                        game,
                        fields,
                        revision,
                    }));
                }
                totals.count(rows.last().unwrap(), &records.last().unwrap().fields, 1);
                for name in genres(rows.last().unwrap()) {
                    *counts.entry(name.to_owned()).or_default() += 1;
                }
            }
        }
        let same_order = previous.filter(|old| {
            old.records.len() == records.len()
                && *old.positions == positions
                && old.rest["extras"] == rest["extras"]
                && old.meta["lang"] == data["lang"]
                && old.meta["account"]["xuid"] == data["account"]["xuid"]
        });
        let seen = previous
            .into_iter()
            .flat_map(|old| {
                old.seen.iter().filter_map(|&i| {
                    let id = old.rows[i as usize]["id"].as_str()?;
                    positions.get(id).map(|&position| position as u32)
                })
            })
            .collect();
        Self {
            library_revision: revision,
            wishlist,
            wish_revision,
            wish_lists_revision,
            settings_revision,
            orders_revision,
            orders,
            order_search: same_orders.and_then(|old| old.order_search.clone()),
            product_lines: same_orders
                .map(|old| old.product_lines.clone())
                .unwrap_or_default(),
            totals,
            profiles: Arc::new(profiles),
            base: same_order.map_or(revision, |old| old.base),
            parent: same_order.map_or(0, |old| old.revision),
            listing: same_order
                .filter(|old| !order_changed(&old.meta, &data))
                .and_then(|old| old.listing.clone()),
            changed: changed.into(),
            meta: Arc::new(data),
            rest: Arc::new(rest),
            records: Arc::new(records),
            positions: Arc::new(positions),
            rows: Arc::new(rows),
            genres: Arc::new(counts),
            revision,
            seen: Arc::new(seen),
        }
    }

    pub(crate) fn get(&self, id: &str) -> Option<(usize, &Record)> {
        let i = *self.positions.get(id)?;
        Some((i, &self.records[i]))
    }

    // Hiding a game only changes its visibility, never its licence or sync identity.
    pub(crate) fn all_games(&self) -> impl Iterator<Item = &Value> {
        self.records
            .iter()
            .map(|r| &r.game)
            .chain(crate::merge::library_games(&self.rest))
    }

    pub(crate) fn has_profile(&self, xuid: &str) -> bool {
        self.profiles.contains_key(xuid)
    }

    pub(crate) fn profile_data(&self) -> Value {
        Value::Object(
            self.profiles
                .iter()
                .map(|(id, profile)| (id.clone(), profile.as_ref().clone()))
                .collect(),
        )
    }

    pub(crate) fn snapshot(&self) -> Value {
        let mut data = self.backup_data();
        data["orders"] = Value::Array(self.orders.iter().map(|row| row.as_ref().clone()).collect());
        data["_profiles"] = self.profile_data();
        data
    }

    pub(crate) fn personal_data(&self) -> Value {
        let mut data = json!({"account": self.meta["account"], "marks": self.rest["marks"], "stamps": self.rest["stamps"]});
        data["wishlist"] = self.wishlist.as_ref().clone();
        data["wishLists"] = self.meta["wishLists"].clone();
        data["wishStamps"] = self.meta["wishStamps"].clone();
        // Preview and export need the same edition identities as a committed merge,
        // not full game metadata, orders or the other profiles.
        data["games"] = Value::Array(
            self.all_games()
                .filter(|game| game["source"] == "xbox")
                .map(|game| {
                    json!({"id":game["id"], "source":"xbox", "productId":game["productId"],
                        "titleId":game["titleId"], "baseProductIds":game["baseProductIds"]})
                })
                .collect(),
        );
        for record in self.records.iter() {
            for key in ["marks", "stamps"] {
                if let Some(value) = record.fields.get(key) {
                    data[key][record.game["id"].as_str().unwrap()] = value.clone();
                }
            }
        }
        data
    }

    pub(crate) fn backup_data(&self) -> Value {
        let mut data = (*self.rest).clone();
        data["wishlist"] = self.wishlist.as_ref().clone();
        data.as_object_mut()
            .unwrap()
            .extend(self.meta.as_object().unwrap().clone());
        let mut games = Vec::with_capacity(self.records.len());
        for record in self.records.iter() {
            let id = record.game["id"].as_str().unwrap();
            games.push(record.game.clone());
            for (key, value) in record.fields.as_object().unwrap() {
                data[key][id] = value.clone();
            }
        }
        data["games"] = Value::Array(games);
        data
    }

    pub(crate) fn edit(&self, action: &str, args: &Value, now: i64) -> Result<Patch, String> {
        if action == "wish" {
            return crate::wishlist::edit(self, args, now);
        }
        if action == "wishList" {
            return crate::wishlist::edit_list(self, args, now);
        }
        let id = args["id"].as_str().ok_or("backup.invalid")?;
        let (_, record) = self.get(id).ok_or("backup.invalid")?;
        let mut data = json!({"games":[{"id": id}]});
        for (key, entry) in record.fields.as_object().unwrap() {
            data[key][id] = entry.clone();
        }
        crate::edits::edit(&mut data, action, args, now)?;
        crate::personal::stamp(&mut data, id, &record.fields["marks"], now);
        let mut patch = Patch::default();
        for key in FIELDS {
            let value = data[key].get(id);
            if value != record.fields.get(key) {
                patch.fields.insert((key, id.to_owned()), value.cloned());
            }
        }
        Ok(patch)
    }

    fn record_mut(&mut self, i: usize) -> &mut Record {
        Arc::make_mut(&mut Arc::make_mut(&mut self.records)[i])
    }

    pub(crate) fn updated(&self, mut patch: Patch) -> Self {
        let mut next = self.clone();
        next.parent = self.revision;
        next.revision = revision();
        if !patch.orders.is_empty() {
            let orders = Arc::make_mut(&mut next.orders);
            for (i, order) in patch.orders {
                orders[i] = Arc::new(order);
            }
            next.orders_revision = next.revision;
        }
        if let Some(id) = patch.delete_profile {
            Arc::make_mut(&mut next.profiles).remove(&id);
        }
        if let Some(list) = patch.meta.remove("wishlist") {
            next.wishlist = Arc::new(list);
            next.wish_revision = next.revision;
        }
        if patch.meta.contains_key("wishLists") {
            next.wish_lists_revision = next.revision;
        }
        if patch.meta.contains_key("settings") {
            next.settings_revision = next.revision;
        }
        if !patch.meta.is_empty() {
            Arc::make_mut(&mut next.meta)
                .as_object_mut()
                .unwrap()
                .extend(patch.meta);
        }
        let rules = rules_changed(&self.meta, &next.meta);
        let mut changed = BTreeSet::new();
        for (i, game) in patch.translations {
            // A Store refresh can change the game itself even when the translation is identical.
            let lang = self.text("lang");
            let prior = &self.records[i].game["localized"][lang];
            let translation = &game["localized"][lang];
            if patch.media.is_some()
                || prior["name"] != translation["name"]
                || prior["img"] != translation["img"]
                || self.records[i].game["supportedLanguages"] != game["supportedLanguages"]
            {
                changed.insert(i);
            }
            next.record_mut(i).game = game;
        }
        for ((key, id), entry) in patch.fields {
            let i = self.positions[&id];
            let fields = &mut next.record_mut(i).fields;
            if let Some(value) = entry {
                fields[key] = value;
            } else {
                fields.as_object_mut().unwrap().remove(key);
            }
            changed.insert(i);
        }
        if rules || self.meta["lang"] != next.meta["lang"] {
            next.base = next.revision;
        }
        if next.base != self.base || order_changed(&self.meta, &next.meta) {
            next.listing = None;
        }
        next.changed = changed.into_iter().collect();
        let reindex = if rules {
            (0..self.rows.len()).collect()
        } else {
            next.changed.to_vec()
        };
        for i in reindex {
            if !rules {
                next.record_mut(i).revision = next.revision;
            }
            let record = &next.records[i];
            let new = row(&record.game, &next.meta["settings"], &record.fields);
            next.totals
                .count(&self.rows[i], &self.records[i].fields, -1);
            next.totals.count(&new, &record.fields, 1);
            if self.rows[i]["genres"] != new["genres"] {
                let counts = Arc::make_mut(&mut next.genres);
                for name in genres(&self.rows[i]) {
                    let count = counts.get_mut(name).unwrap();
                    *count -= 1;
                    if *count == 0 {
                        counts.remove(name);
                    }
                }
                for name in genres(&new) {
                    *counts.entry(name.to_owned()).or_default() += 1;
                }
            }
            Arc::make_mut(&mut next.rows)[i] = Arc::new(new);
        }
        next
    }

    fn changed_since(&self, since: u32) -> Vec<usize> {
        if since == self.parent {
            self.changed.to_vec()
        } else {
            self.records
                .iter()
                .enumerate()
                .filter_map(|(i, r)| (r.revision > since).then_some(i))
                .collect()
        }
    }

    fn sorted(
        &self,
        query: &str,
        collate: &Callback<(String, String), i32>,
        previous: Option<&Listing>,
    ) -> Vec<u32> {
        let view = self.text("libraryView");
        let filters = &self.meta["filters"];
        let descending = self.meta["sort"]["dir"] == "desc";
        let key = self.meta["sort"]["key"].as_str().unwrap_or_default();
        let compare = |&a: &u32, &b: &u32| {
            let order = if key == "name" {
                let left = self.display(a as usize);
                let right = self.display(b as usize);
                let order = collate
                    .call((left.to_owned(), right.to_owned()))
                    .map(|n| n.cmp(&0))
                    .unwrap_or_else(|_| left.cmp(right));
                if descending { order.reverse() } else { order }
            } else {
                browse::compare(
                    &self.rows[a as usize],
                    &self.rows[b as usize],
                    key,
                    descending,
                )
            };
            order.then(a.cmp(&b))
        };
        if let Some(previous) = previous {
            let mut positions = previous.positions.as_ref().clone();
            let changed = self.changed_since(previous.revision);
            if !changed.is_empty() {
                let rows = changed.iter().map(|&i| (i, self.rows[i].as_ref()));
                let matching = browse::matching(rows, view, filters, query);
                positions.retain(|&i| changed.binary_search(&(i as usize)).is_err());
                for i in matching {
                    let at = positions.partition_point(|other| compare(other, &i).is_lt());
                    positions.insert(at, i);
                }
            }
            positions
        } else {
            let mut positions = browse::filter(&self.rows, view, filters, query);
            positions.sort_by(compare);
            positions
        }
    }

    fn text(&self, key: &str) -> &str {
        self.meta[key].as_str().unwrap_or_default()
    }

    pub(crate) fn display(&self, i: usize) -> &str {
        crate::localize::display_name(&self.records[i].game, self.text("lang"))
    }

    fn scope(&self, report: bool) -> Vec<&Value> {
        let owned = report && self.meta["statsPrefs"]["scope"] == "owned";
        self.rows
            .iter()
            .filter(|r| !owned || r["owned"] != false)
            .map(Arc::as_ref)
            .collect()
    }

    fn game_view(&self, i: usize) -> Value {
        let lang = self.text("lang");
        let r = &self.rows[i];
        let g = &self.records[i].game;
        let fields = &self.records[i].fields;
        let id = r["id"].as_str().unwrap_or_default();
        let mc = &fields["mc"];
        let mut score = mc.clone();
        if r["genres"].is_array() && r["genres"] != score["genres"] {
            if !score.is_object() {
                score = json!({});
            }
            score["genres"] = r["genres"].clone();
        }
        let image = [&g["localized"][lang]["img"], &g["img"], &mc["image"]]
            .into_iter()
            .filter_map(Value::as_str)
            .find(|url| url.starts_with("https://"));
        json!({
            "id":id, "name":g["name"], "title":self.display(i), "image":image, "source":g["source"],
            "type":g["type"], "developer":crate::auth::text(&g["developer"]).map(str::trim),
            "publisher":crate::auth::text(&g["publisher"]).map(str::trim), "releaseDate":g["releaseDate"].as_str(),
            "supportedLanguage": crate::xbox::supported_language(&g["supportedLanguages"], lang),
            "devices":g["devices"], "gamePass":g["gamePass"], "minutes":g["minutes"], "owned":g["owned"],
            "progress":r["prog"], "completed":r["completed"], "ach":g["ach"], "acquired":g["acquired"], "lastPlayed":g["lastPlayed"],
            "baseProductIds":g["baseProductIds"], "skuIds":crate::xbox::game_skus(g), "subscription":g["subscription"],
            "productId":g["productId"], "titleId":crate::history::title_id(&g["titleId"]),
            "played":r["played"], "touched":r["touched"], "sus":r["sus"], "year":r["year"], "hours":r["plus"],
            "mark":fields["marks"], "score":score, "length":fields["hltb"], "slug":fields["overrides"]
        })
    }

    fn controls(&self, since: u32) -> Value {
        let data = &self.meta;
        let mut view = json!({
            "revision":self.revision, "libraryRevision":self.library_revision, "ordersRevision":self.orders_revision,
            "orderCount":self.orders.len(), "totals":self.totals, "accountId":data["account"]["xuid"],
            "genres":self.genres.keys().collect::<Vec<_>>(), "lang":data["lang"], "gamertag":data["account"]["gamertag"],
            "hiddenCount":self.rest["hidden"].as_object().map_or(0, |map|map.len()),
            "layout":data["layout"], "view":data["view"], "libraryView":data["libraryView"], "lists":data["lists"],
            "sort":data["sort"], "filters":data["filters"],
            "home":data["home"], "statsList":data["statsPrefs"]["list"],
            "libAt":data["sync"]["libAt"].as_i64(), "fetchAt":data["sync"]["fetchAt"].as_i64(),
            "statsScope":data["statsPrefs"]["scope"], "pickScope":data["pickScope"], "pickMood":data["pickMood"]
        });
        // Settings include personal achievement notes and entire series. Like price
        // histories they only cross the bridge when their own revision changes.
        for (key, revision, value) in [
            ("settings", self.settings_revision, &data["settings"]),
            ("wishLists", self.wish_lists_revision, &data["wishLists"]),
            ("wishlist", self.wish_revision, self.wishlist.as_ref()),
        ] {
            if since < revision {
                view[key] = value.clone();
            }
        }
        view
    }
}

#[derive(JsObject)]
pub struct ProfileSummary {
    id: String,
    gamertag: Option<String>,
    count: usize,
}

#[derive(JsObject)]
pub struct HiddenGame {
    id: String,
    name: String,
}

#[class]
impl GameIndex {
    /// List inactive profiles without exposing their game or order data.
    pub fn profiles(&self) -> Vec<ProfileSummary> {
        self.profiles
            .iter()
            .map(|(id, profile)| ProfileSummary {
                id: id.clone(),
                gamertag: profile["account"]["gamertag"].as_str().map(str::to_owned),
                count: profile["games"].as_array().map_or(0, Vec::len),
            })
            .collect()
    }

    /// Read sync dates and change counts, newest first.
    pub fn activity_page(&self, offset: usize, limit: usize) -> crate::activity::ActivityPage {
        crate::activity::page(self, offset, limit)
    }

    /// Read one sync's game changes by its position in the newest-first log.
    pub fn activity_changes(
        &self,
        entry: usize,
        offset: usize,
        limit: usize,
    ) -> Vec<crate::activity::ActivityChange> {
        crate::activity::changes(self, entry, offset, limit)
    }

    /// Summarize a month or year between local month boundaries in milliseconds.
    pub fn recap(&self, bounds: Vec<f64>) -> Result<crate::recap::RecapReport, String> {
        crate::recap::report(self, &bounds)
    }

    /// List recap years using local dates for play history and spending.
    pub fn recap_years(
        &self,
        current: i32,
        #[args(ms)] local_year: Callback<f64, i32>,
    ) -> Result<Vec<i32>, String> {
        crate::recap::years(self, current, |at| {
            local_year.call(at).map_err(|e| e.to_string())
        })
    }

    /// Return names and IDs only, including dormant hidden licenses.
    pub fn hidden_games(&self) -> Vec<HiddenGame> {
        self.rest["hidden"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(id, entry)| HiddenGame {
                id: id.clone(),
                name: entry["name"].as_str().unwrap_or(id).to_owned(),
            })
            .collect()
    }

    /// Search visible receipts and return at most 100 items starting at offset.
    pub fn order_page(
        &mut self,
        query: String,
        offset: usize,
        limit: usize,
        currency: String,
        #[args(year, month)] month_start: Callback<(i32, u32), f64>,
        filters: Option<Value>,
    ) -> Result<crate::orders::OrderPage, String> {
        crate::orders::page(
            self,
            &query,
            offset,
            limit,
            &currency,
            nsh_core::time::unix_ms() as i64,
            filters.as_ref().unwrap_or(&Value::Null),
            &mut crate::calendar::Calendar::new(|year, month| month_start.call((year, month))),
        )
    }

    /// Latest unambiguous charge for this game's edition, in minor units.
    pub fn purchase(&self, id: String, currency: String) -> Option<crate::orders::Purchase> {
        crate::orders::purchase(self, &self.get(&id)?.1.game, &currency, false)
    }

    /// Zero selects all years/months. An empty currency requests original totals only for the recap.
    pub fn spending(
        &self,
        year: i32,
        month: u32,
        currency: String,
        #[args(year, month)] month_start: Callback<(i32, u32), f64>,
    ) -> Result<crate::spending::SpendingReport, String> {
        crate::spending::report(
            self,
            year,
            month,
            &currency,
            &mut crate::calendar::Calendar::new(|year, month| month_start.call((year, month))),
        )
    }

    /// Sorted unique tags for the library filters.
    pub fn tags(&self) -> Vec<String> {
        let tags: BTreeSet<_> = self
            .rows
            .iter()
            .flat_map(|row| {
                row["tags"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
            })
            .collect();
        tags.into_iter().map(str::to_owned).collect()
    }

    /// Read all visible games and controls for the initial render.
    pub fn view(&self) -> Value {
        let mut view = self.controls(0);
        view["games"] = Value::Array((0..self.rows.len()).map(|i| self.game_view(i)).collect());
        view["extras"] = self.rest["extras"].clone();
        view
    }

    /// Coalesced signal notifications may skip one or more committed revisions.
    pub fn delta(&self, since: u32) -> Value {
        if since < self.base || since > self.revision {
            return self.view();
        }
        let mut view = self.controls(since);
        let positions = self.changed_since(since);
        view["changes"] = Value::Array(
            positions
                .into_iter()
                .map(|i| Value::Array(vec![json!(i), self.game_view(i)]))
                .collect(),
        );
        view
    }

    /// Count matches for uncommitted filter controls.
    pub fn count(&self, filters: Value, query: String) -> u32 {
        browse::filter(&self.rows, self.text("libraryView"), &filters, &query).len() as u32
    }

    /// The runtime supplies locale-aware string collation. Rust controls filtering and ordering.
    pub fn list(
        &self,
        query: String,
        #[args(left, right)] collate: Callback<(String, String), i32>,
    ) -> Vec<u32> {
        self.sorted(&query, &collate, None)
    }

    /// A changed score can affect totals without changing the visible order.
    pub fn ordered(
        &mut self,
        query: String,
        locale: String,
        since: u32,
        #[args(left, right)] collate: Callback<(String, String), i32>,
    ) -> Option<OrderedGames> {
        let previous = self
            .listing
            .as_ref()
            .filter(|old| old.query == query && old.locale == locale && old.revision == since);
        if previous.is_some() && since == self.parent && self.changed.is_empty() {
            self.listing.as_mut().unwrap().revision = self.revision;
            return None;
        }
        let positions = self.sorted(&query, &collate, previous);
        let changed = previous.is_none_or(|old| *old.positions != positions);
        let totals = if positions.len() == self.rows.len() {
            self.totals
        } else {
            let mut totals = GameTotals::default();
            for &i in &positions {
                let i = i as usize;
                totals.count(&self.rows[i], &self.records[i].fields, 1);
            }
            totals
        };
        let result = OrderedGames {
            positions: changed.then(|| positions.clone()),
            totals,
        };
        self.listing = Some(Listing {
            query,
            locale,
            revision: self.revision,
            positions: Arc::new(positions),
        });
        Some(result)
    }

    /// List the filtered pool for the picker preview and candidate count.
    pub fn pick_candidates(&self, query: String) -> Vec<u32> {
        let candidates = browse::filter(&self.rows, "all", &self.meta["filters"], &query);
        browse::pick(
            &self.rows,
            &candidates,
            self.text("pickScope"),
            self.text("pickMood"),
        )
    }

    /// Draw without replacement until the current pool is exhausted.
    pub fn pick(&mut self, query: String, random: f64, restart: bool) -> Option<u32> {
        let pool = self.pick_candidates(query);
        if restart || pool.iter().all(|i| self.seen.contains(i)) {
            Arc::make_mut(&mut self.seen).clear();
        }
        let fresh: Vec<_> = pool
            .into_iter()
            .filter(|i| !self.seen.contains(i))
            .collect();
        let i = browse::draw(&self.rows, &fresh, random)?;
        Arc::make_mut(&mut self.seen).insert(i);
        Some(i)
    }

    /// Recommendations, anniversaries and challenge progress for the local calendar day.
    pub fn home(
        &self,
        now: f64,
        day: i32,
        hour: u32,
        #[args(text)] parse: Callback<String, f64>,
        #[args(ms)] local_day: Callback<f64, i32>,
        #[args(left, right)] collate: Callback<(String, String), i32>,
    ) -> crate::home::HomeData {
        crate::home::home(self, now, day, hour, parse, local_day, collate)
    }

    /// Match departing products to library games in input order.
    pub fn leaving_matches(&self, ids: Vec<String>) -> Vec<crate::gamepass::LeavingMatch> {
        crate::gamepass::leaving_matches(self, ids)
    }

    /// Summarize a game's developer or publisher and list their other titles.
    pub fn company(
        &self,
        id: String,
        role: String,
        #[args(left, right)] collate: Callback<(String, String), i32>,
    ) -> crate::browse::Company {
        browse::company(self, &id, &role, |a, b| {
            collate
                .call((a.to_owned(), b.to_owned()))
                .map(|v| v.cmp(&0))
                .unwrap_or_else(|_| a.cmp(b))
        })
    }

    /// Re-evaluate completion when the live achievement list supplies a missing total.
    pub fn completed_with_total(&self, id: String, total: u32) -> bool {
        self.get(&id)
            .is_some_and(|(_, record)| completed(&record.game, Some(total.into())))
    }

    /// Find up to five related titles.
    pub fn similar(&self, id: String) -> Vec<u32> {
        browse::similar(&self.rows, &id)
    }

    /// Read regional language tags only for the game whose details are open.
    pub fn supported_languages(&self, id: String) -> Value {
        let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        if let Some((_, record)) = self.get(&id)
            && let Some(tags) = record.game["supportedLanguages"].as_array()
        {
            for raw in tags.iter().filter_map(Value::as_str) {
                let tag = raw.trim().to_ascii_lowercase().replace('_', "-");
                let Some((language, script)) = crate::xbox::locale_parts(&tag) else {
                    continue;
                };
                let key = match (language.as_str(), script.as_str()) {
                    ("neutral" | "und", _) => continue,
                    ("zh", "hans") => "zh-Hans".to_owned(),
                    ("zh", "hant") => "zh-Hant".to_owned(),
                    _ => language,
                };
                groups.entry(key).or_default().insert(tag);
            }
        }
        json!(groups)
    }

    /// Calculate chart data for the library or the selected report scope.
    pub fn summary(
        &self,
        report: bool,
        #[args(year, month)] month_start: Callback<(i32, u32), f64>,
    ) -> Result<Value, String> {
        let mut calendar =
            crate::calendar::Calendar::new(|year, month| month_start.call((year, month)));
        let (year, month) = calendar
            .period(nsh_core::time::unix_ms() as i64)?
            .ok_or("Invalid current date")?;
        let rows = self.scope(report);
        let mut stats = summary::summary(&rows, year, month, &mut calendar)?;
        let daily = self.meta["settings"]["daily"].as_f64().unwrap_or(2.0);
        stats["days"] = json!((stats["hours"].as_f64().unwrap_or_default() / daily).ceil());
        Ok(stats)
    }

    /// Calculate personal reports for the current scope.
    pub fn analyze(&self) -> Value {
        let mut rows: Vec<_> = self.scope(true).into_iter().cloned().collect();
        for row in &mut rows {
            if row["owned"].is_null() {
                row["owned"] = json!(true);
            }
        }
        json!({
            "profile":profile::profile(&rows, OffsetDateTime::now_utc().year()), "awards":awards::awards(&rows),
            "picks":awards::picks(&rows), "relations":trends::correlations(&rows), "series":trends::franchises(&rows)
        })
    }

    /// Export displayed positions using translated column and category labels.
    pub fn csv(
        &self,
        indices: Vec<u32>,
        labels: Value,
        #[args(ms)] local_date: Callback<f64, String>,
    ) -> Result<String, String> {
        crate::export::csv(&self.records, &self.rows, &indices, &labels, |at| {
            local_date.call(at)
        })
    }
}

#[cfg(test)]
#[path = "../tests/unit/index.rs"]
mod tests;
