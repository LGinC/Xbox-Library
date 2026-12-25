use crate::{
    truthy,
    urls::{HLTB, HLTB_REFERER, HLTB_SEARCH, MC_API, MC_IMAGE},
};
use nsh_core::prelude::HttpRequest;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

const HLTB_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Clone)]
pub(crate) struct HltbAuth {
    token: String,
    hp_key: Option<String>,
    hp_val: Option<String>,
}

fn hltb_headers(request: HttpRequest) -> HttpRequest {
    request
        .header("Accept", "application/json")
        .header("Origin", HLTB)
        .header("Referer", HLTB_REFERER)
        .header("User-Agent", HLTB_UA)
}

fn text_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn parse_hltb_auth(data: &Value) -> Result<HltbAuth, String> {
    Ok(HltbAuth {
        token: text_field(data, "token")
            .ok_or_else(|| "HowLongToBeat session did not include a token".to_string())?,
        hp_key: text_field(data, "hpKey"),
        hp_val: text_field(data, "hpVal"),
    })
}

pub(crate) async fn search(query: &str) -> Result<Value, String> {
    let url = format!(
        "{MC_API}search/{}/web?mcoTypeId=13&offset=0&limit=20",
        crate::http::encode(query)
    );
    match crate::http::json(HttpRequest::get(url).header("Accept", "application/json")).await {
        Ok(data) => Ok(parse_search(&data)),
        Err(error) if error == "HTTP 404" => Ok(json!([])),
        Err(error) => Err(error),
    }
}

pub(crate) async fn detail(slug: &str) -> Result<Value, String> {
    let url = format!("{MC_API}games/{}/web", crate::http::encode(slug));
    match crate::http::json(HttpRequest::get(url).header("Accept", "application/json")).await {
        Ok(data) if data.is_null() => Ok(Value::Null),
        Ok(data) => Ok(parse_detail(&data)),
        Err(error) if error == "HTTP 404" => Ok(Value::Null),
        Err(error) => Err(error),
    }
}

pub(crate) async fn hltb_init() -> Result<HltbAuth, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let url = format!("{HLTB_SEARCH}/init?t={timestamp}");
    parse_hltb_auth(&crate::http::json(hltb_headers(HttpRequest::get(url))).await?)
}

pub(crate) async fn hltb_search(query: &str, auth: &HltbAuth) -> Result<Value, String> {
    let mut body = hltb_body(query);
    if let (Some(key), Some(value)) = (&auth.hp_key, &auth.hp_val) {
        body[key] = json!(value);
    }
    let mut request = hltb_headers(HttpRequest::post(HLTB_SEARCH, body.to_string()))
        .header("Content-Type", "application/json")
        .header("x-auth-token", &auth.token);
    if let (Some(key), Some(value)) = (&auth.hp_key, &auth.hp_val) {
        request = request.header("x-hp-key", key).header("x-hp-val", value);
    }
    Ok(parse_hltb(&crate::http::json(request).await?))
}

fn number(value: &Value) -> Option<f64> {
    let value = match value {
        Value::Null => 0.0,
        Value::Bool(value) => u8::from(*value) as f64,
        Value::Number(value) => value.as_f64()?,
        Value::String(value) if value.trim().is_empty() => 0.0,
        Value::String(value) => value.trim().parse().ok()?,
        _ => return None,
    };
    value.is_finite().then_some(value)
}

fn current_year() -> i32 {
    time::OffsetDateTime::now_utc().year()
}

pub(crate) fn year_of(values: &[&Value]) -> Option<i32> {
    fn word(byte: u8) -> bool {
        byte.is_ascii_alphanumeric() || byte == b'_'
    }
    let max = current_year() + 1;
    for value in values {
        if let Some(n) = value.as_f64() {
            if n.fract() == 0.0 && (1970..max).contains(&(n as i32)) {
                return Some(n as i32);
            }
            continue;
        }
        let text = match value {
            Value::Null => String::new(),
            Value::String(value) => value.clone(),
            _ => value.to_string(),
        };
        let bytes = text.as_bytes();
        for (index, digits) in bytes.windows(4).enumerate() {
            if (index > 0 && word(bytes[index - 1]))
                || (index + 4 < bytes.len() && word(bytes[index + 4]))
                || !digits.iter().all(u8::is_ascii_digit)
            {
                continue;
            }
            let year = digits
                .iter()
                .fold(0, |result, digit| result * 10 + i32::from(digit - b'0'));
            if (1970..=2099).contains(&year) {
                if year < max {
                    return Some(year);
                }
                break;
            }
        }
    }
    None
}

fn component<'a>(response: &'a Value, name: &str) -> Option<&'a Value> {
    response
        .get("components")?
        .as_array()?
        .iter()
        .find(|item| item.pointer("/meta/componentName").and_then(Value::as_str) == Some(name))
}

fn parse_search(response: &Value) -> Value {
    let items = component(response, "search")
        .and_then(|item| item.pointer("/data/items"))
        .and_then(Value::as_array);
    Value::Array(
        items
            .into_iter()
            .flatten()
            .map(|item| {
                let release_date = item
                    .get("releaseDate")
                    .filter(|value| truthy(value))
                    .or_else(|| item.get("premiereYear").filter(|value| truthy(value)))
                    .unwrap_or(&Value::Null);
                json!({
                    "title": item.get("title"),
                    "slug": item.get("slug"),
                    "typeId": item.get("typeId"),
                    "metascore": item.pointer("/criticScoreSummary/score"),
                    "releaseDate": release_date,
                    "year": year_of(&[&item["premiereYear"], &item["releaseDate"]]),
                })
            })
            .collect(),
    )
}

fn score(item: &Value) -> (Option<f64>, f64) {
    let score = item
        .get("score")
        .and_then(number)
        .filter(|score| *score != 0.0);
    let count = item.get("reviewCount").and_then(number).unwrap_or(0.0);
    (score, count)
}

fn parse_detail(response: &Value) -> Value {
    let product = component(response, "product")
        .and_then(|item| item.pointer("/data/item"))
        .unwrap_or(&Value::Null);
    let critic = component(response, "critic-score-summary")
        .and_then(|item| item.pointer("/data/item"))
        .unwrap_or(&Value::Null);
    let user = component(response, "user-score-summary")
        .and_then(|item| item.pointer("/data/item"))
        .unwrap_or(&Value::Null);
    let (meta, meta_count) = score(critic);
    let (user_score, user_count) = score(user);
    let user_score = user_score.map(|value| {
        if user.get("max").and_then(Value::as_f64) == Some(100.0) || value > 10.0 {
            value / 10.0
        } else {
            value
        }
    });
    let image = product
        .get("images")
        .and_then(Value::as_array)
        .and_then(|images| {
            images
                .iter()
                .find(|image| image.get("typeName").and_then(Value::as_str) == Some("mainImage"))
        })
        .and_then(|image| image.get("bucketPath"))
        .and_then(Value::as_str)
        .filter(|path| {
            path.get(..10)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("/provider/"))
                && path.len() > 10
                && path.as_bytes()[10..]
                    .iter()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/_.-".contains(byte))
        })
        .map(|path| format!("{MC_IMAGE}{path}"));
    let genres = product
        .get("genres")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|genre| crate::auth::text(genre.get("name").unwrap_or(genre)))
        .collect::<Vec<_>>();
    json!({
        "image": image,
        "title": text_field(product, "title"),
        "slug": text_field(product, "slug"),
        "user": user_score,
        "userCount": user_count,
        "meta": meta,
        "metaCount": meta_count,
        "releaseDate": product.get("releaseDate").filter(|value| truthy(value)),
        "year": year_of(&[&product["premiereYear"], &product["releaseDate"]]),
        "genres": genres,
    })
}

fn hltb_body(query: &str) -> Value {
    let cleaned = query
        .chars()
        .map(|character| {
            if "™®©:|–—".contains(character) {
                ' '
            } else {
                character
            }
        })
        .collect::<Vec<_>>();
    let mut terms = String::new();
    let mut index = 0;
    while index < cleaned.len() {
        if index + 2 < cleaned.len()
            && cleaned[index].is_whitespace()
            && cleaned[index + 1] == '-'
            && cleaned[index + 2].is_whitespace()
        {
            terms.push(' ');
            index += 3;
        } else {
            terms.push(cleaned[index]);
            index += 1;
        }
    }
    json!({
        "searchType": "games",
        "searchTerms": terms.split_whitespace().collect::<Vec<_>>(),
        "searchPage": 1,
        "size": 20,
        "searchOptions": {
            "games": { "userId": 0, "platform": "", "sortCategory": "popular", "rangeCategory": "main", "rangeTime": { "min": null, "max": null },
                "gameplay": { "perspective": "", "flow": "", "genre": "", "difficulty": "" }, "rangeYear": { "min": "", "max": "" }, "modifier": "" },
            "users": { "sortCategory": "postcount" }, "lists": { "sortCategory": "follows" }, "filter": "", "sort": 0, "randomizer": 0,
        },
        "useCache": true,
    })
}

fn parse_hltb(response: &Value) -> Value {
    fn hours(value: &Value) -> Option<f64> {
        number(value)
            .filter(|value| *value > 0.0)
            .map(|value| (value / 360.0).round() / 10.0)
    }
    let data = response.get("data").and_then(Value::as_array);
    Value::Array(
        data.into_iter()
            .flatten()
            .filter(|item| truthy(&item["game_id"]))
            .map(|item| {
                json!({
                    "id": item.get("game_id"),
                    "title": item.get("game_name"),
                    "type": item.get("game_type").filter(|value| truthy(value)),
                    "year": year_of(&[&item["release_world"]]),
                    "main": hours(&item["comp_main"]),
                    "plus": hours(&item["comp_plus"]),
                    "full": hours(&item["comp_100"]),
                    "count": number(&item["comp_main_count"]).unwrap_or(0.0)
                        + number(&item["comp_plus_count"]).unwrap_or(0.0)
                        + number(&item["comp_100_count"]).unwrap_or(0.0),
                })
            })
            .collect(),
    )
}

#[cfg(test)]
#[path = "../tests/unit/ratings.rs"]
mod tests;
