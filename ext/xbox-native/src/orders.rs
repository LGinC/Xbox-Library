use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

use crate::{
    index::GameIndex,
    money::{self, ItemDiscount, items, line_total, minor, order_total},
};
use nsh_core::prelude::JsObject;
use serde_json::Value;

#[derive(JsObject)]
pub struct ReceiptAmount {
    currency: String,
    minor: i64,
    label: String,
}

#[derive(JsObject)]
pub struct ReceiptLine {
    title: Option<String>,
    product_id: String,
    sku_id: Option<String>,
    billing_state: Option<String>,
    amounts: Vec<ReceiptAmount>,
    pricing: Option<ItemDiscount>,
    needs_estimate: bool,
    pub local_minor: Option<i64>,
}

#[derive(JsObject)]
pub struct Receipt {
    order_date: Option<i64>,
    order_state: String,
    amounts: Vec<ReceiptAmount>,
    needs_estimate: bool,
    local_minor: Option<i64>,
    order_line_items: Vec<ReceiptLine>,
}

#[derive(JsObject)]
pub struct OrderPage {
    visible: usize,
    total: usize,
    years: Vec<i32>,
    states: Vec<String>,
    currencies: Vec<String>,
    items: Vec<Receipt>,
}

fn amounts(bill: &Value, code: Option<&str>, raw: &Value, order: bool) -> Vec<ReceiptAmount> {
    let total = code.and_then(|code| minor(raw, code));
    let refund = if order {
        money::first(bill, &["totalRefundAmount", "refundAmount"])
    } else {
        &bill["refundAmount"]
    };
    let returned = code
        .and_then(|code| minor(refund, code))
        .filter(|n| *n != 0);
    let mut parts = Vec::new();
    let add = |code: &str, minor, label: &str| ReceiptAmount {
        currency: code.to_owned(),
        minor,
        label: label.to_owned(),
    };
    if let (Some(code), Some(total)) = (code, total) {
        parts.push(add(
            code,
            total,
            if order && items(&bill["orderLineItems"]).len() > 1 {
                "total"
            } else {
                ""
            },
        ));
    }
    for payment in items(&bill["payments"]) {
        let Some(currency) = payment["currencyCode"].as_str().or(code) else {
            continue;
        };
        if total.is_none()
            && let Some(paid) = minor(
                money::first(payment, &["paymentAmount", "amount"]),
                currency,
            )
        {
            parts.push(add(currency, paid, ""));
        }
        if returned.is_none()
            && let Some(value) = minor(&payment["refundAmount"], currency).filter(|n| *n != 0)
        {
            parts.push(add(currency, value.abs(), "refund"));
        }
    }
    if let Some(code) = code {
        if !order && parts.is_empty() {
            if let Some(price) = minor(&bill["unitPrice"], code) {
                parts.push(add(code, price, "unitPrice"));
            } else if let Some(price) = minor(&bill["price"], code) {
                parts.push(add(code, price, ""));
            }
        }
        if let Some(value) = returned {
            parts.push(add(code, value.abs(), "refund"));
        }
    }
    parts
}

fn local_price<'a>(order: &'a Value, target: &str) -> &'a Value {
    let price = &order["localPrice"];
    if price["currency"] == target {
        price
    } else {
        &Value::Null
    }
}

fn receipt(order: &Value, target: &str, now: i64) -> Receipt {
    let price = local_price(order, target);
    let code = order["currencyCode"].as_str();
    let raw = order_total(order);
    let order_line_items = items(&order["orderLineItems"])
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let currency = line["currencyCode"].as_str().or(code);
            let raw = line_total(line);
            ReceiptLine {
                title: line["title"].as_str().map(str::to_owned),
                product_id: line["productId"].as_str().unwrap_or_default().to_owned(),
                sku_id: line["skuId"].as_str().map(str::to_owned),
                billing_state: line["billingState"].as_str().map(str::to_owned),
                amounts: amounts(line, currency, raw, false),
                pricing: money::discount(order, line),
                needs_estimate: currency
                    .is_some_and(|c| money::needs_estimate(order, c, raw, target, now)),
                local_minor: price["lines"][i].as_i64(),
            }
        })
        .collect();
    Receipt {
        order_date: order["orderDate"].as_i64(),
        order_state: order["orderState"].as_str().unwrap_or_default().to_owned(),
        amounts: amounts(order, code, raw, true),
        needs_estimate: code.is_some_and(|c| money::needs_estimate(order, c, raw, target, now)),
        local_minor: price["totalMinor"].as_i64(),
        order_line_items,
    }
}

pub(crate) struct Search {
    query: String,
    filters: Value,
    visible: usize,
    positions: Vec<usize>,
    years: Vec<i32>,
    states: Vec<String>,
    currencies: Vec<String>,
}

pub(crate) fn page(
    index: &mut GameIndex,
    query: &str,
    offset: usize,
    limit: usize,
    target: &str,
    now: i64,
    filters: &Value,
    calendar: &mut crate::calendar::Calendar<impl FnMut(i32, u32) -> Result<f64, String>>,
) -> Result<OrderPage, String> {
    let query = query.trim().to_lowercase();
    if index
        .order_search
        .as_ref()
        .is_none_or(|old| old.query != query || old.filters != *filters)
    {
        let mut visible = 0;
        let mut years = BTreeSet::new();
        let mut states = BTreeSet::new();
        let mut currencies = BTreeSet::new();
        let year = filters["year"].as_i64().unwrap_or_default();
        let month = filters["month"].as_i64().unwrap_or_default();
        let mut positions = Vec::new();
        for (i, order) in index.orders.iter().enumerate() {
            if matches!(
                order["orderState"].as_str(),
                Some("Editing" | "CheckingOut" | "Ordered" | "Pending")
            ) {
                continue;
            }
            visible += 1;
            let state = match order["orderState"].as_str().unwrap_or_default() {
                "Canceled" => "Cancelled",
                state => state,
            };
            states.insert(state.to_owned());
            let date = match order["orderDate"].as_i64() {
                Some(at) => calendar.period(at)?,
                None => None,
            };
            if let Some((year, _)) = date {
                years.insert(year);
            }
            let codes: BTreeSet<_> = std::iter::once(order.as_ref())
                .chain(items(&order["orderLineItems"]))
                .flat_map(|bill| std::iter::once(bill).chain(items(&bill["payments"])))
                .filter_map(|bill| bill["currencyCode"].as_str())
                .filter(|code| !code.is_empty())
                .collect();
            currencies.extend(codes.iter().map(|code| (*code).to_owned()));
            if (year != 0 || month != 0)
                && date.is_none_or(|(y, m)| {
                    (year != 0 && i64::from(y) != year) || (month != 0 && i64::from(m) != month)
                })
                || filters["state"]
                    .as_str()
                    .is_some_and(|selected| selected != state)
                || filters["currency"]
                    .as_str()
                    .is_some_and(|code| !codes.contains(code))
            {
                continue;
            }
            if query.is_empty()
                || items(&order["orderLineItems"]).iter().any(|line| {
                    ["title", "productId", "skuId"].iter().any(|key| {
                        line[*key]
                            .as_str()
                            .is_some_and(|v| v.to_lowercase().contains(&query))
                    })
                })
            {
                positions.push(i);
            }
        }
        if let Some(sort @ ("newest" | "oldest")) = filters["sort"].as_str() {
            positions.sort_by(|&a, &b| {
                match (
                    index.orders[a]["orderDate"].as_i64(),
                    index.orders[b]["orderDate"].as_i64(),
                ) {
                    (Some(a), Some(b)) => {
                        if sort == "oldest" {
                            a.cmp(&b)
                        } else {
                            b.cmp(&a)
                        }
                    }
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => std::cmp::Ordering::Equal,
                }
            });
        }
        index.order_search = Some(Arc::new(Search {
            query,
            filters: filters.clone(),
            visible,
            positions,
            years: years.into_iter().rev().collect(),
            states: states.into_iter().collect(),
            currencies: currencies.into_iter().collect(),
        }));
    }
    let search = index.order_search.as_ref().unwrap();
    let items = search
        .positions
        .iter()
        .skip(offset)
        .take(limit.min(100))
        .map(|&i| receipt(&index.orders[i], target, now))
        .collect();
    Ok(OrderPage {
        visible: search.visible,
        total: search.positions.len(),
        years: search.years.clone(),
        states: search.states.clone(),
        currencies: search.currencies.clone(),
        items,
    })
}

// Only positions are cached: price-only patches may share the same index with older snapshots.
pub(crate) type ProductLines = HashMap<String, Vec<(usize, usize)>>;

fn lines_for<'a>(index: &'a GameIndex, product: &str) -> Option<&'a [(usize, usize)]> {
    let lines = index.product_lines.get_or_init(|| {
        let mut lines = ProductLines::new();
        for (i, order) in index.orders.iter().enumerate() {
            for (j, line) in items(&order["orderLineItems"]).iter().enumerate() {
                if let Some(id) = line["productId"].as_str() {
                    lines.entry(id.to_owned()).or_default().push((i, j));
                }
            }
        }
        lines
    });
    lines.get(product).map(Vec::as_slice)
}

#[derive(JsObject)]
pub struct Purchase {
    pub currency: String,
    pub paid_minor: i64,
    pub local_minor: Option<i64>,
    pub pricing: Option<ItemDiscount>,
    pub per_hour: Option<f64>,
    pub order_date: Option<i64>,
}

// The detail view shows the last charged line. Spending also excludes a later refund of that SKU.
pub(crate) fn purchase(
    index: &GameIndex,
    game: &Value,
    target: &str,
    spending: bool,
) -> Option<Purchase> {
    if items(&game["baseProductIds"]).len() > 1 {
        return None;
    }
    let product = game["productId"].as_str()?.to_ascii_uppercase();
    let owned = crate::xbox::game_skus(game);
    let mut unique_sku = None;
    let mut latest = None;
    let mut tied = false;
    let mut refund = None;
    for &(i, j) in lines_for(index, &product)? {
        let order = &index.orders[i];
        if spending && ignored(order) {
            continue;
        }
        let line = &order["orderLineItems"][j];
        let sku = line["skuId"].as_str();
        if owned.is_empty() {
            if unique_sku.replace(sku).is_some_and(|prev| prev != sku) {
                return None;
            }
        } else if !sku.is_some_and(|sku| crate::xbox::has_sku(game, sku)) {
            continue;
        }
        let date = order["orderDate"].as_i64();
        if spending
            && (order["orderState"] == "Refunded"
                || line["billingState"] == "Refunded"
                || money::nonzero(&line["refundAmount"]))
        {
            let at = date?;
            refund = Some(refund.map_or(at, |previous: i64| previous.max(at)));
        }
        if !money::charged(&order["orderState"]) || !money::charged(&line["billingState"]) {
            continue;
        }
        if let Some((previous, _, _)) = latest {
            let current = date?;
            let old: i64 = previous?;
            if current <= old {
                tied |= current == old;
                continue;
            }
        }
        tied = false;
        latest = Some((date, i, j));
    }
    let (order_date, i, j) = latest?;
    if tied || refund.is_some_and(|at| order_date.is_none_or(|date| at >= date)) {
        return None;
    }
    let order = &index.orders[i];
    let line = &order["orderLineItems"][j];
    if !line["quantity"].is_null() && line["quantity"] != 1 {
        return None;
    }
    let code = money::purchase_currency(order, line)?;
    let paid_minor = minor(line_total(line), code).filter(|n| *n >= 0)?;
    let per_hour = game["minutes"]
        .as_f64()
        .filter(|m| *m > 0.0)
        .map(|minutes| paid_minor as f64 * 60.0 / minutes / 10f64.powi(money::digits(code) as i32));
    Some(Purchase {
        currency: code.to_owned(),
        paid_minor,
        order_date,
        per_hour,
        local_minor: local_price(order, target)["lines"][j].as_i64(),
        pricing: if spending {
            None
        } else {
            money::discount(order, line)
        },
    })
}

pub(crate) fn ignored(order: &Value) -> bool {
    matches!(
        order["orderState"].as_str(),
        Some("Cancelled" | "Canceled" | "Pending")
    )
}

#[cfg(test)]
#[path = "../tests/unit/orders.rs"]
mod tests;
