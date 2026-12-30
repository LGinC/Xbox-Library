use std::collections::HashMap;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use nsh_core::{prelude::*, time::unix_ms};
use serde_json::{Value, json};

use crate::{gamepass, library, orders, products};

const BROWSE: &str = "https://emerald.xboxservices.com/xboxcomfd/browse";
const INVALID: &str = "Invalid Store ranking";

async fn catalog(key: &str) -> Result<Vec<String>, String> {
    let id = match key {
        "console" => "f6f1f99f-9b49-4ccd-b3bf-4d9767a77f5e",
        "pc" => "609d944c-d395-4c0a-9ea4-e9f39b52c1ad",
        "recent" => "3fdd7f57-7092-4b65-bd40-5a9dac1b2b84",
        "popular" => "a884932a-f02b-40c8-a903-a008c23b1df1",
        "dayOne" => "4b59700c-801f-494a-a34c-842b8c98f154",
        "ea" => "1d33fbb9-b895-4732-a8ca-a55c8b99fa2c",
        "bethesda" => "79fe89cf-f6a3-48d4-af6c-de4482cf4a51",
        "riot" => "7008e21d-2b70-4fab-b6dc-a220ebae001f",
        "indie" => "1e2ce757-e84f-4d2c-9243-34b81912644a",
        "rpg" => "c621daed-3d22-4745-afc9-19ed77a2e9be",
        "strategy" => "7a3b01ac-93e4-4d52-81ad-980bc4cb4ff5",
        "family" => "0f0bccc0-cdc8-4e1a-bfca-4b7da5c6c418",
        "simulation" => "f0e9ffe0-176e-41af-be11-c40a05d26e2c",
        "sports" => "6661f37d-6159-4c9c-81d8-668af0a78b04",
        "cloud" => "29a81209-df6f-41fd-a528-2ae6b91f719c",
        _ => return Err("Unknown Game Pass catalog".into()),
    };
    let (platform, subscription) = match key {
        "console" | "cloud" => ("ConsoleGen8%3BConsoleGen9", "cfq7ttc0khs0"),
        _ => ("pc", "cfq7ttc0kgq8"),
    };
    gamepass::feed(id, platform, subscription)
        .await
        .ok_or_else(|| "Game Pass catalog unavailable".into())
}

#[derive(JsObject)]
pub struct CatalogOffer {
    id: String,
    title: String,
    platforms: Vec<String>,
    price: Option<products::StorePrice>,
    position: usize,
}

#[derive(JsObject)]
pub struct RankingPage {
    games: Vec<CatalogOffer>,
    next: String,
    count: usize,
    partial: bool,
}

fn summaries(items: &[Value]) -> HashMap<String, &Value> {
    items
        .iter()
        .filter_map(|item| {
            let id = item["productId"]
                .as_str()
                .filter(|id| products::valid_id(id))?;
            Some((id.to_ascii_uppercase(), item))
        })
        .collect()
}

pub(crate) fn platforms(item: &Value) -> Vec<String> {
    let devices = item["availableOn"].as_array();
    [
        ("XboxOne", "Xbox One"),
        ("XboxSeriesX", "Xbox Series X|S"),
        ("PC", "PC"),
        ("XCloud", "Xbox Cloud Gaming"),
    ]
    .into_iter()
    .filter(|(key, _)| devices.is_some_and(|list| list.iter().any(|v| v == *key)))
    .map(|(_, label)| label.to_owned())
    .collect()
}

fn offer(id: String, item: &Value, position: usize, now: i64) -> Option<CatalogOffer> {
    let title = gamepass::title(item["title"].as_str()?)?;
    Some(CatalogOffer {
        id,
        title: title.to_owned(),
        platforms: platforms(item),
        price: products::price(item, now),
        position,
    })
}

fn valid_cursor(value: &str) -> bool {
    value.len() <= 8192 && value.bytes().all(|b| b.is_ascii_graphic())
}

fn request(key: &str, cursor: &str, market: &str) -> Result<HttpRequest, String> {
    let locale = crate::markets::locale(market).ok_or(INVALID)?;
    let sort = match key {
        "deals" => "DiscountPercentage desc",
        "popular" => "MostPopular desc",
        "wishlisted" => "WishlistCountTotal desc",
        "newest" => "ReleaseDate desc",
        _ => return Err(INVALID.into()),
    };
    if !valid_cursor(cursor) {
        return Err(INVALID.into());
    }
    let mut filters = json!({"orderby":{"id":"orderby", "choices":[{"id":sort}]}});
    if key == "deals" {
        filters["Price"] = json!({"id":"Price","choices":[{"id":"OnSale"}]});
    }
    // Sorting the whole store by release date puts months of preorders first.
    let channel = if key == "newest" {
        "DynamicChannel.newgames"
    } else {
        ""
    };
    let body = json!({
        "Filters": STANDARD.encode(filters.to_string()), "ReturnFilters": false,
        "ChannelKeyToBeUsedInResponse": "LIST", "EncodedCT": cursor, "ChannelId": channel
    });
    Ok(HttpRequest::post(
        format!("{BROWSE}?locale={locale}"),
        body.to_string().into_bytes(),
    )
    .header("Content-Type", "application/json")
    .header("Accept", "application/json")
    .header("x-ms-api-version", "1.1")
    .header("MS-CV", "XboxLibrary.1.0"))
}

fn ranking(data: &Value, key: &str, cursor: &str, now: i64) -> Result<RankingPage, String> {
    let channel = &data["channels"]["LIST"];
    let list = channel["products"]
        .as_array()
        .filter(|rows| rows.len() <= products::BATCH)
        .ok_or(INVALID)?;
    let next = match &channel["encodedCT"] {
        Value::Null => "",
        Value::String(s) if valid_cursor(s) && (s.is_empty() || s != cursor) => s.as_str(),
        _ => return Err(INVALID.into()),
    };
    let mut items = summaries(data["productSummaries"].as_array().ok_or(INVALID)?);
    let mut partial = false;
    let mut games = Vec::new();
    // The channel (not productSummaries) defines the rank, including any missing editions.
    for (position, row) in list.iter().enumerate() {
        let id = row["productId"]
            .as_str()
            .filter(|id| products::valid_id(id))
            .ok_or(INVALID)?
            .to_ascii_uppercase();
        let Some(item) = items.remove(&id) else {
            partial = true;
            continue;
        };
        let Some(game) = offer(id, item, position, now) else {
            partial = true;
            continue;
        };
        if key == "deals" && game.price.as_ref().and_then(|p| p.discount).is_none() {
            continue;
        }
        if key == "newest" && products::utc_date(&item["releaseDate"]).is_none_or(|d| d > now) {
            continue;
        }
        games.push(game);
    }
    Ok(RankingPage {
        games,
        next: if list.is_empty() {
            String::new()
        } else {
            next.to_owned()
        },
        count: list.len(),
        partial,
    })
}

#[derive(JsObject)]
pub struct CatalogPayment {
    id: String,
    currency: String,
    paid_minor: i64,
}

/// Public US Game Pass catalogs and regional Store rankings.
#[module]
pub struct Discovery;

#[module]
impl Discovery {
    /// Only public product IDs, not subscription entitlements.
    pub async fn pass(token: u32, key: String) -> Result<Vec<String>, String> {
        gamepass::cancellable(token, catalog(&key)).await
    }

    /// Hydrate one visible page, never the entire membership list.
    pub async fn offers(
        token: u32,
        ids: Vec<String>,
        market: String,
    ) -> Result<Vec<CatalogOffer>, String> {
        gamepass::cancellable(token, async {
            let data = products::load_market(&ids, &market).await?;
            let mut items = summaries(&data);
            let now = unix_ms() as i64;
            Ok(ids
                .into_iter()
                .enumerate()
                .filter_map(|(position, id)| {
                    let id = id.to_ascii_uppercase();
                    let item = items.remove(&id)?;
                    offer(id, item, position, now)
                })
                .collect())
        })
        .await
    }

    /// Pass an empty cursor for the first page, then the preceding page's next cursor.
    pub async fn browse(
        token: u32,
        key: String,
        cursor: String,
        market: String,
    ) -> Result<RankingPage, String> {
        gamepass::cancellable(token, async {
            let (status, bytes) =
                crate::http::limited(request(&key, &cursor, &market)?, 12, 2_000_000).await?;
            if status != 200 {
                return Err("Store ranking unavailable".into());
            }
            let mut data: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
            for item in data["productSummaries"].as_array_mut().ok_or(INVALID)? {
                products::check_currency(item, &market);
            }
            ranking(&data, &key, &cursor, unix_ms() as i64)
        })
        .await
    }

    /// Look up unambiguous, non-refunded purchases without treating an order as a licence.
    pub async fn payments(revision: u32, ids: Vec<String>) -> Result<Vec<CatalogPayment>, String> {
        if ids.len() > products::BATCH || !ids.iter().all(|id| products::valid_id(id)) {
            return Err("Invalid product IDs".into());
        }
        library::read(|index| {
            if index.orders_revision != revision {
                return Vec::new();
            }
            ids.into_iter()
                .filter_map(|id| {
                    let game = json!({"productId":id});
                    let paid = orders::purchase(index, &game, "", true)?;
                    if paid.currency.len() != 3
                        || !paid.currency.bytes().all(|b| b.is_ascii_uppercase())
                    {
                        return None;
                    }
                    Some(CatalogPayment {
                        id,
                        currency: paid.currency,
                        paid_minor: paid.paid_minor,
                    })
                })
                .collect()
        })
        .ok_or_else(|| "storage.failed".into())
    }
}

#[cfg(test)]
#[path = "../tests/unit/discovery.rs"]
mod tests;
