use crate::truthy;
use std::collections::HashMap;

use nsh_core::prelude::global;
use serde_json::{Map, Value, json};

use crate::{library, sync, xbox};

#[derive(Clone, Default)]
struct Generation(u64);

pub(crate) fn cancel() {
    global::<Generation>().update(|generation| generation.0 = generation.0.wrapping_add(1));
}

fn current(generation: u64) -> bool {
    global::<Generation>().with(|state| state.0 == generation)
}

#[derive(Clone)]
struct Target {
    id: String,
    product: Option<String>,
    title: Option<String>,
    cached: Value,
}

fn cached(game: &Value, lang: &str) -> Value {
    game.get("localized")
        .and_then(|localized| localized.get(lang))
        .cloned()
        .unwrap_or(Value::Null)
}

fn targets(snapshot: &Value, lang: &str, force: bool) -> (Vec<Target>, Vec<Target>) {
    let mut products = Vec::new();
    let mut history = Vec::new();
    for game in snapshot["games"].as_array().into_iter().flatten() {
        if game["source"] != "xbox" || (!force && truthy(&cached(game, lang))) {
            continue;
        }
        let Some(id) = game["id"].as_str().filter(|id| !id.is_empty()) else {
            continue;
        };
        let product = game["productId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        let title = game["titleId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        let target = Target {
            id: id.to_owned(),
            product,
            title,
            cached: cached(game, lang),
        };
        if target.product.is_some() {
            products.push(target);
        } else if target.title.is_some() {
            history.push(target);
        }
    }
    (products, history)
}

fn merge(
    snapshot: &Value,
    lang: &str,
    targets: &[Target],
    entries: &HashMap<String, Value>,
) -> Option<Vec<Value>> {
    let mut games = snapshot["games"].as_array()?.clone();
    let wanted: HashMap<_, _> = targets
        .iter()
        .map(|target| (target.id.as_str(), target))
        .collect();
    let mut changed = false;
    for game in &mut games {
        let Some(id) = game["id"].as_str() else {
            continue;
        };
        let Some(target) = wanted.get(id) else {
            continue;
        };
        if game["source"] != "xbox" || cached(game, lang) != target.cached {
            continue;
        }
        let product = game["productId"].as_str().filter(|id| !id.is_empty());
        let title = game["titleId"].as_str().filter(|id| !id.is_empty());
        if product != target.product.as_deref()
            || (target.product.is_none() && title != target.title.as_deref())
        {
            continue;
        }
        let Some(entry) = entries.get(id) else {
            continue;
        };
        let mut translated = Map::new();
        for field in ["name", "img"] {
            if let Some(value) = entry[field].as_str().filter(|value| !value.is_empty())
                && game[field].as_str() != Some(value)
            {
                translated.insert(field.to_owned(), json!(value));
            }
        }
        if !game["localized"].is_object() {
            game["localized"] = json!({});
        }
        game["localized"][lang] = Value::Object(translated);
        changed = true;
    }
    changed.then_some(games)
}

fn commit(
    generation: u64,
    account: &Value,
    lang: &str,
    targets: &[Target],
    entries: &HashMap<String, Value>,
) -> Result<(), String> {
    if !current(generation) {
        return Ok(());
    }
    let snapshot = library::snapshot();
    if &snapshot["account"]["xuid"] != account {
        return Ok(());
    }
    if let Some(games) = merge(&snapshot, lang, targets, entries)
        && current(generation)
    {
        library::patch(json!({"games": games}))?;
    }
    Ok(())
}

pub(crate) async fn run(lang: &str, force: bool) -> Result<String, String> {
    cancel();
    let generation = global::<Generation>().with(|state| state.0);
    let region = match lang {
        "en" => return Ok(String::new()),
        "tr" => "tr-TR",
        "zh-CN" => "zh-CN",
        _ => return Err("Invalid locale".to_owned()),
    };
    let snapshot = library::snapshot();
    let account = snapshot["account"]["xuid"].clone();
    let (products, history) = targets(&snapshot, lang, force);
    let mut warning = String::new();
    for batch in products.chunks(20) {
        if !current(generation) {
            return Ok(String::new());
        }
        let ids = batch
            .iter()
            .filter_map(|target| target.product.clone())
            .collect();
        let response = xbox::catalog(ids, region).await;
        if !current(generation) {
            return Ok(String::new());
        }
        let response = match response {
            Ok(response) if response.is_object() => response,
            _ => {
                warning = "sync.localeFailed".to_owned();
                break;
            }
        };
        let entries = batch
            .iter()
            .map(|target| {
                let product = target.product.as_deref().unwrap_or_default().to_uppercase();
                (
                    target.id.clone(),
                    response.get(&product).cloned().unwrap_or(Value::Null),
                )
            })
            .collect();
        commit(generation, &account, lang, batch, &entries)?;
    }
    if !history.is_empty() && current(generation) {
        let session = sync::silent_session().await;
        if !current(generation) {
            return Ok(String::new());
        }
        if let Ok(session) = &session
            && account.as_str() == Some(session.xuid.as_str())
        {
            let response = xbox::played(session, region).await;
            if !current(generation) {
                return Ok(String::new());
            }
            if let Ok(response) = response {
                if let Some(played) = response.as_array() {
                    let by_id: HashMap<_, _> = played
                        .iter()
                        .filter_map(|game| Some((game["id"].as_str()?.to_owned(), game.clone())))
                        .collect();
                    let entries = history
                        .iter()
                        .map(|target| {
                            (
                                target.id.clone(),
                                target
                                    .title
                                    .as_ref()
                                    .and_then(|id| by_id.get(id))
                                    .cloned()
                                    .unwrap_or(Value::Null),
                            )
                        })
                        .collect();
                    commit(generation, &account, lang, &history, &entries)?;
                } else {
                    warning = "sync.localeFailed".to_owned();
                }
            } else {
                warning = "sync.localeFailed".to_owned();
            }
        } else if warning.is_empty() {
            warning = match session {
                Err(reason) if reason != "auth.expired" => "sync.localeFailed",
                _ => "sync.signInForTitles",
            }
            .to_owned();
        }
    }
    if current(generation) {
        Ok(warning)
    } else {
        Ok(String::new())
    }
}

#[cfg(test)]
#[path = "../tests/unit/localize.rs"]
mod tests;
