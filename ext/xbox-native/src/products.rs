use nsh_core::{prelude::*, time::unix_ms};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const ENDPOINT: &str = "https://emerald.xboxservices.com/xboxcomfd/products";
pub(crate) const BATCH: usize = 50;
pub(crate) const ULTIMATE: &str = "CFQ7TTC0KHS0";
pub(crate) const PC: &str = "CFQ7TTC0KGQ8";
pub(crate) const RETIRED: &str = "CFQ7TTC0K6L8";
pub(crate) const PREMIUM: &str = "CFQ7TTC0P85B";
pub(crate) const ESSENTIAL: &str = "CFQ7TTC0K5DJ";
pub(crate) const STARTER: &str = "CFQ7TTC10QFD";
pub(crate) const PASSES: [(&str, &str); 6] = [
    (ULTIMATE, "Game Pass Ultimate"),
    (PC, "PC Game Pass"),
    (PREMIUM, "Game Pass Premium"),
    (ESSENTIAL, "Game Pass Essential"),
    (STARTER, "Game Pass (Starter Edition)"),
    (RETIRED, "Game Pass for Console"),
];

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 12 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub(crate) fn canonical_id(value: &Value) -> Option<Cow<'_, str>> {
    let id = value.as_str().filter(|id| valid_id(id))?;
    Some(if id.bytes().any(|b| b.is_ascii_lowercase()) {
        Cow::Owned(id.to_ascii_uppercase())
    } else {
        Cow::Borrowed(id)
    })
}

#[derive(Serialize)]
struct Query<'a> {
    #[serde(rename = "productIds")]
    ids: &'a [String],
}

fn request(ids: &[String], market: &str) -> Result<HttpRequest, String> {
    let locale = crate::markets::locale(market).ok_or("Invalid market")?;
    if ids.is_empty() || ids.len() > BATCH || !ids.iter().all(|id| valid_id(id)) {
        return Err("Invalid product IDs".into());
    }
    let body = serde_json::to_vec(&Query { ids }).map_err(|e| e.to_string())?;
    Ok(
        HttpRequest::post(format!("{ENDPOINT}?locale={locale}"), body)
            .header("MS-CV", "XboxLibrary.1.0")
            .header("MsApiVersion", "1.0")
            .header("Accept", "application/json")
            .header("Content-Type", "application/json"),
    )
}

#[derive(Deserialize)]
struct Summaries {
    #[serde(rename = "productSummaries")]
    items: Vec<Value>,
}

pub(crate) async fn load(ids: &[String]) -> Result<Vec<Value>, String> {
    load_market(ids, "US").await
}

pub(crate) async fn load_market(ids: &[String], market: &str) -> Result<Vec<Value>, String> {
    let (status, bytes) = crate::http::limited(request(ids, market)?, 10, 2_000_000).await?;
    if !(200..300).contains(&status) || status == 206 {
        return Err("Store product request failed".into());
    }
    let mut items = serde_json::from_slice::<Summaries>(&bytes)
        .map_err(|_| "Invalid product data")?
        .items;
    for item in &mut items {
        check_currency(item, market);
    }
    Ok(items)
}

// A locale fallback must never turn a foreign price into a deal in the selected store.
pub(crate) fn check_currency(item: &mut Value, market: &str) {
    if let Some(prices) = item
        .get_mut("specificPrices")
        .and_then(|p| p.get_mut("purchaseable"))
        && let Some(offers) = prices.as_array_mut()
    {
        let currency = crate::markets::currency(market);
        let count = offers.len();
        offers.retain(|p| p["currency"].as_str() == currency);
        if count > 0 && offers.is_empty() {
            *prices = Value::Null;
        }
    }
}

// Emerald sends both ISO UTC and US-formatted UTC (not local time).
pub(crate) fn utc_date(value: &Value) -> Option<i64> {
    let raw = value.as_str()?;
    let iso;
    let text = if raw.len() == 19
        && raw.is_ascii()
        && raw.as_bytes()[2] == b'/'
        && raw.as_bytes()[5] == b'/'
        && raw.as_bytes()[10] == b' '
    {
        iso = format!(
            "{}-{}-{}T{}Z",
            &raw[6..10],
            &raw[..2],
            &raw[3..5],
            &raw[11..]
        );
        &iso
    } else if raw.as_bytes().get(10) == Some(&b'T') && raw.ends_with('Z') {
        raw
    } else {
        return None;
    };
    let time = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    Some((time.unix_timestamp_nanos() / 1_000_000) as i64)
}

pub(crate) struct Schedule {
    pub id: &'static str,
    pub entry: Option<i64>,
    pub exit: Option<i64>,
}

pub(crate) fn schedules(item: &Value) -> impl Iterator<Item = Schedule> + '_ {
    item["passMetadataByPassProductId"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(key, dates)| {
            let &(id, _) = PASSES.iter().find(|(id, _)| id.eq_ignore_ascii_case(key))?;
            dates.is_object().then(|| Schedule {
                id,
                entry: utc_date(&dates["entryDateUTC"]),
                exit: utc_date(&dates["exitDateUTC"]),
            })
        })
}

pub(crate) fn minimum(pc: bool, has: impl Fn(&str) -> bool) -> [Option<&'static str>; 3] {
    let has_pc = pc && has(PC);
    let tier = [ESSENTIAL, PREMIUM, ULTIMATE]
        .into_iter()
        .find(|id| has(id));
    [
        tier.filter(|&id| id != ULTIMATE || !has_pc),
        has_pc.then_some(PC),
        has(STARTER).then_some(STARTER),
    ]
}

pub(crate) fn labels(ids: [Option<&str>; 3]) -> Vec<String> {
    ids.into_iter()
        .flatten()
        .filter_map(|id| {
            PASSES
                .iter()
                .find(|(key, _)| id == *key)
                .map(|(_, name)| name.to_string())
        })
        .collect()
}

#[derive(JsObject, Serialize, Deserialize, Debug, PartialEq)]
pub struct PassPlans {
    pub console: Vec<String>,
    pub pc: Vec<String>,
}

pub(crate) fn current_pass_ids(item: &Value, now: i64) -> Vec<&'static str> {
    let schedule: Vec<_> = schedules(item).collect();
    let included = item["includedWithPassesProductIds"].as_array();
    PASSES
        .iter()
        .filter_map(|&(id, _)| {
            if let Some(pass) = schedule.iter().find(|p| p.id == id) {
                if pass.entry.is_some_and(|date| date > now)
                    || pass.exit.is_some_and(|date| date <= now)
                {
                    return None;
                }
                if pass.entry.is_some_and(|date| date > 0) {
                    return Some(id);
                }
            }
            included?
                .iter()
                .any(|value| value.as_str().is_some_and(|v| v.eq_ignore_ascii_case(id)))
                .then_some(id)
        })
        .collect()
}

pub(crate) fn current_plans(item: &Value, now: i64) -> PassPlans {
    let ids = current_pass_ids(item, now);
    let plans = |pc| labels(minimum(pc, |id| ids.contains(&id)));
    PassPlans {
        console: plans(false),
        pc: plans(true),
    }
}

#[derive(JsObject, Debug, PartialEq)]
pub struct StorePrice {
    pub(crate) current: f64,
    pub(crate) current_minor: i64,
    pub(crate) original: Option<f64>,
    pub(crate) discount: Option<f64>,
    pub(crate) currency: String,
}

#[derive(JsObject, Debug, PartialEq)]
pub struct StoreRating {
    count: f64,
    average: Option<f64>,
}

#[derive(JsObject, Debug, PartialEq)]
pub struct PassEntry {
    pass: String,
    date: i64,
}

#[derive(JsObject)]
pub struct StoreProduct {
    price: Option<StorePrice>,
    rating: Option<StoreRating>,
    cloud: bool,
    touch: bool,
    entries: Vec<PassEntry>,
    checked_at: i64,
}

const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

pub(crate) fn selected_sku(item: &Value) -> Option<&str> {
    item.get("preferredSkuId")
        .filter(|v| !v.is_null())
        .unwrap_or(&item["optimalSkuId"])
        .as_str()
}

pub(crate) fn no_offers(item: &Value) -> bool {
    item["specificPrices"]["purchaseable"]
        .as_array()
        .is_some_and(Vec::is_empty)
}

// Round the original JSON number once. The chart, price targets, comparisons and
// currency conversion must all use the same amount, including at half a cent.
fn price_minor(value: &Value, currency: &str) -> Option<i64> {
    if !(0.0..MAX_SAFE / 100.0).contains(&value.as_f64()?) {
        return None;
    }
    crate::money::minor(value, currency)
}

pub(crate) fn price(item: &Value, now: i64) -> Option<StorePrice> {
    let sku = selected_sku(item)?;
    let mut selected = None;
    for offer in item["specificPrices"]["purchaseable"].as_array()? {
        let Some(currency) = offer["currency"]
            .as_str()
            .filter(|s| crate::exchange::currency(s))
        else {
            continue;
        };
        if offer["skuId"] != sku
            || offer["eligibilityInfo"]["eligibility"] != "None"
            || offer["hasXPriceOffer"] == true
            || !offer["availabilityActions"]
                .as_array()
                .is_some_and(|actions| actions.iter().any(|a| a == "Purchase"))
        {
            continue;
        }
        if let Some(amount) = price_minor(&offer["listPrice"], currency)
            && selected.is_none_or(|(code, best, _)| currency == code && amount < best)
            && utc_date(&offer["endDateUtc"]).is_some_and(|date| date > now)
        {
            selected = Some((currency, amount, &offer["msrp"]));
        }
    }
    let (currency, current_minor, msrp) = selected?;
    let scale = f64::from(10u32.pow(crate::money::digits(currency)));
    let current = current_minor as f64 / scale;
    let original = price_minor(msrp, currency)
        .filter(|&n| n > current_minor)
        .map(|n| n as f64 / scale);
    Some(StorePrice {
        current,
        current_minor,
        original,
        currency: currency.into(),
        discount: original.map(|v| (current / v - 1.0) * 100.0),
    })
}

fn details(items: &[Value], id: &str, now: i64) -> Option<StoreProduct> {
    let item = items.iter().find(|item| {
        item["productId"]
            .as_str()
            .is_some_and(|v| v.eq_ignore_ascii_case(id))
    })?;
    let price = price(item, now);
    let entries: Vec<_> = PASSES
        .iter()
        .filter_map(|&(key, name)| {
            let date = utc_date(&item["passMetadataByPassProductId"][key]["entryDateUTC"])?;
            (date > 0 && date <= now).then(|| PassEntry {
                pass: name.into(),
                date,
            })
        })
        .collect();
    let rating = item["ratingCount"]
        .as_f64()
        .filter(|n| (0.0..=MAX_SAFE).contains(n) && n.fract() == 0.0)
        .map(|count| StoreRating {
            count,
            average: item["averageRating"]
                .as_f64()
                .filter(|&n| count > 0.0 && n > 0.0 && n <= 5.0),
        });
    let cloud = item["availableOn"]
        .as_array()
        .is_some_and(|platforms| platforms.iter().any(|v| v == "XCloud"));
    let touch = cloud && item["xCloudPropertiesV2"]["supportsTouch"] == true;
    (price.is_some() || rating.is_some() || cloud || !entries.is_empty()).then_some(StoreProduct {
        price,
        rating,
        cloud,
        touch,
        entries,
        checked_at: now,
    })
}

pub(crate) async fn product(id: String, market: &str) -> Result<Option<StoreProduct>, String> {
    let items = load_market(std::slice::from_ref(&id), market).await?;
    Ok(details(&items, &id, unix_ms() as i64))
}

#[cfg(test)]
#[path = "../tests/unit/products.rs"]
mod tests;
