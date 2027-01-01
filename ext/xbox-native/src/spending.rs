use crate::{
    calendar::Calendar,
    exchange,
    index::GameIndex,
    money::{self, MAX_MINOR, items},
    orders,
};
use nsh_core::prelude::JsObject;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

#[derive(JsObject)]
pub struct SpendingTotal {
    currency: String,
    minor: Option<i64>,
    discount_minor: Option<i64>,
    unplayed_minor: Option<i64>,
    average_discount: Option<f64>,
    local_minor: Option<i64>,
}

#[derive(JsObject)]
pub struct YearSpending {
    year: i32,
    totals: Vec<SpendingTotal>,
}

#[derive(JsObject)]
pub struct HourlyCost {
    position: usize,
    amount: f64,
}

#[derive(JsObject)]
pub struct CostRanking {
    currency: String,
    items: Vec<HourlyCost>,
}

#[derive(JsObject)]
pub struct SpendingReport {
    totals: Vec<SpendingTotal>,
    yearly: Vec<YearSpending>,
    best: Vec<CostRanking>,
    total: Option<i64>,
    missing: usize,
    skipped: usize,
}

#[derive(Default)]
struct Bucket {
    minor: Option<i64>,
    saved: Option<i64>,
    unplayed: Option<i64>,
    rates: f64,
    count: usize,
    local: Option<i64>,
    incomplete: bool,
}

fn add(value: &mut Option<i64>, delta: i64) -> bool {
    let next = value.unwrap_or(0) + delta;
    if next.abs() > MAX_MINOR {
        return false;
    }
    *value = Some(next);
    true
}

#[derive(Default)]
struct Totals {
    rows: BTreeMap<String, Bucket>,
    total: Option<i64>,
    missing: usize,
}

impl Totals {
    fn row(&mut self, code: &str) -> &mut Bucket {
        if !self.rows.contains_key(code) {
            self.rows.insert(code.into(), Bucket::default());
        }
        self.rows.get_mut(code).unwrap()
    }

    // A split payment is converted as a unit. Never show partial currency rows as complete estimates.
    fn convert(&mut self, parts: &[(&str, i64)], target: &str, order: &Value) {
        let price = &order["localPrice"];
        let rates = if price["currency"] == target {
            &price["rates"]
        } else {
            &Value::Null
        };
        let mut total = self.total;
        let mut updates = Vec::with_capacity(parts.len());
        let complete = parts.iter().all(|&(code, minor)| {
            let Some(delta) = exchange::convert_minor(minor, code, target, &rates[code]) else {
                return false;
            };
            if !add(&mut total, delta) {
                return false;
            }
            if let Some((_, amount)) = updates.iter_mut().find(|(c, _)| *c == code) {
                return add(amount, delta);
            }
            let mut amount = self.row(code).local;
            if !add(&mut amount, delta) {
                return false;
            }
            updates.push((code, amount));
            true
        });
        if complete {
            self.total = total;
            for (code, amount) in updates {
                self.row(code).local = amount;
            }
        } else {
            self.missing += 1;
            for &(code, _) in parts {
                self.row(code).incomplete = true;
            }
        }
    }

    fn finish(self) -> Vec<SpendingTotal> {
        self.rows
            .into_iter()
            .filter(|(_, row)| row.minor.is_some() || row.unplayed.is_some())
            .map(|(currency, row)| SpendingTotal {
                currency,
                minor: row.minor,
                discount_minor: row.saved,
                unplayed_minor: row.unplayed,
                average_discount: (row.count > 0).then(|| row.rates / row.count as f64),
                local_minor: if row.incomplete { None } else { row.local },
            })
            .collect()
    }
}

fn date(
    ms: Option<i64>,
    calendar: &mut Calendar<impl FnMut(i32, u32) -> Result<f64, String>>,
) -> Result<Option<(i32, u32)>, String> {
    match ms {
        Some(ms) => calendar.period(ms),
        None => Ok(None),
    }
}

pub(crate) fn report(
    index: &GameIndex,
    year: i32,
    month: u32,
    target: &str,
    calendar: &mut Calendar<impl FnMut(i32, u32) -> Result<f64, String>>,
) -> Result<SpendingReport, String> {
    let recap = target.is_empty();
    let during = |(y, m)| (year == 0 || year == y) && (month == 0 || month == m);
    let mut selected = Totals::default();
    let mut years = BTreeMap::<i32, Totals>::new();
    let mut skipped = 0;
    for order in index.orders.iter() {
        if orders::ignored(order) {
            continue;
        }
        let Some(period) = date(order["orderDate"].as_i64(), calendar)? else {
            skipped += 1;
            continue;
        };
        if recap && !during(period) {
            continue;
        }
        let Some(parts) = money::eligible(order).then(|| money::net(order)).flatten() else {
            skipped += 1;
            continue;
        };
        let mut annual = (!recap).then(|| years.entry(period.0).or_default());
        let include = during(period);
        for &(code, amount) in &parts {
            if include && !add(&mut selected.row(code).minor, amount) {
                skipped += 1;
            }
            if let Some(annual) = &mut annual {
                add(&mut annual.row(code).minor, amount);
            }
        }
        if recap {
            continue;
        }
        let annual = annual.unwrap();
        if include {
            selected.convert(&parts, target, order);
        }
        if year == 0 {
            annual.convert(&parts, target, order);
        }
        for line in items(&order["orderLineItems"]) {
            let Some(price) = money::discount(order, line) else {
                continue;
            };
            if !parts
                .iter()
                .any(|&(code, n)| code == price.currency && n > 0)
            {
                continue;
            }
            let discount = |sum: &mut Totals| {
                let row = sum.row(&price.currency);
                if add(&mut row.saved, price.discount_minor) {
                    row.rates += price.rate;
                    row.count += 1;
                }
            };
            if include {
                discount(&mut selected);
            }
            if year == 0 {
                discount(annual);
            }
        }
    }
    let mut best = BTreeMap::<String, Vec<HourlyCost>>::new();
    if !recap && !index.orders.is_empty() {
        let mut products = HashMap::new();
        for record in index.records.iter() {
            if let Some(id) = record.game["productId"].as_str() {
                *products.entry(id.to_ascii_uppercase()).or_insert(0usize) += 1;
            }
        }
        for (position, record) in index.records.iter().enumerate() {
            let game = &record.game;
            let Some(id) = game["productId"].as_str() else {
                continue;
            };
            if game["owned"] == false
                || (crate::truthy(&game["subscription"]) && game["owned"] != true)
                || products[&id.to_ascii_uppercase()] != 1
            {
                continue;
            }
            let Some(purchase) = orders::purchase(index, game, target, true) else {
                continue;
            };
            let period = date(purchase.order_date, calendar)?;
            let included = period.map_or(year == 0 && month == 0, during);
            let code = purchase.currency;
            if index.rows[position]["played"] != true {
                if included {
                    add(&mut selected.row(&code).unplayed, purchase.paid_minor);
                }
                if year == 0
                    && let Some((y, _)) = period
                    && let Some(annual) = years.get_mut(&y)
                {
                    add(&mut annual.row(&code).unplayed, purchase.paid_minor);
                }
            }
            if included
                && purchase.paid_minor > 0
                && let Some(amount) = purchase.per_hour
            {
                let list = best.entry(code).or_default();
                let at = list.partition_point(|cost| cost.amount <= amount);
                if at < 5 {
                    list.insert(at, HourlyCost { position, amount });
                    list.truncate(5);
                }
            }
        }
    }
    let yearly = years
        .into_iter()
        .rev()
        .map(|(year_key, totals)| YearSpending {
            year: year_key,
            totals: if year == 0 {
                totals.finish()
            } else {
                Vec::new()
            },
        })
        .collect();
    Ok(SpendingReport {
        total: selected.total,
        missing: selected.missing,
        skipped,
        totals: selected.finish(),
        yearly,
        best: best
            .into_iter()
            .map(|(currency, items)| CostRanking { currency, items })
            .collect(),
    })
}

#[cfg(test)]
#[path = "../tests/unit/spending.rs"]
mod tests;
