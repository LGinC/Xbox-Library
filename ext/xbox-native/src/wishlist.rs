use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use futures_util::{StreamExt, stream};
use nsh_core::time::unix_ms;
use serde_json::{Value, json};

use crate::{
    activity::valid_time, backup, database::Patch, gamepass::cancellable, index::GameIndex,
    library, markets, merge, money, products,
};

const MAX_WISHES: usize = 500;
const MAX_LISTS: usize = 50;
pub(crate) const MAX_CHANGES: usize = 100;
const SIX_HOURS: i64 = 6 * 60 * 60 * 1000;
const INVALID: &str = "backup.invalid";

fn valid_title(title: &Value) -> bool {
    title
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.len() <= 2048)
}

fn amount(value: &Value) -> bool {
    value.as_f64().is_some_and(|v| (0.0..1e14).contains(&v))
}

fn minor(value: &Value) -> bool {
    value
        .as_i64()
        .is_some_and(|n| (0..=money::MAX_MINOR).contains(&n))
}

fn valid_goal(key: &str, value: &Value) -> bool {
    match key {
        "targetMinor" => minor(value),
        "discount" => value.as_u64().is_some_and(|n| (1..=100).contains(&n)),
        _ => false,
    }
}

fn valid_history(market: &str, history: &Value) -> bool {
    let (Some(currency), Some(rows)) = (markets::currency(market), history["prices"].as_array())
    else {
        return false;
    };
    valid_time(&history["checked"])
        && rows.len() <= MAX_CHANGES
        && rows.iter().all(|row| {
            row.as_array().is_some_and(|v| v.len() == 3)
                && valid_time(&row[0])
                && amount(&row[1])
                && row[2] == currency
        })
        && history.as_object().is_some_and(|obj| {
            obj.iter().all(|(key, value)| match key.as_str() {
                "checked" | "prices" => true,
                "original" => {
                    amount(value)
                        && rows
                            .last()
                            .is_some_and(|row| row[1].as_f64() < value.as_f64())
                }
                "unavailable" | "pass" => value.is_boolean(),
                "passAt" => valid_time(value) && history["pass"].is_boolean(),
                "goalAt" => valid_time(value),
                "passAlert" => value == true && history["pass"] == true,
                "low" => {
                    value.as_array().is_some_and(|v| v.len() == 2)
                        && valid_time(&value[0])
                        && amount(&value[1])
                        && !rows.is_empty()
                        && rows.iter().all(|row| row[1].as_f64() >= value[1].as_f64())
                }
                key => valid_goal(key, value),
            })
        })
}

fn product(id: &str) -> bool {
    products::valid_id(id) && !id.bytes().any(|b| b.is_ascii_lowercase())
}

fn list_name(name: &str) -> bool {
    name.is_empty()
        || (backup::safe_key(name)
            && name.trim() == name
            && name.chars().count() <= 64
            && !name.contains(char::is_control))
}

fn valid_lists(data: &Value) -> bool {
    let Some(lists) = data["wishLists"].as_object() else {
        return false;
    };
    // The empty key carries the budget for all active wishes, never a copy of their IDs.
    lists.len() <= MAX_LISTS + usize::from(lists.contains_key(""))
        && lists.iter().all(|(name, list)| {
            let Some(ids) = list["ids"].as_array() else {
                return false;
            };
            let mut seen = HashSet::new();
            list_name(name)
                && list.as_object().is_some_and(|v| v.len() == 2)
                && (!name.is_empty() || ids.is_empty())
                && ids.len() <= MAX_WISHES
                && ids.iter().all(|id| {
                    id.as_str()
                        .is_some_and(|id| data["wishlist"].get(id).is_some() && seen.insert(id))
                })
                && list["budgets"].as_object().is_some_and(|m| {
                    m.iter()
                        .all(|(k, v)| markets::currency(k).is_some() && minor(v))
                })
        })
}

pub(crate) fn restore(data: &mut Value) -> bool {
    let Some(items) = data["wishlist"].as_object_mut() else {
        return false;
    };
    items.len() <= MAX_WISHES
        && items.iter_mut().all(|(id, entry)| {
            if !product(id) || !valid_title(&entry["title"]) {
                return false;
            }
            // Before region selection, all tracked prices came from the US store.
            if entry.get("regions").is_none() {
                let title = entry.as_object_mut().unwrap().remove("title").unwrap();
                let history = entry.take();
                *entry = json!({"title":title,"regions":{"US":history}});
            }
            entry.as_object().is_some_and(|obj| {
                obj.keys()
                    .all(|k| matches!(k.as_str(), "title" | "regions" | "archived" | "archiveAt"))
            }) && entry.get("archived").is_none_or(Value::is_boolean)
                && entry
                    .get("archiveAt")
                    .is_none_or(|at| entry["archived"].is_boolean() && valid_time(at))
                && entry["regions"]
                    .as_object()
                    .is_some_and(|regions| regions.iter().all(|(m, h)| valid_history(m, h)))
        })
        && valid_lists(data)
        && data["wishStamps"].as_object().is_some_and(|map| {
            map.iter().all(|(key, at)| {
                valid_time(at) && (product(key) || key.strip_prefix(':').is_some_and(list_name))
            })
        })
}

fn stamp(stamps: &mut Value, key: &str, now: i64) {
    let last = stamps[key].as_i64().unwrap_or_default();
    stamps[key] = json!(now.max(last + 1));
}

// A charged line can be a gift or a refund. Only a synced permanent licence qualifies.
pub(crate) fn archive_owned(data: &mut Value, now: i64) {
    if data["wishlist"].as_object().is_none_or(|m| m.is_empty()) {
        return;
    }
    let mut ids = HashSet::new();
    let extras = money::items(&data["extras"]).iter().filter(|g| {
        g["owned"] == true
            && g["subscription"].is_null()
            && g["source"] != "manual"
            && g["consumable"] != true
    });
    for id in merge::library_games(data)
        .filter(|g| merge::permanent_game(g))
        .chain(extras)
        .flat_map(merge::licence_products)
        .filter_map(products::canonical_id)
    {
        if data["wishlist"]
            .get(id.as_ref())
            .is_some_and(|w| w["archived"].is_null())
        {
            ids.insert(id.into_owned());
        }
    }
    for id in ids {
        stamp(&mut data["wishStamps"], &id, now);
        data["wishlist"][&id]["archived"] = json!(true);
        data["wishlist"][&id]["archiveAt"] = data["wishStamps"][&id].clone();
    }
}

fn history<'a>(item: &'a mut Value, market: &str) -> &'a mut Value {
    item["regions"]
        .as_object_mut()
        .unwrap()
        .entry(market)
        .or_insert_with(|| json!({"checked":0,"prices":[]}))
}

fn market(args: &Value) -> Result<&str, String> {
    args["market"]
        .as_str()
        .filter(|m| markets::locale(m).is_some())
        .ok_or_else(|| INVALID.into())
}

pub(crate) fn edit(index: &GameIndex, args: &Value, now: i64) -> Result<Patch, String> {
    let id = args["id"]
        .as_str()
        .filter(|id| products::valid_id(id))
        .ok_or(INVALID)?
        .to_ascii_uppercase();
    let mut change = Patch::default();
    let list = index.wishlist.as_ref();
    let exists = list.get(&id).is_some();
    if args["add"].as_bool() == Some(exists) {
        return Ok(change);
    }
    let mut stamps = index.meta["wishStamps"].clone();
    stamp(&mut stamps, &id, now);
    let mut next = list.clone();
    if let Some(add) = args["add"].as_bool() {
        let items = next.as_object_mut().unwrap();
        if add {
            if !valid_title(&args["title"]) {
                return Err(INVALID.into());
            }
            if items.len() >= MAX_WISHES {
                return Err("wish.full".into());
            }
            items.insert(id.clone(), json!({"title":args["title"], "regions":{}}));
        } else {
            items.remove(&id);
            let mut groups = index.meta["wishLists"].clone();
            for (name, group) in groups.as_object_mut().unwrap() {
                let ids = group["ids"].as_array_mut().unwrap();
                if let Some(i) = ids.iter().position(|v| v == &id) {
                    ids.remove(i);
                    stamp(&mut stamps, &format!(":{name}"), now);
                }
            }
            if groups != index.meta["wishLists"] {
                change.meta.insert("wishLists".into(), groups);
            }
        }
    } else if !exists {
        return Err(INVALID.into());
    } else if let Some(archived) = args["archived"].as_bool() {
        next[&id]["archived"] = json!(archived);
        next[&id]["archiveAt"] = stamps[&id].clone();
    } else {
        let h = history(&mut next[&id], market(args)?)
            .as_object_mut()
            .unwrap();
        if args["dismissPass"] == true {
            if h.remove("passAlert").is_none() {
                return Ok(change);
            }
            h.insert("passAt".into(), stamps[&id].clone());
        } else {
            let fields = args["goal"]
                .as_object()
                .filter(|obj| obj.iter().all(|(k, v)| valid_goal(k, v)))
                .ok_or(INVALID)?;
            h.remove("targetMinor");
            h.remove("discount");
            h.insert("goalAt".into(), stamps[&id].clone());
            h.extend(fields.clone());
        }
    }
    change.meta.insert("wishStamps".into(), stamps);
    change.meta.insert("wishlist".into(), next);
    Ok(change)
}

pub(crate) fn edit_list(index: &GameIndex, args: &Value, now: i64) -> Result<Patch, String> {
    let name = args["name"]
        .as_str()
        .filter(|n| list_name(n))
        .ok_or(INVALID)?;
    let mut groups = index.meta["wishLists"].clone();
    let lists = groups.as_object_mut().unwrap();
    let empty = || json!({"ids":[],"budgets":{}});
    if let Some(create) = args["create"].as_bool() {
        if name.is_empty() || lists.contains_key(name) == create {
            return Err(INVALID.into());
        }
        if create {
            if lists.len() >= MAX_LISTS + usize::from(lists.contains_key("")) {
                return Err(INVALID.into());
            }
            lists.insert(name.into(), empty());
        } else {
            lists.remove(name);
        }
    } else if let Some(member) = args["member"].as_bool() {
        let id = args["id"]
            .as_str()
            .filter(|id| index.wishlist.get(*id).is_some())
            .ok_or(INVALID)?;
        let list = lists
            .get_mut(name)
            .filter(|_| !name.is_empty())
            .ok_or(INVALID)?;
        let ids = list["ids"].as_array_mut().unwrap();
        ids.retain(|v| v != id);
        if member {
            ids.push(json!(id));
        }
    } else {
        let market = market(args)?;
        if name.is_empty() {
            lists.entry(name).or_insert_with(empty);
        }
        let list = lists.get_mut(name).ok_or(INVALID)?;
        let budgets = list["budgets"].as_object_mut().unwrap();
        match args.get("budget") {
            Some(Value::Null) => budgets.remove(market),
            Some(value) if minor(value) => budgets.insert(market.into(), value.clone()),
            _ => return Err(INVALID.into()),
        };
    }
    let mut change = Patch::default();
    let mut stamps = index.meta["wishStamps"].clone();
    stamp(&mut stamps, &format!(":{name}"), now);
    change.meta.insert("wishStamps".into(), stamps);
    change.meta.insert("wishLists".into(), groups);
    Ok(change)
}

pub(crate) fn lowest(entry: &Value) -> Option<(i64, f64)> {
    let best = &entry["low"];
    if let (Some(at), Some(amount)) = (best[0].as_i64(), best[1].as_f64()) {
        return Some((at, amount));
    }
    money::items(&entry["prices"])
        .iter()
        .rev()
        .filter_map(|r| Some((r[0].as_i64()?, r[1].as_f64()?)))
        .min_by(|a, b| a.1.total_cmp(&b.1))
}

fn record(entry: &mut Value, price: Option<products::StorePrice>, now: i64) {
    entry["checked"] = json!(now);
    let Some(price) = price else {
        entry["unavailable"] = json!(true);
        return;
    };
    let (at, low) = lowest(entry)
        .filter(|(_, v)| *v < price.current)
        .unwrap_or((now, price.current));
    entry["low"] = json!([at, low]);
    let fields = entry.as_object_mut().unwrap();
    fields.remove("unavailable");
    if let Some(msrp) = price.original {
        fields.insert("original".into(), json!(msrp));
    } else {
        fields.remove("original");
    }
    let rows = entry["prices"].as_array_mut().unwrap();
    if rows
        .last()
        .is_none_or(|last| last[1].as_f64() != Some(price.current))
    {
        if rows.len() == MAX_CHANGES {
            rows.remove(0);
        }
        rows.push(json!([now, price.current, price.currency]));
    }
}

struct Observation {
    price: Option<products::StorePrice>,
    unavailable: bool,
    pass: Option<bool>,
}

fn observe(item: &Value, now: i64) -> Observation {
    let included = products::current_pass_ids(item, now)
        .iter()
        .any(|id| *id != products::RETIRED);
    let known = included
        || item["includedWithPassesProductIds"].is_array()
        || item["passMetadataByPassProductId"].is_object();
    Observation {
        price: products::price(item, now),
        unavailable: products::no_offers(item),
        pass: known.then_some(included),
    }
}

fn update(entry: &mut Value, result: Observation, now: i64) {
    if let Some(pass) = result.pass
        && entry["pass"] != pass
    {
        // Track transitions and acknowledgements independently of routine price checks.
        if pass && entry["pass"] == false {
            entry["passAlert"] = json!(true);
        }
        if !pass {
            entry.as_object_mut().unwrap().remove("passAlert");
        }
        entry["pass"] = json!(pass);
        entry["passAt"] = json!(now);
    }
    if result.price.is_some() || result.unavailable {
        record(entry, result.price, now);
    }
}

async fn fetch_market<'a>(
    list: &Value,
    market: &'a str,
    now: i64,
    force: bool,
) -> (&'a str, HashMap<String, Observation>, bool) {
    let ids: Vec<_> = list
        .as_object()
        .unwrap()
        .iter()
        .filter(|(_, entry)| {
            let at = entry["regions"][market]["checked"]
                .as_i64()
                .unwrap_or_default();
            entry["archived"] != true && (force || at == 0 || !(0..SIX_HOURS).contains(&(now - at)))
        })
        .map(|(id, _)| id.clone())
        .collect();
    let mut found = HashMap::new();
    for batch in ids.chunks(products::BATCH) {
        let Ok(items) = products::load_market(batch, market).await else {
            continue;
        };
        for item in items {
            if let Some(id) = products::canonical_id(&item["productId"])
                && batch.iter().any(|requested| requested == id.as_ref())
            {
                let result = observe(&item, now);
                if result.price.is_some() || result.unavailable || result.pass.is_some() {
                    found.insert(id.into_owned(), result);
                }
            }
        }
    }
    let complete =
        found.len() == ids.len() && found.values().all(|r| r.price.is_some() || r.unavailable);
    (market, found, complete)
}

pub(crate) async fn refresh(token: u32, force: bool) -> Result<bool, String> {
    let Some((list, markets)) = library::read(|index| {
        let settings = &index.meta["settings"];
        (settings["online"] == true).then(|| (index.wishlist.clone(), settings["markets"].clone()))
    })
    .flatten() else {
        return Ok(true);
    };
    let now = unix_ms() as i64;
    let prices = cancellable(token, async {
        let loads = money::items(&markets)
            .iter()
            .filter_map(Value::as_str)
            .map(|m| fetch_market(&list, m, now, force));
        Ok(stream::iter(loads).buffered(3).collect::<Vec<_>>().await)
    })
    .await?;
    let complete = prices.iter().all(|(_, _, ok)| *ok);
    if prices.iter().all(|(_, found, _)| found.is_empty()) {
        return Ok(complete);
    }
    let write = library::lock().await;
    if library::read(|index| {
        Arc::ptr_eq(&index.wishlist, &list)
            && index.meta["settings"]["online"] == true
            && index.meta["settings"]["markets"] == markets
    }) != Some(true)
    {
        return Ok(true);
    }
    let mut next = list.as_ref().clone();
    for (market, found, _) in prices {
        for (id, result) in found {
            update(history(&mut next[&id], market), result, now);
        }
    }
    let mut change = Patch::default();
    change.meta.insert("wishlist".into(), next);
    library::apply(write, change).await?;
    Ok(complete)
}

#[cfg(test)]
#[path = "../tests/unit/wishlist.rs"]
mod tests;
