use std::collections::HashSet;

use nsh_core::prelude::HttpRequest;
use serde_json::{Map, Value, json};

use crate::{
    auth::Session,
    http, truthy,
    urls::{COLLECTIONS_QUERY, DISPLAY_CATALOG, PLAY, PLAY_REFERER, TITLEHUB, USERSTATS_BATCH},
};

const MARKET: &str = "US";

fn site(request: HttpRequest) -> HttpRequest {
    request
        .header("Origin", PLAY)
        .header("Referer", PLAY_REFERER)
}

fn live(request: HttpRequest, authorization: &str) -> HttpRequest {
    site(request)
        .header("Authorization", authorization)
        .header("x-xbl-contract-version", "2")
        .header("Accept", "application/json")
}

async fn xbox_json(request: HttpRequest) -> Result<Value, String> {
    match http::json(request).await {
        Err(reason) if !reason.starts_with("HTTP ") => Err("auth.offline".into()),
        result => result,
    }
}

fn string(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| value.to_string())
}

fn number(value: &Value) -> Value {
    let parsed = value
        .as_f64()
        .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        .unwrap_or(0.0);
    if !parsed.is_finite() {
        json!(0)
    } else if parsed.fract() == 0.0 && parsed >= i64::MIN as f64 && parsed < i64::MAX as f64 {
        json!(parsed as i64)
    } else {
        json!(parsed)
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn first<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .filter_map(|key| value.get(*key))
        .find(|value| truthy(value))
}

fn parse_titles(response: &Value) -> Result<Value, String> {
    let titles = response
        .get("titles")
        .or_else(|| {
            response
                .get("content")
                .and_then(|content| content.get("titles"))
        })
        .or_else(|| response.is_array().then_some(response))
        .and_then(Value::as_array)
        .ok_or("Xbox title history is missing titles")?;
    Ok(Value::Array(titles.iter().filter_map(|title| {
        let name = title.get("name").filter(|value| truthy(value))?;
        let achievement = title.get("achievement").filter(|value| truthy(value));
        Some(json!({
            "id": string(first(title, &["titleId", "modernTitleId", "pfn", "name"]).unwrap_or(name)),
            "name": name,
            "type": first(title, &["type"]),
            "devices": title.get("devices").and_then(Value::as_array).cloned().unwrap_or_default(),
            "img": first(title, &["displayImage"]),
            "lastPlayed": title.get("titleHistory").and_then(|history| first(history, &["lastTimePlayed"])),
            "gamePass": title.get("gamePass").and_then(|pass| pass.get("isGamePass")).is_some_and(truthy),
            "progress": achievement.and_then(|ach| ach.get("progressPercentage")),
            "ach": achievement.map(|ach| json!({
                "cur": number(&ach["currentAchievements"]),
                "total": number(&ach["totalAchievements"]),
                "gs": number(&ach["currentGamerscore"]),
                "gsTotal": number(&ach["totalGamerscore"]),
            })),
        }))
    }).collect()))
}

fn parse_collection(items: &[Value]) -> Vec<Value> {
    let mut seen = HashSet::new();
    items
        .iter()
        .filter_map(|item| {
            if item["productKind"] != "Game"
                || item["status"] != "Active"
                || item["isTrial"] == true
                || item["skuType"] == "Trial"
            {
                return None;
            }
            let id = item
                .get("productId")
                .filter(|value| truthy(value))
                .map(string)?
                .to_uppercase();
            if id.starts_with("CFQ7TTC0") || !seen.insert(id.clone()) {
                return None;
            }
            Some(json!({
                "productId": id,
                "acquired": first(item, &["acquiredDate"]),
                "titleId": first(item, &["productTitleId"]).map(string),
            }))
        })
        .collect()
}

fn image(images: &Value) -> Option<String> {
    for (purpose, width) in [
        ("BoxArt", 0),
        ("Tile", 300),
        ("Tile", 0),
        ("Poster", 0),
        ("Logo", 0),
    ] {
        let candidate = array(images).iter().find(|image| {
            image["ImagePurpose"] == purpose
                && (width == 0 || image["Width"].as_i64() == Some(width))
        });
        if let Some(uri) = candidate
            .and_then(|image| image["Uri"].as_str())
            .filter(|uri| !uri.is_empty())
        {
            return Some(if uri.starts_with("//") {
                format!("https:{uri}")
            } else {
                uri.to_owned()
            });
        }
    }
    None
}

fn locale_parts(locale: &str) -> Option<(String, String)> {
    let parts: Vec<_> = locale.split('-').collect();
    let language = parts.first()?.to_ascii_lowercase();
    if !(2..=8).contains(&language.len())
        || !language.bytes().all(|byte| byte.is_ascii_alphabetic())
        || parts.iter().skip(1).any(|part| {
            part.is_empty()
                || part.len() > 8
                || !part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
    {
        return None;
    }
    let explicit = parts
        .iter()
        .skip(1)
        .find(|part| part.len() == 4 && part.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .map(|part| part.to_ascii_lowercase());
    let region = parts
        .iter()
        .skip(1)
        .find(|part| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .map(|part| part.to_ascii_lowercase());
    // shortcut: likely scripts cover common Xbox locales, use CLDR data for complete BCP 47 matching.
    let script = explicit.unwrap_or_else(|| {
        match language.as_str() {
            "zh" if matches!(region.as_deref(), Some("tw" | "hk" | "mo")) => "hant",
            "zh" => "hans",
            "ja" => "jpan",
            "ko" => "kore",
            "ru" | "uk" | "bg" | "be" | "mk" | "sr" | "kk" | "ky" => "cyrl",
            "ar" | "fa" | "ur" | "ps" => "arab",
            "el" => "grek",
            "he" => "hebr",
            "th" => "thai",
            "hi" | "mr" | "ne" => "deva",
            "bn" => "beng",
            "ta" => "taml",
            "te" => "telu",
            _ => "latn",
        }
        .to_owned()
    });
    Some((language, script))
}

fn has_script(value: &str, script: &str) -> bool {
    value.chars().any(|character| {
        let value = character as u32;
        let han = (0x3400..=0x9fff).contains(&value)
            || (0xf900..=0xfaff).contains(&value)
            || (0x20000..=0x323af).contains(&value);
        match script {
            "hans" | "hant" | "hani" => han,
            "jpan" => {
                han || (0x3040..=0x30ff).contains(&value) || (0xff65..=0xff9f).contains(&value)
            }
            "kore" => {
                (0x1100..=0x11ff).contains(&value)
                    || (0x3130..=0x318f).contains(&value)
                    || (0xac00..=0xd7af).contains(&value)
            }
            "cyrl" => {
                (0x0400..=0x052f).contains(&value)
                    || (0x2de0..=0x2dff).contains(&value)
                    || (0xa640..=0xa69f).contains(&value)
            }
            "arab" => {
                (0x0600..=0x06ff).contains(&value)
                    || (0x0750..=0x077f).contains(&value)
                    || (0x08a0..=0x08ff).contains(&value)
            }
            "grek" => (0x0370..=0x03ff).contains(&value) || (0x1f00..=0x1fff).contains(&value),
            "hebr" => (0x0590..=0x05ff).contains(&value),
            "thai" => (0x0e00..=0x0e7f).contains(&value),
            "deva" => (0x0900..=0x097f).contains(&value),
            "beng" => (0x0980..=0x09ff).contains(&value),
            "taml" => (0x0b80..=0x0bff).contains(&value),
            "telu" => (0x0c00..=0x0c7f).contains(&value),
            _ => false,
        }
    })
}

fn parse_catalog(products: &[Value], locale: &str) -> Result<Map<String, Value>, String> {
    let target = locale_parts(locale).ok_or("Invalid catalog locale")?;
    let mut results = Map::new();
    for product in products {
        let Some(id) = product
            .get("ProductId")
            .filter(|value| truthy(value))
            .map(string)
        else {
            continue;
        };
        let props = array(&product["LocalizedProperties"]);
        let localized = props
            .iter()
            .find(|property| {
                property["Language"]
                    .as_str()
                    .is_some_and(|language| language.eq_ignore_ascii_case(locale))
            })
            .or_else(|| {
                props.iter().find(|property| {
                    property["Language"]
                        .as_str()
                        .and_then(locale_parts)
                        .as_ref()
                        == Some(&target)
                })
            });
        let fallback = Value::Null;
        let property = localized
            .or_else(|| {
                props.iter().find(|property| {
                    !truthy(&property["Language"]) || property["Language"] == "neutral"
                })
            })
            .unwrap_or(&fallback);
        let mut name = first(property, &["ProductTitle"])
            .cloned()
            .unwrap_or(Value::Null);
        if localized.is_some()
            && target.1 != "latn"
            && !has_script(name.as_str().unwrap_or(""), &target.1)
            && let Some(short) = property["ShortTitle"]
                .as_str()
                .filter(|short| has_script(short, &target.1))
        {
            name = json!(short.trim());
        }
        let alternate = array(&product["AlternateIds"])
            .iter()
            .find(|alternate| alternate["IdType"] == "XboxTitleId");
        results.insert(
            id.to_uppercase(),
            json!({
                "name": name,
                "titleId": alternate.and_then(|alternate| alternate.get("Value")).map(string),
                "img": image(&property["Images"]),
                "kind": first(product, &["ProductKind", "ProductType"]),
            }),
        );
    }
    Ok(results)
}

fn check_xuid(session: &Session) -> Result<(), String> {
    if session.xuid.is_empty() || !session.xuid.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("Invalid Xbox user ID".to_owned());
    }
    Ok(())
}

pub(crate) async fn played(session: &Session, locale: &str) -> Result<Value, String> {
    check_xuid(session)?;
    locale_parts(locale).ok_or("Invalid Xbox locale")?;
    let url = format!(
        "{TITLEHUB}/users/xuid({})/titles/titleHistory/decoration/achievement,image,gamepass?maxItems=10000",
        session.xuid
    );
    let request = live(HttpRequest::get(url), &session.xbl).header("Accept-Language", locale);
    parse_titles(&xbox_json(request).await?)
}

pub(crate) async fn playtime(session: &Session, ids: Vec<String>) -> Result<Value, String> {
    check_xuid(session)?;
    let mut seen = HashSet::new();
    let ids: Vec<_> = ids
        .into_iter()
        .filter(|id| {
            !id.is_empty()
                && id.bytes().all(|byte| byte.is_ascii_digit())
                && seen.insert(id.clone())
        })
        .collect();
    let mut result = Map::new();
    for chunk in ids.chunks(100) {
        let stats: Vec<_> = chunk
            .iter()
            .map(|id| json!({"name": "MinutesPlayed", "titleid": id}))
            .collect();
        let body = json!({"arrangebyfield": "xuid", "xuids": [&session.xuid], "stats": stats});
        let request = live(
            HttpRequest::post(USERSTATS_BATCH, body.to_string().into_bytes()),
            &session.xbl,
        )
        .header("Content-Type", "application/json");
        let response = xbox_json(request).await?;
        let collections = response
            .get("statlistscollection")
            .and_then(Value::as_array)
            .ok_or("Xbox playtime response is missing statistics")?;
        for collection in collections {
            for stat in array(&collection["stats"]) {
                let Some(id) = stat
                    .get("titleid")
                    .filter(|value| truthy(value))
                    .map(string)
                else {
                    continue;
                };
                let minutes = number(&stat["value"]);
                if minutes.as_f64().is_some_and(|value| value > 0.0) {
                    result.insert(id, minutes);
                }
            }
        }
    }
    Ok(Value::Object(result))
}

pub(crate) async fn catalog(ids: Vec<String>, locale: &str) -> Result<Value, String> {
    locale_parts(locale).ok_or("Invalid catalog locale")?;
    let languages = if locale.eq_ignore_ascii_case("en-US") {
        "en-us,neutral".to_owned()
    } else {
        format!("{},en-us,neutral", locale.to_ascii_lowercase())
    };
    let mut result = Map::new();
    for chunk in ids.chunks(20) {
        let ids = chunk
            .iter()
            .map(|id| http::encode(id))
            .collect::<Vec<_>>()
            .join(",");
        let url = format!(
            "{DISPLAY_CATALOG}/products?bigIds={ids}&market={MARKET}&languages={languages}"
        );
        let response = xbox_json(site(
            HttpRequest::get(url).header("Accept", "application/json"),
        ))
        .await?;
        let products = response
            .get("Products")
            .and_then(Value::as_array)
            .ok_or("Xbox catalog response is missing products")?;
        result.extend(parse_catalog(products, locale)?);
    }
    Ok(Value::Object(result))
}

pub(crate) async fn owned(session: &Session) -> Result<Value, String> {
    let authorization = session.mp.as_ref().map_err(Clone::clone)?;
    check_xuid(session)?;
    let mut body = json!({
        "maxPageSize": 1000, "excludeDuplicates": true, "market": MARKET, "validityType": "All",
        "beneficiaries": [{"identityType": "xuid", "identityValue": session.xuid, "localTicketReference": "xbox-metacritic"}],
    });
    let mut items = Vec::new();
    for page in 0..30 {
        let request = live(
            HttpRequest::post(COLLECTIONS_QUERY, body.to_string().into_bytes()),
            authorization,
        )
        .header("Content-Type", "application/json");
        let response = xbox_json(request).await?;
        let page_items = response
            .get("items")
            .and_then(Value::as_array)
            .ok_or("Xbox collection response is missing items")?;
        items.extend(page_items.iter().cloned());
        let continuation = response
            .get("continuationToken")
            .filter(|value| truthy(value));
        if continuation.is_none() {
            break;
        }
        if page == 29 {
            return Err("Xbox collection exceeded the 30-page limit".to_owned());
        }
        body["continuationToken"] = continuation.cloned().unwrap_or(Value::Null);
    }
    // A valid Store ticket can still yield an empty, app-scoped collection.
    if items.is_empty() {
        return Err("sync.purchasesEmpty".into());
    }
    let mut entries = parse_collection(&items);
    if entries.is_empty() {
        return Ok(Value::Array(entries));
    }
    let ids = entries
        .iter()
        .filter_map(|entry| entry["productId"].as_str().map(str::to_owned))
        .collect();
    let catalog = catalog(ids, "en-US").await?;
    entries.retain_mut(|entry| {
        let Some(details) = entry["productId"].as_str().and_then(|id| catalog.get(id)) else {
            return false;
        };
        entry["name"] = details["name"].clone();
        if truthy(&details["titleId"]) {
            entry["titleId"] = details["titleId"].clone();
        }
        entry["img"] = details["img"].clone();
        truthy(&entry["name"])
    });
    // Missing catalog metadata must not clear a previously synced collection.
    if entries.is_empty() {
        return Err("Microsoft Store · DisplayCatalog".into());
    }
    Ok(Value::Array(entries))
}

#[cfg(test)]
#[path = "../tests/unit/xbox.rs"]
mod tests;
