use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value, json};

use crate::auth::text;

#[derive(Default, Debug)]
pub(crate) struct Inventory {
    pub(crate) games: Vec<Value>,
    pub(crate) orders: Vec<Value>,
    pub(crate) extras: Vec<Value>,
    pub(crate) unknown: HashSet<String>,
    pub(crate) time_unavailable: bool,
    pub(crate) extras_unavailable: bool,
    pub(crate) editions: ProductLinks,
}

fn sku_ids(grant: Option<&Value>) -> Option<&Vec<Value>> {
    grant?["skuIds"].as_array().filter(|ids| !ids.is_empty())
}

pub(crate) fn parts<'a>(
    product: &'a Value,
    grant: Option<&'a Value>,
) -> impl Iterator<Item = &'a str> {
    let skus = sku_ids(grant);
    product["bundles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(move |part| skus.is_none_or(|ids| ids.contains(&part["skuId"])))
        .filter_map(|part| part["id"].as_str())
}

fn strings(value: &Value) -> impl Iterator<Item = &str> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

pub(crate) fn supported_languages(product: &Value, ids: &Value) -> Value {
    if let Some(ids) = ids.as_array().filter(|ids| !ids.is_empty())
        && let Some(variants) = product["skuLanguages"]
            .as_object()
            .filter(|map| !map.is_empty())
    {
        let tags: BTreeSet<_> = ids
            .iter()
            .filter_map(Value::as_str)
            .filter_map(|id| variants.get(id))
            .flat_map(strings)
            .collect();
        return json!(tags);
    }
    product["supportedLanguages"].clone()
}

fn present(value: &Value) -> bool {
    match value {
        Value::String(value) => !value.trim().is_empty(),
        Value::Array(value) => !value.is_empty(),
        _ => false,
    }
}

pub(crate) fn metadata(source: &Value) -> impl Iterator<Item = (&'static str, &Value)> {
    [
        "genres",
        "developer",
        "publisher",
        "releaseDate",
        "supportedLanguages",
    ]
    .into_iter()
    .map(move |key| (key, &source[key]))
    .filter(|(_, value)| present(value))
}

pub(crate) fn copy_metadata(target: &mut Value, source: &Value) {
    for (key, value) in metadata(source) {
        if !present(&target[key]) {
            target[key] = value.clone();
        }
    }
}

pub(crate) fn retain_catalog_names(catalog: &mut Map<String, Value>, snapshot: &Value) {
    let hidden = snapshot["hidden"]
        .as_object()
        .into_iter()
        .flat_map(|entries| entries.values())
        .map(|entry| &entry["game"]);
    for entry in snapshot["games"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(hidden)
        .chain(snapshot["extras"].as_array().into_iter().flatten())
    {
        if let Some(id) = text(&entry["productId"])
            && let Some(name) = text(&entry["name"]).filter(|name| *name != id)
            && let Some(product) = catalog.get_mut(id)
            && text(&product["name"]).is_none()
        {
            product["name"] = json!(name);
        }
    }
}

fn store_game(id: &str, product: &Value, grant: &Value, gold: bool) -> Value {
    let mut game = json!({
        "id": format!("p:{id}"), "productId": id, "name": text(&product["name"]).unwrap_or(id),
        "source":"xbox", "type":"Game", "owned": !gold,
        "img": product["img"], "acquired": grant["acquired"], "devices": product["devices"],
        "supportedLanguages": product["supportedLanguages"],
    });
    copy_metadata(&mut game, product);
    if gold {
        game["subscription"] = json!("GamesWithGold");
    }
    game
}

// One explicit Store edge per endpoint. A second edition, chain or cycle is ambiguous.
#[derive(Default, Debug)]
pub(crate) struct ProductLinks(HashSet<(String, String)>);

impl ProductLinks {
    pub(crate) fn link(&mut self, from: &str, to: &str) {
        self.0.insert((from.to_owned(), to.to_owned()));
    }

    pub(crate) fn titles<'a>(games: impl Iterator<Item = &'a Value>) -> Self {
        let mut links = Self::default();
        for game in games {
            if game["source"] == "xbox"
                && let Some(id) = game["id"].as_str().filter(|id| id.starts_with("p:"))
                && game["baseProductIds"]
                    .as_array()
                    .is_none_or(|ids| ids.len() <= 1)
                && let Some(title) = text(&game["titleId"])
            {
                links.0.insert((format!("t:{title}"), id.to_owned()));
            }
        }
        links
    }

    pub(crate) fn include_editions<'a>(&mut self, games: impl Iterator<Item = &'a Value>) {
        for game in games {
            let Some(id) = store_id(game) else { continue };
            match game["baseProductIds"].as_array().map(Vec::as_slice) {
                Some([base]) => {
                    if let Some(base) = text(base) {
                        self.0.insert((id.to_owned(), format!("p:{base}")));
                    }
                }
                // A multi-game pack cannot itself be a base for a personal-data move.
                Some([_, _, ..]) => self.link(id, id),
                _ => {}
            }
        }
    }

    pub(crate) fn unique(&self) -> impl Iterator<Item = (&str, &str)> {
        let mut counts = HashMap::new();
        for (edition, base) in &self.0 {
            *counts.entry(edition).or_insert(0) += 1;
            *counts.entry(base).or_insert(0) += 1;
        }
        self.0
            .iter()
            .filter(move |(edition, base)| counts[edition] == 1 && counts[base] == 1)
            .map(|(edition, base)| (edition.as_str(), base.as_str()))
    }

    pub(crate) fn moves<'a>(
        &'a self,
        current: &HashSet<&str>,
    ) -> impl Iterator<Item = (&'a str, &'a str)> {
        self.unique().filter_map(
            move |(a, b)| match (current.contains(a), current.contains(b)) {
                (true, false) => Some((b, a)),
                (false, true) => Some((a, b)),
                _ => None,
            },
        )
    }
}

fn store_id(game: &Value) -> Option<&str> {
    let id = game["id"].as_str()?;
    let product = id.strip_prefix("p:")?;
    (game["source"] == "xbox" && !product.is_empty() && game["productId"] == product).then_some(id)
}

pub(crate) fn permanent_game(game: &Value) -> bool {
    game["source"] == "xbox" && game["owned"] == true && game["subscription"].is_null()
}

pub(crate) fn licence_products(game: &Value) -> impl Iterator<Item = &Value> {
    std::iter::once(&game["productId"]).chain(crate::money::items(&game["baseProductIds"]))
}

pub(crate) fn library_games(data: &Value) -> impl Iterator<Item = &Value> {
    data["games"].as_array().into_iter().flatten().chain(
        data["hidden"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(_, entry)| &entry["game"]),
    )
}

pub(crate) fn deduplicate(games: &mut Vec<Value>) -> ProductLinks {
    let mut editions = ProductLinks::default();
    editions.include_editions(games.iter());
    if editions.0.is_empty() {
        return editions;
    }
    let products: HashMap<_, _> = games
        .iter()
        .enumerate()
        .filter_map(|(i, game)| Some((store_id(game)?, i)))
        .collect();
    let mut skip = HashSet::new();
    for &i in products.values() {
        if let Some(bases) = games[i]["baseProductIds"].as_array()
            && bases.len() > 1
            && bases.iter().all(|base| {
                base.as_str()
                    .is_some_and(|id| products.contains_key(format!("p:{id}").as_str()))
            })
        {
            skip.insert(i);
        }
    }
    let pairs: Vec<_> = editions
        .unique()
        .filter_map(|(edition, base)| Some((*products.get(edition)?, *products.get(base)?)))
        .collect();
    for (i, j) in pairs {
        // A temporary edition must not displace a permanently owned base game.
        let (keep, remove) = if games[i]["owned"] == false && games[j]["owned"] == true {
            (j, i)
        } else {
            (i, j)
        };
        let [target, source] = games.get_disjoint_mut([keep, remove]).unwrap();
        copy_metadata(target, source);
        if source["played"] == true && target["played"] != true {
            for key in [
                "titleId",
                "played",
                "lastPlayed",
                "minutes",
                "ach",
                "progress",
                "gamePass",
            ] {
                if let Some(value) = source.get(key) {
                    target[key] = value.clone();
                }
            }
        }
        skip.insert(remove);
    }
    for i in skip {
        games[i] = Value::Null;
    }
    games.retain(|game| !game.is_null());
    editions
}

pub(crate) fn inventory(
    grants: &Map<String, Value>,
    catalog: &Map<String, Value>,
) -> Result<Inventory, String> {
    let mut inventory = Inventory::default();
    let mut extras = Map::new();
    let mut games = Map::new();
    for (id, grant) in grants {
        let gold = grant["gold"] == true;
        let mut stack = vec![id.as_str()];
        let mut seen = HashSet::new();
        let mut bases = Vec::new();
        let mut game_devices = BTreeSet::new();
        let mut bound_skus = Vec::new();
        let mut missing_part = false;
        while let Some(key) = stack.pop() {
            if !seen.insert(key) || key.starts_with("CFQ7TTC0") {
                continue;
            }
            let Some(entry) = catalog.get(key) else {
                inventory.unknown.insert(key.to_owned());
                missing_part = true;
                continue;
            };
            let entitlement = grants.get(key);
            let kind = entry["kind"]
                .as_str()
                .or_else(|| entitlement?["kind"].as_str())
                .ok_or("sync.incomplete")?;
            if entry["demo"] == true || !matches!(kind, "Game" | "Durable" | "Consumable") {
                continue;
            }
            // A separately owned SKU of a child does not restrict the edition's contents.
            let direct = (key == id).then_some(grant);
            let mut platforms = BTreeSet::new();
            if let Some(ids) = sku_ids(direct) {
                for sku in ids {
                    let sku = sku.as_str().ok_or("sync.incomplete")?;
                    if let Some(variants) = entry["skuDevices"].as_object() {
                        let variant = variants.get(sku).ok_or("sync.incomplete")?;
                        if variant.is_null() {
                            continue;
                        }
                        platforms.extend(strings(variant));
                    } else {
                        platforms.extend(strings(&entry["devices"]));
                    }
                    bound_skus.push(sku);
                }
                if bound_skus.is_empty() {
                    continue;
                }
            } else {
                platforms.extend(strings(&entry["devices"]));
            }
            stack.extend(parts(entry, direct));
            if let Some(parent) = entry["parent"].as_str() {
                if extras
                    .get(key)
                    .is_none_or(|existing| existing["owned"] != true)
                {
                    let mut extra = json!({
                        "productId": key, "name": text(&entry["name"]).unwrap_or(key),
                        "parentProductId": parent, "owned": !gold,
                        "consumable": kind == "Consumable", "devices": platforms,
                    });
                    copy_metadata(&mut extra, entry);
                    if gold {
                        extra["subscription"] = json!("GamesWithGold");
                    }
                    extras.insert(key.to_owned(), extra);
                }
            } else if kind == "Game"
                && (entry["bundles"].as_array().is_none_or(Vec::is_empty) || !platforms.is_empty())
            {
                bases.push(key);
                game_devices.extend(platforms);
            }
        }
        if bases.is_empty() || grant["kind"] != "Game" {
            if missing_part {
                inventory.unknown.insert(id.clone());
            }
            continue;
        }
        let product = &catalog[id];
        if !product["parent"].is_null() {
            continue;
        }
        bases.retain(|base| *base != id);
        if bases.len() > 1 {
            // A multi-game SKU grants its constituent games even without individual grants.
            for base in bases {
                if let Some(game) = games.get_mut(base) {
                    if !gold {
                        game["owned"] = json!(true);
                        game.as_object_mut().unwrap().remove("subscription");
                    }
                    continue;
                }
                games.insert(
                    base.to_owned(),
                    store_game(base, &catalog[base], grant, gold),
                );
            }
            continue;
        }
        let gold = gold
            && games
                .get(id)
                .is_none_or(|existing| existing["owned"] != true);
        let mut game = store_game(id, product, grant, gold);
        if !bound_skus.is_empty() {
            game["skuIds"] = json!(bound_skus);
            game["supportedLanguages"] = supported_languages(product, &game["skuIds"]);
        }
        if let Some(base) = bases.first().and_then(|base| catalog.get(*base)) {
            copy_metadata(&mut game, base);
        }
        game["devices"] = json!(game_devices);
        if (grant["xbox360"] == true && !game_devices.contains("XboxOriginal"))
            || product["devices"] == json!(["Xbox360"])
        {
            game["devices"] = json!(["Xbox360"]);
        }
        if !bases.is_empty() {
            game["baseProductIds"] = json!(bases);
        }
        games.insert(id.clone(), game);
    }
    inventory.games = games.into_values().collect();
    inventory.editions = deduplicate(&mut inventory.games);
    inventory.extras = extras.into_iter().map(|(_, extra)| extra).collect();
    Ok(inventory)
}

pub(crate) fn filter_consumables(inventory: &mut Inventory) {
    inventory.extras.retain_mut(|extra| {
        let consumable =
            extra.as_object_mut().unwrap().remove("consumable") == Some(Value::Bool(true));
        !consumable || extra["igdbId"].is_number()
    });
}

#[cfg(test)]
#[path = "../tests/unit/merge.rs"]
mod tests;
