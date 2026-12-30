use nsh_core::prelude::JsObject;
use serde_json::Value;

pub(crate) const MAX_MINOR: i64 = 9_007_199_254_740_991;

// Non-default currency fraction digits used by Intl.NumberFormat. Unknown codes use two.
pub(crate) fn digits(code: &str) -> u32 {
    match code {
        "BIF" | "BYR" | "CLP" | "DJF" | "GNF" | "ISK" | "JPY" | "KMF" | "KRW" | "PYG" | "RWF"
        | "UGX" | "UYI" | "VND" | "VUV" | "XAF" | "XOF" | "XPF" => 0,
        "BHD" | "IQD" | "JOD" | "KWD" | "LYD" | "OMR" | "TND" => 3,
        "CLF" => 4,
        _ => 2,
    }
}

fn decimal(value: &Value) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .or_else(|| value.as_number().map(|n| n.as_str()))
}

// Keep the original decimal lexeme (including exponents) until the single half-up rounding.
pub(crate) fn minor(raw: &Value, code: &str) -> Option<i64> {
    let text = decimal(raw)?;
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    let (base, exponent) = match unsigned.split_once(['e', 'E']) {
        Some((base, power)) => (base, power.parse::<i32>().ok()?),
        None => (unsigned, 0),
    };
    let (whole, fraction) = base.split_once('.').unwrap_or((base, ""));
    let len = whole.len() + fraction.len();
    let shift = exponent
        .checked_add(digits(code) as i32)?
        .checked_sub(fraction.len() as i32)?;
    if len == 0 || !(-320..=320).contains(&shift) {
        return None;
    }
    let cut = len as i32 + shift;
    let mut result = 0i64;
    for (i, ch) in whole.bytes().chain(fraction.bytes()).enumerate() {
        if !ch.is_ascii_digit() {
            return None;
        }
        if (i as i32) < cut {
            result = result * 10 + i64::from(ch - b'0');
        } else if i as i32 == cut && ch >= b'5' {
            result += 1;
        }
        if result > MAX_MINOR {
            return None;
        }
    }
    if shift > 0 && result != 0 {
        result = result.checked_mul(10i64.checked_pow(shift as u32)?)?;
    }
    (result <= MAX_MINOR).then_some(if text.starts_with('-') {
        -result
    } else {
        result
    })
}

pub(crate) fn items(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub(crate) fn first<'a>(value: &'a Value, keys: &[&str]) -> &'a Value {
    keys.iter()
        .find_map(|key| value.get(*key).filter(|v| !v.is_null()))
        .unwrap_or(&Value::Null)
}

pub(crate) fn line_total(line: &Value) -> &Value {
    first(line, &["paidAmount", "totalAmount", "totalPrice", "amount"])
}

pub(crate) fn order_total(order: &Value) -> &Value {
    first(
        order,
        &["totalAmount", "totalPrice", "paidAmount", "amount"],
    )
}

pub(crate) fn charged(status: &Value) -> bool {
    matches!(status.as_str(), Some("Purchased" | "Charged"))
}

pub(crate) fn eligible(order: &Value) -> bool {
    charged(&order["orderState"]) || order["orderState"] == "Refunded"
}

pub(crate) fn needs_estimate(
    order: &Value,
    code: &str,
    raw: &Value,
    target: &str,
    now: i64,
) -> bool {
    eligible(order)
        && order["orderDate"]
            .as_i64()
            .is_some_and(|ms| ms.div_euclid(86_400_000) <= now.div_euclid(86_400_000))
        && code.len() == 3
        && code != target
        && minor(raw, code).is_some_and(|n| n != 0)
}

pub(crate) fn nonzero(value: &Value) -> bool {
    !value.is_null()
        && decimal(value).is_none_or(|s| {
            s.split(['e', 'E'])
                .next()
                .unwrap_or_default()
                .bytes()
                .any(|c| matches!(c, b'1'..=b'9'))
        })
}

pub(crate) fn purchase_currency<'a>(order: &'a Value, line: &'a Value) -> Option<&'a str> {
    let code = line["currencyCode"]
        .as_str()
        .or_else(|| order["currencyCode"].as_str())?;
    let payments = if line["payments"].is_null() && line["currencyCode"].is_null() {
        &order["payments"]
    } else {
        &line["payments"]
    };
    if nonzero(&line["refundAmount"])
        || nonzero(&order["refundAmount"])
        || nonzero(&order["totalRefundAmount"])
        || items(payments).iter().any(|p| {
            p["currencyCode"].as_str().is_some_and(|c| c != code) || nonzero(&p["refundAmount"])
        })
        || items(&order["payments"])
            .iter()
            .any(|p| nonzero(&p["refundAmount"]))
    {
        return None;
    }
    Some(code)
}

#[derive(JsObject)]
pub struct ItemDiscount {
    pub currency: String,
    pub quantity: i64,
    pub original_minor: i64,
    pub discount_minor: i64,
    pub rate: f64,
}

pub(crate) fn discount(order: &Value, line: &Value) -> Option<ItemDiscount> {
    if !charged(&order["orderState"]) || !charged(&line["billingState"]) {
        return None;
    }
    let currency = purchase_currency(order, line)?;
    let quantity = if line["quantity"].is_null() {
        1
    } else {
        line["quantity"].as_i64()?
    };
    let total = order_total(order);
    if !(1..=MAX_MINOR).contains(&quantity)
        || (!total.is_null() && (!nonzero(total) || decimal(total)?.starts_with('-')))
    {
        return None;
    }
    let paid = minor(line_total(line), currency)?;
    if paid <= 0 {
        return None;
    }
    let charged = if line["isTaxIncluded"] == false || line["taxType"] == "TaxesNotIncluded" {
        if let Some(pre_tax) = minor(&line["totalAmountBeforeTax"], currency) {
            pre_tax
        } else if let Some(tax) = minor(&line["taxAmount"], currency) {
            paid - tax
        } else if let Some(list) = minor(&line["listPrice"], currency) {
            list.checked_mul(quantity)?
        } else {
            paid
        }
    } else {
        paid
    };
    if !(1..=paid).contains(&charged) {
        return None;
    }
    let original = match minor(&line["retailPrice"], currency) {
        Some(retail) => retail.checked_mul(quantity)?,
        None => charged + minor(&line["discountAmount"], currency)?.abs(),
    };
    if !(charged..=MAX_MINOR).contains(&original) {
        return None;
    }
    let saved = original - charged;
    Some(ItemDiscount {
        currency: currency.to_owned(),
        quantity,
        original_minor: original,
        discount_minor: saved,
        rate: saved as f64 * 100.0 / original as f64,
    })
}

fn refund<'a>(
    parts: impl Iterator<Item = &'a Value>,
    currency: &str,
    required: bool,
) -> Option<i64> {
    let mut total = None;
    for part in parts.filter(|v| !v.is_null()) {
        let next = total.unwrap_or(0) + minor(part, currency)?.abs();
        if next > MAX_MINOR {
            return None;
        }
        total = Some(next);
    }
    total.or_else(|| (!required).then_some(0))
}

fn line_refunds(line: &Value) -> impl Iterator<Item = &Value> {
    let direct = line.get("refundAmount").filter(|v| !v.is_null());
    let payments = if direct.is_none() {
        items(&line["payments"])
    } else {
        &[]
    };
    direct
        .into_iter()
        .chain(payments.iter().filter_map(|p| p.get("refundAmount")))
}

// Use exactly one level for refunds. Amounts repeated on the order, lines and payments are not additive.
pub(crate) fn net(order: &Value) -> Option<Vec<(&str, i64)>> {
    let currency = order["currencyCode"].as_str();
    let lines = items(&order["orderLineItems"]);
    let payments = items(&order["payments"]);
    let same = |p: &Value| p["currencyCode"].is_null() || p["currencyCode"].as_str() == currency;
    let total = order_total(order);
    let refunded = order["orderState"] == "Refunded";
    let raw = first(order, &["totalRefundAmount", "refundAmount"]);
    if let Some(code) = currency
        && !total.is_null()
        && payments.iter().all(same)
        && lines
            .iter()
            .all(|l| same(l) && items(&l["payments"]).iter().all(same))
    {
        let paid = minor(total, code).filter(|n| *n >= 0)?;
        let required = refunded || lines.iter().any(|l| l["billingState"] == "Refunded");
        let returned = if !raw.is_null() {
            minor(raw, code)?.abs()
        } else if lines.iter().flat_map(line_refunds).any(|v| !v.is_null()) {
            refund(lines.iter().flat_map(line_refunds), code, required)?
        } else {
            refund(payments.iter().map(|p| &p["refundAmount"]), code, required)?
        };
        return Some(vec![(code, paid - returned)]);
    }
    if (nonzero(&order["totalRefundAmount"]) || nonzero(&order["refundAmount"]))
        && !payments.iter().any(|p| !p["refundAmount"].is_null())
    {
        return None;
    }
    if !payments.is_empty() {
        return payments
            .iter()
            .map(|p| {
                let code = p["currencyCode"].as_str().or(currency)?;
                let paid =
                    minor(first(p, &["paymentAmount", "amount"]), code).filter(|n| *n >= 0)?;
                Some((
                    code,
                    paid - refund(std::iter::once(&p["refundAmount"]), code, refunded)?,
                ))
            })
            .collect();
    }
    if lines.is_empty() {
        return None;
    }
    lines
        .iter()
        .map(|line| {
            let code = line["currencyCode"].as_str().or(currency)?;
            let returned = line["billingState"] == "Refunded";
            if (!charged(&line["billingState"]) && !returned)
                || items(&line["payments"])
                    .iter()
                    .any(|p| p["currencyCode"].as_str().is_some_and(|c| c != code))
            {
                return None;
            }
            let paid = minor(line_total(line), code).filter(|n| *n >= 0)?;
            Some((code, paid - refund(line_refunds(line), code, returned)?))
        })
        .collect()
}

#[cfg(test)]
#[path = "../tests/unit/money.rs"]
mod tests;
