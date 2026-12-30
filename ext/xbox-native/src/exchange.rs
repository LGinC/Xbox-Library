use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Arc,
    time::Duration,
};

use nsh_core::prelude::{HttpRequest, timer};
use serde_json::{Value, json};
use time::{Date, OffsetDateTime};

use crate::{database::Patch, http, index, money};

const DAY: i64 = 86_400_000;
const WINDOW: i64 = 14;
const MAX_MINOR: u64 = money::MAX_MINOR as u64;

pub(crate) fn language_currency(lang: &str) -> &'static str {
    match lang {
        "ar" => "SAR",
        "de" | "es" | "fr" | "it" => "EUR",
        "en" => "USD",
        "ja" => "JPY",
        "ko" => "KRW",
        "pt" => "BRL",
        "ru" => "RUB",
        "th" => "THB",
        "tr" => "TRY",
        "vi" => "VND",
        "zh-TW" => "TWD",
        _ => "CNY",
    }
}

pub(crate) fn current(index: &index::GameIndex, revision: u32, target: &str) -> bool {
    let settings = &index.meta["settings"];
    index.orders_revision == revision
        && settings["online"] == true
        && target
            == match settings["localCurrency"].as_str() {
                None | Some("auto") => {
                    language_currency(index.meta["lang"].as_str().unwrap_or_default())
                }
                Some(code) => code,
            }
}

pub(crate) fn currency(code: &str) -> bool {
    code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_uppercase())
}

fn minor(value: &Value) -> bool {
    value.is_null()
        || value
            .as_i64()
            .is_some_and(|n| n.unsigned_abs() <= MAX_MINOR)
}

fn valid(order: &Value, target: &str, price: &Value) -> bool {
    let Some(day) = order["orderDate"].as_i64().map(|ms| ms.div_euclid(DAY)) else {
        return false;
    };
    let Some(items) = order["orderLineItems"].as_array() else {
        return false;
    };
    currency(target)
        && price["currency"] == target
        && price.as_object().is_some_and(|p| p.len() == 4)
        && price.get("totalMinor").is_some_and(minor)
        && price["lines"]
            .as_array()
            .is_some_and(|lines| items.len() == lines.len() && lines.iter().all(minor))
        && price["rates"].as_object().is_some_and(|rates| {
            !rates.is_empty()
                && rates.len() <= 256
                && rates.iter().all(|(code, quote)| {
                    currency(code)
                        && code != target
                        && quote.as_object().is_some_and(|q| q.len() == 2)
                        && quote["rate"]
                            .as_f64()
                            .is_some_and(|r| r.is_finite() && r > 0.0)
                        && quote["date"].as_str().is_some_and(|s| s.len() == 10)
                        && crate::index::timestamp(&quote["date"])
                            .is_some_and(|date| day.abs_diff(date.div_euclid(DAY)) <= WINDOW as u64)
                })
        })
}

// Local estimates never come from the authenticated Store response.
pub(crate) fn restore_order(raw: &Value) -> Option<Value> {
    let mut order = crate::backcompat::order_summary(raw)?;
    let price = &raw["localPrice"];
    if let Some(code) = price["currency"].as_str()
        && valid(&order, code, price)
    {
        order["localPrice"] = price.clone();
    }
    Some(order)
}

// Frankfurter quotes foreign units per local unit. Preserve the decimal JSON
// number and round once, half away from zero, in the target's minor units.
pub(crate) fn convert_minor(minor: i64, source: &str, target: &str, quote: &Value) -> Option<i64> {
    if minor.unsigned_abs() > MAX_MINOR {
        return None;
    }
    if source == target || minor == 0 {
        return Some(minor);
    }
    let rate = quote["rate"].as_number()?.as_str();
    let (mantissa, exponent) = match rate.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.parse::<i32>().ok()?),
        None => (rate, 0),
    };
    let decimals = mantissa.split_once('.').map_or(0, |(_, frac)| frac.len());
    let significant = mantissa.trim_end_matches('0');
    let divisor = significant
        .bytes()
        .filter(|&b| b != b'.')
        .try_fold(0u128, |n, b| {
            n.checked_mul(10)?
                .checked_add(u128::from(b.checked_sub(b'0')?))
        })?;
    if divisor == 0 {
        return None;
    }
    let scale = (money::digits(target) as i32 - money::digits(source) as i32 + decimals as i32
        - (mantissa.len() - significant.len()) as i32)
        .checked_sub(exponent)?;
    let mut numerator = u128::from(minor.unsigned_abs());
    let mut denominator = divisor;
    if scale >= 0 {
        numerator = numerator.checked_mul(10u128.checked_pow(scale as u32)?)?;
    } else {
        let Some(value) = 10u128
            .checked_pow(scale.unsigned_abs())
            .and_then(|n| divisor.checked_mul(n))
        else {
            return Some(0);
        };
        denominator = value;
    }
    let rounded =
        numerator / denominator + u128::from(numerator % denominator >= denominator.div_ceil(2));
    (rounded <= u128::from(MAX_MINOR)).then(|| minor.signum() * rounded as i64)
}

fn code<'a>(item: &'a Value, fallback: &'a str) -> &'a str {
    item["currencyCode"].as_str().unwrap_or(fallback)
}

fn missing_codes<'a>(order: &'a Value, target: &str, now: i64) -> Vec<&'a str> {
    let saved = &order["localPrice"];
    let mut codes = Vec::new();
    let mut add = |currency: &'a str, amount: &Value| {
        if !(saved["currency"] == target && saved["rates"][currency].is_object())
            && !codes.contains(&currency)
            && money::needs_estimate(order, currency, amount, target, now)
        {
            codes.push(currency);
        }
    };
    let base = code(order, "");
    add(base, money::order_total(order));
    for line in order["orderLineItems"].as_array().into_iter().flatten() {
        add(code(line, base), money::line_total(line));
    }
    for payment in order["payments"].as_array().into_iter().flatten() {
        let amount = payment.get("paymentAmount").unwrap_or(&payment["amount"]);
        add(code(payment, base), amount);
    }
    codes
}

struct Period<'a> {
    from: Date,
    to: Date,
    codes: BTreeSet<&'a str>,
}

type Rates<'a> = HashMap<(&'a str, i64), Value>;

fn date(day: i64) -> Option<Date> {
    Some(
        OffsetDateTime::from_unix_timestamp(day * 86_400)
            .ok()?
            .date(),
    )
}

// Only retain the requested pair, rate and exact calendar date, never other response fields.
fn collect_rates<'a>(
    body: &[u8],
    target: &str,
    period: &Period<'_>,
    codes: &[&'a str],
    rates: &mut Rates<'a>,
) -> Result<(), serde_json::Error> {
    let Value::Array(rows) = serde_json::from_slice(body)? else {
        return Ok(());
    };
    for mut row in rows {
        if row["base"] != target
            || !row["rate"]
                .as_f64()
                .is_some_and(|r| r.is_finite() && r > 0.0)
            || !row["date"].as_str().is_some_and(|s| s.len() == 10)
        {
            continue;
        }
        let Some(i) = row["quote"]
            .as_str()
            .and_then(|s| codes.binary_search(&s).ok())
        else {
            continue;
        };
        let Some(ms) = index::timestamp(&row["date"]) else {
            continue;
        };
        let day = ms.div_euclid(DAY);
        if date(day).is_some_and(|d| d >= period.from && d <= period.to) {
            let mut quote = Value::Null;
            quote["date"] = row["date"].take();
            quote["rate"] = row["rate"].take();
            rates.insert((codes[i], day), quote);
        }
    }
    Ok(())
}

// A 422 can mean just one unsupported currency. Split that batch without
// replaying successful siblings when a transient error needs a retry.
async fn fetch_rates<'a>(target: &str, period: &Period<'a>, rates: &mut Rates<'a>) -> bool {
    let codes: Vec<_> = period.codes.iter().copied().collect();
    let mut failed = false;
    let mut stack: Vec<_> = codes.chunks(16).rev().collect();
    while let Some(group) = stack.pop() {
        let mut delays = [600, 1500].into_iter();
        loop {
            let url = format!(
                "https://api.frankfurter.dev/v2/rates?from={}&to={}&base={target}&quotes={}",
                period.from,
                period.to,
                group.join(",")
            );
            match http::limited(HttpRequest::get(url), 12, 1_000_000).await {
                Ok((422, _)) if group.len() > 1 => {
                    let (left, right) = group.split_at(group.len() / 2);
                    stack.extend([right, left]);
                    break;
                }
                Ok((200, body)) => {
                    if collect_rates(&body, target, period, group, rates).is_ok() {
                        break;
                    }
                }
                Ok((429 | 500.., _)) => {}
                Ok(_) => break,
                Err(error) if error == "Response too large" => break,
                Err(_) => {}
            }
            let Some(delay) = delays.next() else {
                failed = true;
                break;
            };
            timer(Duration::from_millis(delay)).await;
        }
    }
    failed
}

fn closest<'a>(rates: &'a Rates<'_>, currency: &'a str, day: i64) -> Option<&'a Value> {
    // Same day first, then the earlier quote when distances tie.
    rates.get(&(currency, day)).or_else(|| {
        (1..=WINDOW).find_map(|d| {
            rates
                .get(&(currency, day - d))
                .or_else(|| rates.get(&(currency, day + d)))
        })
    })
}

pub(crate) async fn latest_quotes(target: &str, mut codes: BTreeSet<&str>, now: i64) -> Value {
    codes.remove(target);
    let day = now.div_euclid(DAY);
    let Some(to) = date(day) else {
        return Value::Null;
    };
    if codes.is_empty() || !currency(target) || !codes.iter().all(|code| currency(code)) {
        return Value::Null;
    }
    let period = Period {
        from: to.saturating_sub(time::Duration::days(WINDOW)),
        to,
        codes,
    };
    let mut rates = Rates::new();
    fetch_rates(target, &period, &mut rates).await;
    let mut quotes = Value::Null;
    for code in period.codes {
        if let Some(quote) = closest(&rates, code, day) {
            quotes[code] = quote.clone();
        }
    }
    quotes
}

fn estimate(order: &Value, target: &str, quotes: Value) -> Value {
    let convert = |source: &str, raw: &Value| {
        if source == target {
            return None;
        }
        let amount = money::minor(raw, source).filter(|n| *n != 0)?;
        convert_minor(amount, source, target, &quotes[source])
    };
    let base = code(order, "");
    let mut price =
        json!({"currency":target, "totalMinor":convert(base, money::order_total(order))});
    price["lines"] = Value::Array(
        order["orderLineItems"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|item| Value::from(convert(code(item, base), money::line_total(item))))
            .collect(),
    );
    price["rates"] = quotes;
    price
}

pub(crate) async fn historical_prices(
    orders: &[Arc<Value>],
    target: &str,
) -> Result<(Patch, bool), String> {
    let now = nsh_core::time::unix_ms() as i64;
    let mut periods = BTreeMap::new();
    let mut pending = Vec::new();
    for (i, order) in orders.iter().enumerate() {
        let local = &order["localPrice"];
        let stale = local.is_object() && local["currency"] != target;
        let day = order["orderDate"].as_i64().map(|ms| ms.div_euclid(DAY));
        if let Some(day) = day
            && day <= now.div_euclid(DAY)
            && money::eligible(order)
            && let Some(date) = date(day).filter(|d| d.year() > 0)
        {
            let codes = missing_codes(order, target, now);
            if !codes.is_empty() {
                let period = periods.entry(date.year()).or_insert_with(|| Period {
                    from: date,
                    to: date,
                    codes: BTreeSet::new(),
                });
                period.from = period
                    .from
                    .min(date.saturating_sub(time::Duration::days(WINDOW)));
                period.to = period
                    .to
                    .max(date.saturating_add(time::Duration::days(WINDOW)));
                period.codes.extend(codes.iter().copied());
                pending.push((i, day, codes));
                continue;
            }
        }
        if stale {
            pending.push((i, 0, Vec::new()));
        }
    }
    let mut rates = Rates::new();
    let mut failed = false;
    for period in periods.values() {
        failed |= fetch_rates(target, period, &mut rates).await;
    }
    let prices = pending.into_iter().filter_map(|(i, day, codes)| {
        let order = &orders[i];
        let saved = &order["localPrice"];
        let same_target = saved["currency"] == target;
        let mut quotes = None;
        for currency in codes {
            if let Some(quote) = closest(&rates, currency, day) {
                let all = quotes.get_or_insert_with(|| {
                    if same_target {
                        saved["rates"].clone()
                    } else {
                        Value::Null
                    }
                });
                all[currency] = quote.clone();
            }
        }
        match quotes {
            Some(quotes) => Some((i, estimate(order, target, quotes))),
            None if !same_target && saved.is_object() => Some((i, Value::Null)),
            None => None,
        }
    });
    Ok((price_patch(orders, target, prices)?, failed))
}

pub(crate) fn price_patch(
    orders: &[Arc<Value>],
    code: &str,
    prices: impl IntoIterator<Item = (usize, Value)>,
) -> Result<Patch, String> {
    let mut patch = Patch::default();
    for (i, price) in prices {
        let order = &orders[i];
        if !price.is_null() && !valid(order, code, &price) {
            return Err("storage.failed".into());
        }
        if order["localPrice"] == price {
            continue;
        }
        let mut updated = order.as_ref().clone();
        if price.is_null() {
            updated
                .as_object_mut()
                .ok_or("storage.failed")?
                .remove("localPrice");
        } else {
            updated["localPrice"] = price;
        }
        patch.orders.push((i, updated));
    }
    Ok(patch)
}

// Order IDs are deliberately absent. Only reuse conversions for an unchanged receipt.
pub(crate) fn retain_prices(previous: &Value, orders: &mut [Value]) {
    let mut dated = HashMap::<i64, Vec<&Value>>::new();
    for order in previous.as_array().into_iter().flatten() {
        if order["localPrice"].is_object()
            && let Some(date) = order["orderDate"].as_i64()
        {
            dated.entry(date).or_default().push(order);
        }
    }
    for order in orders {
        if let Some(candidates) = order["orderDate"]
            .as_i64()
            .and_then(|date| dated.get(&date))
            && let Some(old) = candidates.iter().find(|old| {
                old.as_object().is_some_and(|fields| {
                    fields.len() == order.as_object().map_or(0, |o| o.len()) + 1
                        && fields
                            .iter()
                            .all(|(k, v)| k == "localPrice" || order.get(k) == Some(v))
                })
            })
        {
            order["localPrice"] = old["localPrice"].clone();
        }
    }
}

#[cfg(test)]
#[path = "../tests/unit/exchange.rs"]
mod tests;
