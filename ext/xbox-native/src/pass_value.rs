use std::collections::{HashMap, HashSet};

use nsh_core::{prelude::*, time::unix_ms};
use serde_json::Value;
use time::{Date, Month};

use crate::{
    activity, backup,
    exchange::currency,
    gamepass,
    index::{GameIndex, timestamp},
    library, merge, money,
    money::{items, minor},
    products,
};

fn renewal_date(day: &str) -> Option<Date> {
    if day.len() != 10 || !day.is_ascii() || &day[4..5] != "-" || &day[7..8] != "-" {
        return None;
    }
    let year = day[..4].parse().ok()?;
    let month = Month::try_from(day[5..7].parse::<u8>().ok()?).ok()?;
    let date = Date::from_calendar_date(year, month, day[8..].parse().ok()?).ok()?;
    ((2017..=2099).contains(&year) && date.to_string() == day).then_some(date)
}

/// Profile-local renewals are keyed by calendar day; confirmation is per library game.
pub(crate) fn valid(value: &Value) -> bool {
    let (Some(obj), Some(renewals), Some(ids)) = (
        value.as_object(),
        value["renewals"].as_array(),
        value["confirmed"].as_array(),
    ) else {
        return false;
    };
    let mut days = HashSet::new();
    let mut games = HashSet::new();
    obj.len() == 2
        && renewals.len() <= 500
        && ids.len() <= 2000
        && renewals.iter().all(|row| {
            row.as_object().is_some_and(|o| o.len() == 3)
                && row["date"]
                    .as_str()
                    .and_then(renewal_date)
                    .is_some_and(|date| days.insert(date))
                && row["currency"].as_str().is_some_and(currency)
                && row["minor"]
                    .as_i64()
                    .is_some_and(|n| (1..=1_000_000_000_000).contains(&n))
        })
        && ids.iter().all(|id| {
            id.as_str().is_some_and(|s| {
                backup::safe_key(s) && s.len() <= 512 && !s.trim().is_empty() && games.insert(s)
            })
        })
}

/// One Game Pass payment component in the original currency, net of known refunds.
#[derive(JsObject)]
pub struct PassCharge {
    at: i64,
    currency: String,
    minor: i64,
}

/// Evidence of play, never lifetime counters. An in-progress game may only need a plan check.
#[derive(JsObject)]
pub struct PassPlay {
    id: String,
    permanent: bool,
    minutes: i64,
    played: bool,
    finished: bool,
}

/// Local observations independent of the statistics ownership filter.
#[derive(JsObject)]
pub struct PassHistory {
    plays: Vec<PassPlay>,
    charges: Vec<PassCharge>,
    unresolved_refunds: Vec<i64>,
    incomplete: usize,
    since: Option<i64>,
    until: Option<i64>,
}

fn is_pass(line: &Value) -> bool {
    let Some(id) = line["productId"].as_str() else {
        return false;
    };
    products::PASSES
        .iter()
        .any(|(pass, _)| id.eq_ignore_ascii_case(pass))
}

// With a mixed cart the grand total is not the subscription cost. Only subtract refunds
// allocated to lines, rejecting an unmatched order-wide refund instead of guessing.
fn charges(order: &Value, at: i64) -> Option<Vec<PassCharge>> {
    let lines = items(&order["orderLineItems"]);
    let mut parts = Vec::new();
    let refund = money::first(order, &["totalRefundAmount", "refundAmount"]);
    let full_cart = lines.iter().all(is_pass);
    if full_cart
        && (!money::order_total(order).is_null()
            || !items(&order["payments"]).is_empty()
            || (refund.is_null() && order["orderState"] != "Refunded"))
    {
        if lines.iter().any(|l| {
            !l["billingState"].is_null()
                && !money::charged(&l["billingState"])
                && l["billingState"] != "Refunded"
        }) {
            return None;
        }
        for (code, amount) in money::net(order)? {
            if !currency(code) || amount < 0 {
                return None;
            }
            parts.push(PassCharge {
                at,
                currency: code.into(),
                minor: amount,
            });
        }
    } else {
        let code = order["currencyCode"].as_str().filter(|s| currency(s))?;
        let mut allocated = 0i64;
        for line in lines {
            if line["currencyCode"].as_str().is_some_and(|c| c != code) {
                return None;
            }
            let returned = if !line["refundAmount"].is_null() {
                minor(&line["refundAmount"], code)?.abs()
            } else {
                payment_refunds(line, code)?
            };
            allocated = allocated.checked_add(returned)?;
            if !is_pass(line) {
                continue;
            }
            if !money::charged(&line["billingState"])
                && !(line["billingState"] == "Refunded"
                    && (returned > 0 || full_cart && money::nonzero(refund)))
            {
                return None;
            }
            let paid = minor(money::line_total(line), code)?;
            if paid < returned {
                return None;
            }
            parts.push(PassCharge {
                at,
                currency: code.into(),
                minor: paid - returned,
            });
        }
        let returned = if refund.is_null() {
            payment_refunds(order, code)?
        } else {
            minor(refund, code)?.abs()
        };
        if returned > 0 && returned != allocated {
            if !full_cart || allocated != 0 {
                return None;
            }
            let paid = parts
                .iter()
                .try_fold(0i64, |sum, part| sum.checked_add(part.minor))?;
            if paid < returned || paid > money::MAX_MINOR {
                return None;
            }
            parts.clear();
            parts.push(PassCharge {
                at,
                currency: code.into(),
                minor: paid - returned,
            });
        }
        if order["orderState"] == "Refunded" && returned == 0 && allocated == 0 {
            return None;
        }
    }
    (!parts.is_empty()).then_some(parts)
}

fn payment_refunds(bill: &Value, code: &str) -> Option<i64> {
    let mut sum = 0i64;
    for payment in items(&bill["payments"]) {
        if payment["currencyCode"].as_str().is_some_and(|c| c != code) {
            return None;
        }
        if !payment["refundAmount"].is_null() {
            sum = sum.checked_add(minor(&payment["refundAmount"], code)?.abs())?;
        }
    }
    Some(sum)
}

fn has_refund(bill: &Value) -> bool {
    money::nonzero(&bill["refundAmount"])
        || items(&bill["payments"])
            .iter()
            .any(|payment| money::nonzero(&payment["refundAmount"]))
}

fn history(index: &GameIndex, start: i64, now: i64) -> PassHistory {
    let period = start..=now;
    let mut report = PassHistory {
        plays: Vec::new(),
        charges: Vec::new(),
        unresolved_refunds: Vec::new(),
        incomplete: 0,
        since: None,
        until: None,
    };
    for order in index.orders.iter() {
        if !money::eligible(order) || !items(&order["orderLineItems"]).iter().any(is_pass) {
            continue;
        }
        let Some(at) = order["orderDate"].as_i64().filter(|d| *d > 0) else {
            report.incomplete += 1;
            continue;
        };
        if !period.contains(&at) {
            continue;
        }
        match charges(order, at) {
            Some(parts) => report.charges.extend(parts),
            None => {
                report.incomplete += 1;
                if order["orderState"] == "Refunded"
                    || money::nonzero(&order["totalRefundAmount"])
                    || has_refund(order)
                    || items(&order["orderLineItems"]).iter().any(|line| {
                        is_pass(line) && (line["billingState"] == "Refunded" || has_refund(line))
                    })
                {
                    report.unresolved_refunds.push(at);
                }
            }
        }
    }
    // A sync spanning the start of the window cannot attribute its delta to this period.
    let mut previous = index.rest["activity"]["since"].as_i64();
    let mut minutes = HashMap::<&str, i64>::new();
    for entry in activity::log(index) {
        let Some(at) = entry["at"].as_i64() else {
            continue;
        };
        if let Some(from) = previous
            .replace(at)
            .filter(|d| period.contains(d) && *d < at && at <= now)
        {
            report.since.get_or_insert(from);
            report.until = Some(at);
            for change in activity::deltas(entry) {
                let Some(id) = change["id"].as_str() else {
                    continue;
                };
                let delta = change["minutes"].as_i64().unwrap_or(0);
                if delta > 0
                    || change["achievements"].as_u64().unwrap_or(0) > 0
                    || change["points"].as_u64().unwrap_or(0) > 0
                {
                    let total = minutes.entry(id).or_default();
                    if (0..=money::MAX_MINOR - *total).contains(&delta) {
                        *total += delta;
                    }
                }
            }
        }
    }
    let licences: HashSet<_> = index
        .all_games()
        .filter(|game| merge::permanent_game(game))
        .flat_map(merge::licence_products)
        .filter_map(products::canonical_id)
        .collect();
    for record in index.records.iter() {
        let game = &record.game;
        if game["type"].as_str().is_some_and(|kind| kind != "Game") {
            continue;
        }
        let Some(id) = game["id"].as_str() else {
            continue;
        };
        let mark = &record.fields["marks"];
        let during = |date: &Value| timestamp(date).is_some_and(|at| period.contains(&at));
        let status = mark["status"].as_str();
        let elapsed = minutes.get(id).copied();
        let status_in_period =
            matches!(status, Some("finished" | "playing")) && during(&mark["statusAt"]);
        let played = elapsed.is_some()
            || status_in_period
            || during(&game["lastPlayed"])
            || during(&mark["played"]);
        if played || status == Some("playing") {
            report.plays.push(PassPlay {
                id: id.into(),
                permanent: merge::permanent_game(game)
                    || products::canonical_id(&game["productId"])
                        .is_some_and(|id| licences.contains(id.as_ref())),
                minutes: elapsed.unwrap_or_default(),
                played,
                finished: status == Some("finished") && status_in_period,
            });
        }
    }
    report
}

/// A current public Store offer; neither prices nor plan listings establish a licence.
#[derive(JsObject)]
pub struct PassOffer {
    id: String,
    price: Option<products::StorePrice>,
    console: bool,
    pc: bool,
    plans: Vec<String>,
}

fn offer(item: &Value, id: String, now: i64) -> PassOffer {
    let devices = items(&item["availableOn"]);
    let ids = products::current_pass_ids(item, now);
    let plans = [
        (products::ULTIMATE, "Ultimate"),
        (products::PC, "PC"),
        (products::PREMIUM, "Premium"),
        (products::ESSENTIAL, "Essential"),
    ]
    .into_iter()
    .filter(|(key, _)| ids.contains(key))
    .map(|(_, tier)| tier.to_owned())
    .collect();
    PassOffer {
        id,
        price: products::price(item, now),
        plans,
        console: devices.iter().any(|d| d == "XboxOne" || d == "XboxSeriesX"),
        pc: devices.iter().any(|d| d == "PC"),
    }
}

/// Game Pass value analysis for the active library, plus opt-in public Store lookups.
#[module]
pub struct PassValue;

#[module]
impl PassValue {
    /// Read local play evidence and subscription receipts for the requested library revision.
    pub async fn history(
        library_revision: u32,
        orders_revision: u32,
        start: i64,
        now: i64,
    ) -> Result<PassHistory, String> {
        let snapshot = library::read(|index| {
            (start > 0
                && start <= now
                && index.library_revision == library_revision
                && index.orders_revision == orders_revision)
                .then(|| index.clone())
        })
        .flatten()
        .ok_or("storage.failed")?;
        blocking(move || history(&snapshot, start, now))
            .await
            .map_err(|_| "storage.failed".into())
    }

    /// Check one bounded batch of confirmed games in the selected Store market.
    pub async fn offers(
        token: u32,
        ids: Vec<String>,
        market: String,
    ) -> Result<Vec<PassOffer>, String> {
        library::require_online()?;
        gamepass::cancellable(token, async {
            let items = products::load_market(&ids, &market).await?;
            let mut requested: HashSet<_> = ids
                .into_iter()
                .map(|mut id| {
                    id.make_ascii_uppercase();
                    id
                })
                .collect();
            let now = unix_ms() as i64;
            Ok(items
                .iter()
                .filter_map(|item| {
                    let id = products::canonical_id(&item["productId"])?;
                    Some(offer(item, requested.take(id.as_ref())?, now))
                })
                .collect())
        })
        .await
    }
}

#[cfg(test)]
#[path = "../tests/unit/pass_value.rs"]
mod tests;
