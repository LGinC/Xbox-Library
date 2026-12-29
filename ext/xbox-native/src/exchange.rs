use std::collections::HashMap;

use serde_json::Value;

fn currency(code: &str) -> bool {
    code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_uppercase())
}

fn minor(value: &Value) -> bool {
    value.is_null()
        || value
            .as_i64()
            .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
}

fn valid(order: &Value, target: &str, price: &Value) -> bool {
    let Some(day) = order["orderDate"]
        .as_i64()
        .map(|ms| ms.div_euclid(86_400_000))
    else {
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
                        && crate::index::timestamp(&quote["date"]).is_some_and(|date| {
                            (-14..=14).contains(&(day - date.div_euclid(86_400_000)))
                        })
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

pub(crate) fn save(orders: &mut Value, code: &str, prices: &Value) -> Result<(), String> {
    let rows = orders.as_array_mut().ok_or("storage.failed")?;
    let prices = prices
        .as_array()
        .filter(|p| p.len() == rows.len())
        .ok_or("storage.failed")?;
    for (order, price) in rows.iter_mut().zip(prices) {
        if price.is_null() {
            order
                .as_object_mut()
                .ok_or("storage.failed")?
                .remove("localPrice");
            continue;
        }
        if !valid(order, code, price) {
            return Err("storage.failed".into());
        }
        order["localPrice"] = price.clone();
    }
    Ok(())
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
