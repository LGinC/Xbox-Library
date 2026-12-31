use crate::{backcompat, history, truthy};
use std::{cell::Cell, collections::HashMap};

use futures_channel::oneshot;
use futures_util::future::{Either, select};
use nsh_core::prelude::{Callback, global};
use serde_json::{Map, Value, json};

use crate::{
    database::Patch,
    index::GameIndex,
    library,
    sync::{SyncProgress, report},
    xbox,
};

#[derive(Default)]
struct Pending(Cell<Option<oneshot::Sender<()>>>);

pub(crate) fn cancel() {
    global::<Pending>().with(|pending| pending.0.take());
}

#[derive(Clone)]
struct Target {
    id: String,
    key: String,
    history: bool,
    cached: Value,
}

fn cached(game: &Value, lang: &str) -> Value {
    game.get("localized")
        .and_then(|localized| localized.get(lang))
        .cloned()
        .unwrap_or(Value::Null)
}

pub(crate) fn display_name<'a>(game: &'a Value, lang: &str) -> &'a str {
    let names = &game["localized"];
    if let Some(name) = crate::auth::text(&names[lang]["name"]) {
        if game["source"] != "xbox" || !xbox::garbled(name) {
            return name;
        }
        if let Some(target) = xbox::locale_parts(lang)
            && let Some(nearby) = xbox::nearby_locale(&target)
            && let Some(other) =
                crate::auth::text(&names[nearby]["name"]).filter(|s| !xbox::garbled(s))
        {
            return other;
        }
    }
    game["name"].as_str().unwrap_or_default()
}

fn targets(index: &GameIndex, lang: &str, force: bool) -> Vec<Target> {
    let mut products = Vec::new();
    let synced = index.meta["sync"]["libAt"].is_number();
    for record in index.records.iter() {
        let game = &record.game;
        if game["source"] != "xbox" {
            continue;
        }
        let Some(id) = game["id"].as_str().filter(|id| !id.is_empty()) else {
            continue;
        };
        let product = game["productId"].as_str().filter(|id| !id.is_empty());
        let cached = cached(game, lang);
        // Older synced libraries have no language list. An empty array records a completed lookup.
        let missing_languages =
            synced && product.is_some() && !game["supportedLanguages"].is_array();
        if lang == "en" && !missing_languages {
            continue;
        }
        if !force && !missing_languages && truthy(&cached) {
            let recheck = product.is_some()
                && cached["name"].as_str().is_some_and(|name| {
                    xbox::garbled(name)
                        || (cached["nameVerified"] != true && xbox::needs_title_check(name, lang))
                });
            if !recheck {
                continue;
            }
        }
        let Some(key) = product
            .map(str::to_owned)
            .or_else(|| history::title_id(&game["titleId"]))
        else {
            continue;
        };
        products.push(Target {
            id: id.to_owned(),
            key,
            history: product.is_none(),
            cached,
        });
    }
    products
}

fn translation(game: &Value, lang: &str, entry: &Value, history: bool) -> Map<String, Value> {
    let cached = &game["localized"][lang];
    let mut translated = Map::new();
    for field in ["name", "img"] {
        if let Some(value) =
            crate::auth::text(&entry[field]).or_else(|| crate::auth::text(&cached[field]))
            && game[field].as_str() != Some(value)
        {
            translated.insert(field.to_owned(), json!(value));
        }
    }
    // A verified name shouldn't be fetched again on every launch.
    if !history
        && translated
            .get("name")
            .and_then(Value::as_str)
            .is_some_and(|name| xbox::needs_title_check(name, lang))
        && (crate::auth::text(&entry["name"]).is_some() || cached["nameVerified"] == true)
    {
        translated.insert("nameVerified".into(), json!(true));
    }
    translated
}

pub(crate) fn refresh_game(game: &mut Value, lang: &str, entry: &Value) {
    if lang == "en" {
        for field in ["name", "img"] {
            if let Some(value) = crate::auth::text(&entry[field]) {
                game[field] = json!(value);
            }
        }
    } else {
        let translated = translation(game, lang, entry, false);
        if !game["localized"].is_object() {
            game["localized"] = json!({});
        }
        game["localized"][lang] = Value::Object(translated);
    }
    for (key, value) in crate::merge::metadata(entry) {
        game[key] = value.clone();
    }
}

fn merge(
    index: &GameIndex,
    lang: &str,
    targets: &[Target],
    entries: &HashMap<String, Value>,
) -> Patch {
    let mut patch = Patch::default();
    for target in targets {
        let id = &target.id;
        let Some((i, record)) = index.get(id) else {
            continue;
        };
        let game = &record.game;
        if game["source"] != "xbox" || cached(game, lang) != target.cached {
            continue;
        }
        let field = if target.history {
            "titleId"
        } else {
            "productId"
        };
        if game[field] != target.key {
            continue;
        }
        let Some(entry) = entries.get(id) else {
            continue;
        };
        let languages = (!target.history
            && !game["supportedLanguages"].is_array()
            && entry["supportedLanguages"].is_array())
        .then(|| crate::merge::supported_languages(entry, &game["skuIds"]));
        if lang == "en" {
            if let Some(tags) = languages {
                let mut game = game.clone();
                game["supportedLanguages"] = tags;
                patch.translations.insert(i, game);
            }
            continue;
        }
        let translated = translation(game, lang, entry, target.history);
        if languages.is_none() && target.cached.as_object() == Some(&translated) {
            continue;
        }
        let mut game = game.clone();
        if let Some(tags) = languages {
            game["supportedLanguages"] = tags;
        }
        if !game["localized"].is_object() {
            game["localized"] = json!({});
        }
        game["localized"][lang] = Value::Object(translated);
        patch.translations.insert(i, game);
    }
    patch
}

async fn commit(
    stop: &mut oneshot::Receiver<()>,
    account: &Value,
    lang: &str,
    targets: &[Target],
    entries: &HashMap<String, Value>,
) -> Result<(), String> {
    if let Either::Left(_) = select(&mut *stop, std::pin::pin!(library::after_scroll())).await {
        return Ok(());
    }
    let write = library::lock().await;
    if stop.try_recv().is_err() {
        return Ok(());
    }
    let patch = library::read(|index| {
        if &index.meta["account"]["xuid"] != account || index.meta["lang"] != lang {
            return Patch::default();
        }
        merge(index, lang, targets, entries)
    })
    .ok_or("storage.failed")?;
    library::apply(write, patch).await
}

pub(crate) fn region(lang: &str) -> Result<&'static str, String> {
    match lang {
        "ar" => Ok("ar-SA"),
        "de" => Ok("de-DE"),
        "en" => Ok("en-US"),
        "es" => Ok("es-ES"),
        "fr" => Ok("fr-FR"),
        "it" => Ok("it-IT"),
        "ja" => Ok("ja-JP"),
        "ko" => Ok("ko-KR"),
        "pt" => Ok("pt-BR"),
        "ru" => Ok("ru-RU"),
        "th" => Ok("th-TH"),
        "tr" => Ok("tr-TR"),
        "vi" => Ok("vi-VN"),
        "zh-CN" => Ok("zh-CN"),
        "zh-TW" => Ok("zh-TW"),
        _ => Err("Invalid locale".to_owned()),
    }
}

pub(crate) async fn run(
    lang: &str,
    force: bool,
    progress: &Callback<SyncProgress>,
) -> Result<String, String> {
    if !force && library::require_online().is_err() {
        return Ok(String::new());
    }
    let (tx, mut stop) = oneshot::channel();
    global::<Pending>().with(|pending| pending.0.set(Some(tx)));
    let region = region(lang)?;
    let (account, targets) = library::read(|index| {
        (
            index.meta["account"]["xuid"].clone(),
            targets(index, lang, force),
        )
    })
    .ok_or("storage.failed")?;
    let (history, products): (Vec<_>, Vec<_>) =
        targets.into_iter().partition(|target| target.history);
    let mut warning = String::new();
    let mut pending = HashMap::new();
    let mut start = 0;
    for (i, batch) in products.chunks(20).enumerate() {
        report(progress, "localizing", i * 20, products.len());
        let ids: Vec<_> = batch.iter().map(|target| target.key.clone()).collect();
        // Cancellation may drop a request, never a database write awaiting publication.
        let request = std::pin::pin!(xbox::catalog(&ids, region, None));
        let response = match select(&mut stop, request).await {
            Either::Left(_) => return Ok(String::new()),
            Either::Right((Ok(response), _)) => response,
            Either::Right((Err(_), _)) => {
                warning = "sync.localeFailed".to_owned();
                break;
            }
        };
        for target in batch {
            let product = response.get(&target.key.to_uppercase());
            pending.insert(target.id.clone(), product.cloned().unwrap_or(Value::Null));
        }
        // Group ten catalog pages into one transaction when scrolling is idle.
        if pending.len() >= 200 && library::scroll_delay().is_zero() {
            let end = i * 20 + batch.len();
            commit(&mut stop, &account, lang, &products[start..end], &pending).await?;
            pending.clear();
            start = end;
        }
    }
    if !pending.is_empty() {
        commit(&mut stop, &account, lang, &products[start..], &pending).await?;
    }
    if !history.is_empty()
        && let Some(xuid) = account.as_str()
        && let Some(ticket) = crate::sync::live_ticket(xuid)
    {
        let wanted: HashMap<_, _> = history
            .iter()
            .map(|target| (target.key.as_str(), &target.id))
            .collect();
        let mut entries = HashMap::new();
        let response = backcompat::titles(xuid, &ticket, region, |page, _| {
            for title in page["titles"].as_array().unwrap() {
                if let Some(key) = history::title_id(&title["titleId"])
                    .or_else(|| history::title_id(&title["modernTitleId"]))
                    && let Some(id) = wanted.get(key.as_str())
                {
                    entries.insert(
                        (*id).clone(),
                        json!({"name":title["name"], "img":title["displayImage"]}),
                    );
                }
            }
            Ok(())
        });
        let completed = match select(&mut stop, Box::pin(response)).await {
            Either::Left(_) => return Ok(String::new()),
            Either::Right((result, _)) => result.is_ok(),
        };
        if completed {
            commit(&mut stop, &account, lang, &history, &entries).await?;
        } else {
            warning = "sync.localeFailed".to_owned();
        }
    }
    Ok(warning)
}

#[cfg(test)]
#[path = "../tests/unit/localize.rs"]
mod tests;
