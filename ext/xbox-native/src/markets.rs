use futures_util::{StreamExt, future::join, stream};
use nsh_core::{prelude::*, time::unix_ms};
use serde_json::Value;

use crate::{discovery, exchange, gamepass, http, library, products, urls::DISPLAY_CATALOG, xbox};

// Emerald selects the market via locale, not the app's display language.
const STORES: &[(&str, &str)] = &[
    ("en-US", "USD"),
    ("zh-HK", "HKD"),
    ("ja-JP", "JPY"),
    ("en-GB", "GBP"),
    ("zh-CN", "CNY"),
    ("zh-TW", "TWD"),
    ("ko-KR", "KRW"),
    ("en-CA", "CAD"),
    ("en-AU", "AUD"),
    ("en-NZ", "NZD"),
    ("en-SG", "SGD"),
    ("en-IN", "INR"),
    ("en-ZA", "ZAR"),
    ("pt-BR", "BRL"),
    ("es-MX", "MXN"),
    ("tr-TR", "TRY"),
    ("es-AR", "ARS"),
    ("de-DE", "EUR"),
    ("fr-FR", "EUR"),
    ("es-ES", "EUR"),
    ("it-IT", "EUR"),
    ("pl-PL", "PLN"),
    ("no-NO", "NOK"),
    ("sv-SE", "SEK"),
    ("da-DK", "DKK"),
    ("de-CH", "CHF"),
];

fn store(market: &str) -> Option<&'static (&'static str, &'static str)> {
    STORES.iter().find(|(tag, _)| &tag[3..] == market)
}

pub(crate) fn locale(market: &str) -> Option<&'static str> {
    store(market).map(|s| s.0)
}

pub(crate) fn currency(market: &str) -> Option<&'static str> {
    store(market).map(|s| s.1)
}

fn valid_selection(markets: &[impl AsRef<str>]) -> bool {
    (1..=6).contains(&markets.len())
        && markets.iter().enumerate().all(|(i, m)| {
            store(m.as_ref()).is_some()
                && !markets[..i].iter().any(|prev| prev.as_ref() == m.as_ref())
        })
}

pub(crate) fn valid(value: &Value) -> bool {
    let Some(items) = value.as_array().filter(|items| items.len() <= 6) else {
        return false;
    };
    let codes: Vec<_> = items.iter().filter_map(Value::as_str).collect();
    codes.len() == items.len() && valid_selection(&codes)
}

#[derive(JsObject)]
pub struct StoreRegion {
    locale: String,
    currency: String,
}

#[derive(JsObject)]
pub struct MarketOffer {
    market: String,
    price: Option<products::StorePrice>,
    local_minor: Option<i64>,
    rate_date: Option<String>,
    platforms: Vec<String>,
    chinese: Option<Vec<String>>,
    unavailable: bool,
}

// Language support belongs to the selected SKU, not to the translated store page.
fn chinese(data: &Value, id: &str, market: &str, sku: Option<&str>) -> Option<Vec<String>> {
    let product = data["Products"].as_array()?.iter().find(|p| {
        p["ProductId"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case(id))
    })?;
    let selected = sku.or_else(|| product["PreferredSkuId"].as_str())?;
    let sku = &product["DisplaySkuAvailabilities"]
        .as_array()?
        .iter()
        .find(|item| {
            item["Sku"]["SkuId"] == selected && item["Sku"]["Properties"]["IsTrial"] != true
        })?["Sku"];
    let tags = xbox::sku_languages(sku, Some(market));
    if tags.is_empty() {
        return None;
    }
    let mut scripts = Vec::new();
    for tag in tags {
        let code = match tag.as_str() {
            "zh" => "zh",
            "zh-cn" | "zh-sg" | "zh-hans" => "zh-Hans",
            "zh-tw" | "zh-hk" | "zh-mo" | "zh-hant" => "zh-Hant",
            s if s.starts_with("zh-hans-") => "zh-Hans",
            s if s.starts_with("zh-hant-") => "zh-Hant",
            _ => continue,
        };
        if !scripts.iter().any(|s| s == code) {
            scripts.push(code.to_owned());
        }
    }
    Some(scripts)
}

async fn lookup(id: &String, market: String, now: i64) -> MarketOffer {
    let url = format!(
        "{DISPLAY_CATALOG}/products?market={market}&languages=en-US&bigIds={id}&fieldsTemplate=details"
    );
    let (products, data) = join(
        products::load_market(std::slice::from_ref(id), &market),
        http::limited(HttpRequest::get(url), 10, 2_000_000),
    )
    .await;
    let items = products.as_deref().ok();
    let item = items.and_then(|items| {
        items.iter().find(|p| {
            p["productId"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(id))
        })
    });
    let chinese = data.ok().and_then(|(status, bytes)| {
        if status != 200 {
            return None;
        }
        chinese(
            &serde_json::from_slice(&bytes).ok()?,
            id,
            &market,
            item.and_then(products::selected_sku),
        )
    });
    MarketOffer {
        market,
        price: item.and_then(|item| products::price(item, now)),
        platforms: item.map(discovery::platforms).unwrap_or_default(),
        unavailable: items.is_some_and(<[_]>::is_empty) || item.is_some_and(products::no_offers),
        chinese,
        local_minor: None,
        rate_date: None,
    }
}

/// Anonymous regional Store offers, never an entitlement or permission to buy abroad.
#[module]
pub struct Markets;

#[module]
impl Markets {
    /// Supported market locales and native currencies, in selector order.
    pub fn list() -> Vec<StoreRegion> {
        STORES
            .iter()
            .map(|&(locale, currency)| StoreRegion {
                locale: locale.into(),
                currency: currency.into(),
            })
            .collect()
    }

    /// Compare a single product in up to six regions. Keep the original amounts when rates are missing.
    pub async fn compare(
        token: u32,
        id: String,
        markets: Vec<String>,
        target: String,
    ) -> Result<Vec<MarketOffer>, String> {
        if !products::valid_id(&id) || !valid_selection(&markets) || !exchange::currency(&target) {
            return Err("Invalid price comparison".into());
        }
        library::require_online()?;
        gamepass::cancellable(token, async {
            let now = unix_ms() as i64;
            let mut offers: Vec<_> =
                stream::iter(markets.into_iter().map(|market| lookup(&id, market, now)))
                    .buffered(3)
                    .collect()
                    .await;
            let codes = offers
                .iter()
                .filter_map(|o| o.price.as_ref())
                .filter(|p| p.current_minor > 0)
                .map(|p| p.currency.as_str())
                .collect();
            let rates = exchange::latest_quotes(&target, codes, now).await;
            for offer in &mut offers {
                let Some(price) = &offer.price else { continue };
                let quote = &rates[&price.currency];
                offer.local_minor =
                    exchange::convert_minor(price.current_minor, &price.currency, &target, quote);
                offer.rate_date = quote["date"].as_str().map(str::to_owned);
            }
            Ok(offers)
        })
        .await
    }
}

#[cfg(test)]
#[path = "../tests/unit/markets.rs"]
mod tests;
