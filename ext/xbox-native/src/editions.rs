use std::collections::{HashMap, HashSet};

use futures_util::{StreamExt, future::join, stream};
use nsh_core::{prelude::*, time::unix_ms};
use serde_json::Value;

use crate::{
    discovery, gamepass, http, index::GameIndex, library, markets, merge, money::items, products,
    xbox,
};

const INVALID: &str = "Invalid Store edition data";
const RELATED: usize = 6;
const PACKS: usize = 4;

/// A public Store item matched against permanent licences in the current library only.
#[derive(JsObject)]
pub struct EditionProduct {
    id: String,
    title: String,
    kind: String,
    platforms: Vec<String>,
    price_minor: Option<i64>,
    owned: Option<bool>,
}

/// Direct inclusions only: the Store does not promise that a pass grants all future DLC.
#[derive(JsObject)]
pub struct Edition {
    id: String,
    includes: Vec<String>,
    complete: bool,
}

/// All prices are public offers in the same market and currency.
#[derive(JsObject)]
pub struct EditionComparison {
    versions: Vec<Edition>,
    products: Vec<EditionProduct>,
    extras: Vec<String>,
    currency: String,
    partial: bool,
    checked_at: i64,
}

fn product_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| products::valid_id(s))
}

fn links(values: &Value, limit: usize, partial: &mut bool) -> Vec<String> {
    let mut result = Vec::new();
    *partial |= !values.is_null() && !values.is_array();
    for raw in items(values) {
        let Some(id) = product_id(raw) else {
            *partial = true;
            continue;
        };
        let id = id.to_ascii_uppercase();
        if !result.contains(&id) {
            if result.len() == limit {
                *partial = true;
                break;
            }
            result.push(id);
        }
    }
    result
}

fn edition(id: String, item: &Value) -> Edition {
    let mut incomplete = !item["bundledProductIds"].is_array();
    let mut includes = links(&item["bundledProductIds"], products::BATCH, &mut incomplete);
    includes.retain(|child| {
        incomplete |= child == &id;
        child != &id
    });
    Edition {
        id,
        includes,
        complete: !incomplete,
    }
}

async fn get(url: String) -> Result<Value, String> {
    let req = HttpRequest::get(url)
        .header("MS-CV", "XboxLibrary.1.0")
        .header("MsApiVersion", "1.0")
        .header("Accept", "application/json");
    let (status, bytes) = http::limited(req, 8, 512 * 1024).await?;
    if status != 200 {
        return Err(INVALID.into());
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
}

// The batch endpoint omits editions, bundlesBySeed and bundledProductIds.
async fn detail(id: &str, market: &str) -> Result<Value, String> {
    let locale = markets::locale(market).ok_or(INVALID)?;
    let mut data = get(format!(
        "https://emerald.xboxservices.com/xboxcomfd/products/{id}?locale={locale}"
    ))
    .await?;
    let rows = data
        .get_mut("productSummaries")
        .and_then(Value::as_array_mut)
        .ok_or(INVALID)?;
    let mut item = rows
        .iter_mut()
        .find(|row| product_id(&row["productId"]).is_some_and(|v| v.eq_ignore_ascii_case(id)))
        .ok_or(INVALID)?
        .take();
    gamepass::title(item["title"].as_str().ok_or(INVALID)?).ok_or(INVALID)?;
    products::check_currency(&mut item, market);
    Ok(item)
}

async fn details(ids: &[String], market: &str, partial: &mut bool) -> Vec<(String, Value)> {
    let mut pending = stream::iter(
        ids.iter()
            .map(|id| async move { detail(id, market).await.map(|item| (id.clone(), item)) }),
    )
    .buffered(3);
    let mut result = Vec::with_capacity(ids.len());
    while let Some(response) = pending.next().await {
        match response {
            Ok(item) => result.push(item),
            Err(_) => *partial = true,
        }
    }
    result
}

type Products = HashMap<String, Value>;

async fn hydrate(data: &mut Products, ids: &[String], market: &str) -> bool {
    if ids.is_empty() {
        return true;
    }
    let Ok(rows) = products::load_market(ids, market).await else {
        return false;
    };
    for row in rows {
        if let Some(id) = product_id(&row["productId"])
            && ids.iter().any(|v| id.eq_ignore_ascii_case(v))
            && row["title"].as_str().and_then(gamepass::title).is_some()
        {
            data.entry(id.to_ascii_uppercase()).or_insert(row);
        }
    }
    ids.iter().all(|id| data.contains_key(id))
}

// Supplemental DLC, independent of the items explicitly included in editions.
async fn addons(base: &str, market: &str, pc: bool) -> Result<Vec<String>, String> {
    let locale = markets::locale(market).ok_or(INVALID)?;
    let device = if pc {
        "Windows.Desktop"
    } else {
        "Windows.Xbox"
    };
    let data = get(format!(
        "https://storeedgefd.dsx.mp.microsoft.com/v9.0/products/{base}/addons?market={market}&locale={locale}&deviceFamily={device}&pageSize=25"
    )).await?;
    let payload = &data["Payload"];
    if payload["TotalItems"] == 0 {
        return Ok(Vec::new());
    }
    let rows = payload["AddOns"].as_array().ok_or(INVALID)?;
    let mut ids = Vec::new();
    for row in rows.iter().take(25) {
        if row["ProductType"] == "Durable"
            && items(&row["ParentProductIds"])
                .iter()
                .any(|v| v.as_str().is_some_and(|id| id.eq_ignore_ascii_case(base)))
            && let Some(id) = product_id(&row["ProductId"])
        {
            let id = id.to_ascii_uppercase();
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    Ok(ids)
}

fn kind(item: &Value) -> &'static str {
    match item["productKind"].as_str() {
        Some("Game") => "Game",
        Some("Durable") => "Durable",
        _ => "",
    }
}

// A reverse Store link is only a candidate. A pack must contain exclusively the
// target edition's add-ons, never another game, virtual currency or unrelated DLC.
fn pack(candidate: &Edition, versions: &[Edition], data: &Products) -> bool {
    candidate.complete
        && !candidate.includes.is_empty()
        && candidate
            .includes
            .iter()
            .all(|id| data.get(id).is_some_and(|p| kind(p) == "Durable"))
        && versions.iter().any(|v| {
            v.complete
                && candidate.includes.iter().all(|id| v.includes.contains(id))
                && v.includes
                    .iter()
                    .any(|id| data.get(id).is_some_and(|p| kind(p) == "Game"))
        })
}

async fn catalog(
    id: String,
    market: &str,
) -> Result<(Products, Vec<Edition>, Vec<String>, bool), String> {
    let root = detail(&id, market).await?;
    let first = edition(id.clone(), &root);
    let mut partial = !first.complete;
    let mut related = links(&root["editions"], RELATED + 1, &mut partial);
    related.retain(|v| v != &id);
    let editions = related.len();
    for bundle in links(&root["bundlesBySeed"], RELATED, &mut partial) {
        if bundle != id && !related.contains(&bundle) {
            related.push(bundle);
        }
    }
    partial |= related.len() > RELATED;
    related.truncate(RELATED);
    let mut data = Products::from([(id.clone(), root)]);
    let mut versions = vec![first];
    for (key, item) in details(&related, market, &mut partial).await {
        let v = edition(key.clone(), &item);
        if related.iter().take(editions).any(|s| s == &key) || v.includes.contains(&id) {
            partial |= !v.complete;
            versions.push(v);
            data.insert(key, item);
        }
    }
    let mut ids = Vec::new();
    for child in versions.iter().flat_map(|v| &v.includes) {
        if !data.contains_key(child) && !ids.contains(child) {
            if ids.len() == products::BATCH {
                partial = true;
                break;
            }
            ids.push(child.clone());
        }
    }
    partial |= !hydrate(&mut data, &ids, market).await;
    let mut bases = HashSet::new();
    let mut seeds = Vec::new();
    for v in &mut versions {
        if v.includes.is_empty() && v.complete && kind(&data[&v.id]) == "Game" {
            bases.insert(v.id.as_str());
        }
        for child in &v.includes {
            match data.get(child).map(kind) {
                Some("Game") => {
                    bases.insert(child.as_str());
                }
                Some("Durable") if seeds.len() < 2 && !seeds.contains(child) => {
                    seeds.push(child.clone())
                }
                None => v.complete = false,
                _ => (),
            }
        }
    }
    let extra = async {
        if bases.len() == 1
            && let Some(&base) = bases.iter().next()
            && data[base]["hasAddOns"] == true
        {
            let devices = items(&data[base]["availableOn"]);
            let pc = devices.iter().any(|d| d == "PC")
                && !devices.iter().any(|d| d == "XboxOne" || d == "XboxSeriesX");
            return addons(base, market, pc).await;
        }
        Ok(Vec::new())
    };
    // Bound reverse lookups; do not recursively walk a pass or other bundles.
    if bases.is_empty() {
        seeds.clear();
    }
    let (extra, samples) = join(extra, details(&seeds, market, &mut partial)).await;
    let mut candidates = Vec::new();
    for (_, sample) in samples {
        for key in links(&sample["bundlesBySeed"], products::BATCH, &mut partial) {
            if !data.contains_key(&key) && !candidates.contains(&key) && !related.contains(&key) {
                candidates.push(key);
            }
        }
    }
    partial |= candidates.len() > PACKS;
    candidates.truncate(PACKS);
    let mut extras = extra.unwrap_or_else(|_| {
        partial = true;
        Vec::new()
    });
    extras.retain(|id| !data.contains_key(id) && !ids.contains(id));
    let (loaded, packs) = join(
        hydrate(&mut data, &extras, market),
        details(&candidates, market, &mut partial),
    )
    .await;
    partial |= !loaded;
    extras.retain(|id| data.get(id).is_some_and(|p| kind(p) == "Durable"));
    for (key, item) in packs {
        let v = edition(key.clone(), &item);
        if !kind(&item).is_empty() && pack(&v, &versions, &data) {
            versions.push(v);
            data.insert(key, item);
        }
    }
    Ok((data, versions, extras, partial))
}

fn compatible(grant: &Value, item: &Value, direct: bool) -> bool {
    if direct
        && !xbox::game_skus(grant).is_empty()
        && !products::selected_sku(item).is_some_and(|sku| xbox::has_sku(grant, sku))
    {
        return false;
    }
    let devices = items(&grant["devices"]);
    devices.is_empty()
        || items(&item["availableOn"])
            .iter()
            .all(|platform| match platform.as_str() {
                Some("XboxOne") => devices.iter().any(|v| v == "XboxOne"),
                Some("XboxSeriesX") => devices
                    .iter()
                    .any(|v| v == "XboxSeries" || v == "XboxSeriesX"),
                Some("PC") => devices.iter().any(|v| v == "PC" || v == "Win32"),
                _ => true,
            })
}

// Orders (including refunded and gifted purchases), history and manual entries
// cannot grant entitlements. A bundle name or SKU is not evidence of its DLC.
fn ownership<'a>(index: &GameIndex, data: &'a Products) -> HashMap<&'a str, Option<bool>> {
    let synced = index.meta["sync"]["libAt"].is_number();
    let mut result: HashMap<_, _> = data
        .iter()
        .map(|(id, item)| {
            (
                id.as_str(),
                (synced && !kind(item).is_empty()).then_some(false),
            )
        })
        .collect();
    let mut record = |id: &Value, grant: &Value, direct: bool| {
        let Some(id) = products::canonical_id(id) else {
            return;
        };
        let Some(value) = result.get_mut(id.as_ref()) else {
            return;
        };
        let item = &data[id.as_ref()];
        if *value == Some(true) || kind(item).is_empty() {
            return;
        }
        *value = (grant["owned"] == true && compatible(grant, item, direct)).then_some(true);
    };
    for game in index.all_games().filter(|game| merge::permanent_game(game)) {
        record(&game["productId"], game, true);
        if let [base] = items(&game["baseProductIds"]) {
            record(base, game, false);
        }
    }
    for dlc in items(&index.rest["extras"]) {
        if dlc["subscription"].is_null() && dlc["source"] != "manual" && dlc["owned"] != false {
            record(&dlc["productId"], dlc, true);
        }
    }
    result
}

/// On-demand, anonymous edition lookup with local licence comparison.
#[module]
pub struct Editions;

#[module]
impl Editions {
    /// Compare Store editions for one product and the selected library revision.
    pub async fn compare(
        token: u32,
        id: String,
        market: String,
        revision: u32,
    ) -> Result<EditionComparison, String> {
        let currency = markets::currency(&market).ok_or(INVALID)?;
        if !products::valid_id(&id) {
            return Err(INVALID.into());
        }
        library::require_online()?;
        if library::read(|index| index.library_revision) != Some(revision) {
            return Err(INVALID.into());
        }
        let (data, versions, extras, partial) =
            gamepass::cancellable(token, catalog(id.to_ascii_uppercase(), &market)).await?;
        let owned = library::read(|index| {
            (revision == index.library_revision).then(|| ownership(index, &data))
        })
        .flatten()
        .ok_or(INVALID)?;
        let checked_at = unix_ms() as i64;
        let products = data
            .iter()
            .map(|(id, item)| EditionProduct {
                id: id.clone(),
                title: item["title"].as_str().unwrap_or(id).trim().into(),
                kind: kind(item).into(),
                price_minor: products::price(item, checked_at).map(|price| price.current_minor),
                platforms: discovery::platforms(item),
                owned: owned[id.as_str()],
            })
            .collect();
        Ok(EditionComparison {
            versions,
            products,
            extras,
            currency: currency.into(),
            partial,
            checked_at,
        })
    }
}

#[cfg(test)]
#[path = "../tests/unit/editions.rs"]
mod tests;
