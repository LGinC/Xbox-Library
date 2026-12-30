use super::*;
use serde_json::json;

#[test]
fn original_decimals_round_once_to_safe_minor_units() {
    for (raw, currency, expected) in [
        ("1.005", "USD", 101),
        ("-1.005", "USD", -101),
        ("+.5", "JPY", 1),
        ("1.2345", "KWD", 1235),
        ("2.50005", "CLF", 25001),
        ("2.5e-3", "ZZZ", 0),
        ("005E-3", "USD", 1),
        ("1.2e+2", "USD", 12000),
        ("0.0049999999999999999", "USD", 0),
        ("90071992547409.91", "USD", MAX_MINOR),
    ] {
        assert_eq!(
            minor(&json!(raw), currency),
            Some(expected),
            "{raw} {currency}"
        );
    }
    let raw = serde_json::from_str("1.00499999999999999999").unwrap();
    assert_eq!(minor(&raw, "USD"), Some(100));
    for invalid in [
        ".",
        "-",
        "1e",
        "1.2.3",
        "10e100000",
        "1e-999",
        "90071992547409.915",
        "99999999999999999999",
    ] {
        assert_eq!(minor(&json!(invalid), "USD"), None, "{invalid}");
    }
}

#[test]
fn refund_precedence_prevents_double_counting_at_each_level() {
    let mut order = json!({"currencyCode":"USD", "orderState":"Refunded", "totalAmount":10,
        "totalRefundAmount":1, "payments":[{"amount":10,"refundAmount":4}],
        "orderLineItems":[{"refundAmount":-2,"payments":[{"refundAmount":3}]}]});
    assert_eq!(net(&order).unwrap(), [("USD", 900)]);
    order["totalRefundAmount"] = Value::Null;
    assert_eq!(net(&order).unwrap(), [("USD", 800)]);
    order["orderLineItems"][0]["refundAmount"] = Value::Null;
    assert_eq!(net(&order).unwrap(), [("USD", 700)]);
    order["orderLineItems"] = json!([]);
    assert_eq!(net(&order).unwrap(), [("USD", 600)]);
    order["payments"] = Value::Null;
    assert!(net(&order).is_none());
}

#[test]
fn tax_exclusive_discount_prefers_explicit_pre_tax_then_tax_then_list() {
    let order = json!({"orderState":"Purchased", "currencyCode":"USD"});
    let mut line = json!({"billingState":"Charged", "taxType":"TaxesNotIncluded", "paidAmount":10,
        "retailPrice":12, "totalAmountBeforeTax":9, "taxAmount":2, "listPrice":7});
    for (key, saved) in [
        ("totalAmountBeforeTax", 300),
        ("taxAmount", 400),
        ("listPrice", 500),
    ] {
        assert_eq!(discount(&order, &line).unwrap().discount_minor, saved);
        line[key] = Value::Null;
    }
    line["taxAmount"] = json!(11);
    assert!(discount(&order, &line).is_none());
}
