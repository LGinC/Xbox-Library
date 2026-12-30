use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::{http, library, localize, media, products::valid_id, urls::DISPLAY_CATALOG};

const LIMIT: usize = 8;

#[derive(JsObject)]
pub struct StoreSuggestion {
    id: String,
    title: String,
    image: Option<String>,
    platform: String,
}

fn dependency(platform: &str) -> Option<&'static str> {
    match platform {
        "Xbox" => Some("Windows.Xbox"),
        "PC" => Some("Windows.Desktop"),
        _ => None,
    }
}

fn url(query: &str, lang: &str, platform: &str, market: &str) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 100 || query.chars().any(char::is_control) {
        return Err("Invalid search query".into());
    }
    let locale = localize::region(lang)?;
    crate::markets::locale(market).ok_or("Invalid market")?;
    let platform = dependency(platform).ok_or("Invalid platform")?;
    Ok(format!(
        "{DISPLAY_CATALOG}/productFamilies/autosuggest?languages={}&market={market}&platformdependencyname={platform}&productFamilyNames=Games&query={}&topProducts={LIMIT}",
        locale.to_ascii_lowercase(),
        http::encode(query)
    ))
}

fn title(value: &Value) -> Option<&str> {
    let name = value.as_str()?.trim();
    (!name.is_empty() && name.len() <= 1024 && !name.chars().any(char::is_control)).then_some(name)
}

fn image(value: &Value) -> Option<String> {
    let url = value.as_str()?;
    if url.len() > 4096 || url.chars().any(char::is_control) {
        return None;
    }
    media::image_url(url)
}

fn suggestions(data: &Value, platform: &str) -> Result<Vec<StoreSuggestion>, String> {
    let mut games = Vec::<StoreSuggestion>::new();
    for family in data["Results"].as_array().ok_or("Invalid suggestions")? {
        if family
            .get("ProductFamilyName")
            .is_some_and(|v| v != "Games")
        {
            continue;
        }
        for product in family["Products"].as_array().ok_or("Invalid suggestions")? {
            if product["Type"] != "Game" {
                continue;
            }
            let Some(id) = product["ProductId"].as_str().filter(|s| valid_id(s)) else {
                continue;
            };
            let Some(name) = title(&product["Title"]) else {
                continue;
            };
            if games.iter().any(|game| game.id.eq_ignore_ascii_case(id)) {
                continue;
            }
            games.push(StoreSuggestion {
                id: id.to_ascii_uppercase(),
                title: name.to_owned(),
                image: image(&product["Icon"]),
                platform: platform.to_owned(),
            });
            if games.len() == LIMIT {
                return Ok(games);
            }
        }
    }
    Ok(games)
}

// Revalidate the editable bridge payload; a suggestion is never proof of ownership.
pub(crate) fn manual_game(item: &Value) -> Option<Value> {
    let id = item["id"]
        .as_str()
        .filter(|id| valid_id(id))?
        .to_ascii_uppercase();
    let platform = item["platform"].as_str()?;
    dependency(platform)?;
    let mut game = json!({
        "id": format!("p:{id}"), "productId": id, "name": title(&item["title"])?,
        "devices": [platform], "type": "Game", "source": "manual", "owned": false,
    });
    if !item["image"].is_null() {
        game["img"] = Value::String(image(&item["image"])?);
    }
    Some(game)
}

/// Localized Microsoft Store search.
#[module]
pub struct Search;

#[module]
impl Search {
    /// Return distinct game editions for Xbox or PC, without granting ownership.
    pub async fn games(
        token: u32,
        query: String,
        platform: String,
    ) -> Result<Vec<StoreSuggestion>, String> {
        let context = || {
            library::read(|index| {
                (index.meta["settings"]["online"] != false).then(|| {
                    (
                        index.meta["account"]["xuid"].clone(),
                        index.meta["lang"].clone(),
                        index.meta["settings"]["markets"][0].clone(),
                    )
                })
            })
            .flatten()
        };
        let before = context().ok_or("auth.offline")?;
        let url = url(
            &query,
            before.1.as_str().ok_or("Invalid locale")?,
            &platform,
            before.2.as_str().ok_or("Invalid market")?,
        )?;
        let body = crate::gamepass::cancellable(token, http::public_text(&url, 256 * 1024)).await?;
        if context().as_ref() != Some(&before) {
            return Err("sync.stopped".into());
        }
        let data = serde_json::from_str(&body).map_err(|_| "Invalid suggestions")?;
        suggestions(&data, &platform)
    }
}

#[cfg(test)]
#[path = "../tests/unit/search.rs"]
mod tests;
