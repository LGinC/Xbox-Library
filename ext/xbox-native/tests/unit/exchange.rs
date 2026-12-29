use super::*;
use serde_json::json;

fn order(product: &str, sku: &str, paid: i64) -> Value {
    crate::backcompat::order_summary(&json!({
        "orderDate": "2025-11-10", "orderState": "Purchased", "currencyCode": "USD", "totalAmount": paid,
        "orderLineItems": [{"productId": product, "skuId": sku, "billingState": "Charged", "paidAmount": paid}]
    }))
    .unwrap()
}

fn price(total: i64, date: &str) -> Value {
    json!({"currency":"CNY", "totalMinor":total, "lines":[total],
        "rates":{"USD":{"rate":7.12, "date":date}}})
}

#[test]
fn invalid_prices_are_rejected_and_never_restored() {
    let original = order("9PP5G1F0C2B6", "0001", 10);
    let valid = price(7120, "2025-10-27");
    let mut orders = json!([original.clone()]);
    save(&mut orders, "CNY", &json!([valid.clone()])).unwrap();
    assert_eq!(restore_order(&orders[0]).unwrap()["localPrice"], valid);

    let mut private_price = price(7120, "2025-11-07");
    private_price["paymentInstrument"] = json!("private-payment");
    let mut private_rate = price(7120, "2025-11-07");
    private_rate["rates"]["USD"]["accountNumber"] = json!("private-account");
    let mut bad_currency = price(7120, "2025-11-07");
    bad_currency["currency"] = json!("CNY1");
    let mut bad_rate = price(7120, "2025-11-07");
    bad_rate["rates"]["USD"]["rate"] = json!(0);
    let mut bad_minor = price(7120, "2025-11-07");
    bad_minor["totalMinor"] = json!(9_007_199_254_740_992_i64);
    let mut bad_lines = price(7120, "2025-11-07");
    bad_lines["lines"] = json!([1, 2]);
    for invalid in [
        private_price,
        private_rate,
        bad_currency,
        bad_rate,
        bad_minor,
        bad_lines,
        price(7120, "2025-11-25"),
        price(7120, "2025-10-26"),
        price(7120, "2025-02-30"),
    ] {
        let mut raw = original.clone();
        raw["localPrice"] = invalid.clone();
        let restored = restore_order(&raw).unwrap();
        assert!(restored.get("localPrice").is_none());
        assert!(!restored.to_string().contains("private-"));
        let mut fresh = json!([original.clone()]);
        assert!(save(&mut fresh, "CNY", &json!([invalid])).is_err());
        assert!(fresh[0].get("localPrice").is_none());
    }
}

#[test]
fn rates_within_two_weeks_of_the_order_day_are_restored() {
    let original = order("9PP5G1F0C2B6", "0001", 10);
    for date in ["2025-10-27", "2025-11-10", "2025-11-24"] {
        let mut raw = original.clone();
        raw["localPrice"] = price(7120, date);
        let restored = restore_order(&raw).unwrap();
        assert_eq!(restored["localPrice"], raw["localPrice"]);
    }
}

#[test]
fn refresh_reuses_only_matching_receipts_when_order_changes() {
    let first = order("9PP5G1F0C2B6", "0001", 10);
    let second = order("9NBLGGH4R315", "0002", 20);
    let first_price = price(7120, "2025-11-07");
    let second_price = price(14240, "2025-11-07");
    let mut previous = json!([first.clone(), second.clone()]);
    save(
        &mut previous,
        "CNY",
        &json!([first_price.clone(), second_price.clone()]),
    )
    .unwrap();
    let mut changed_paid = first.clone();
    changed_paid["orderLineItems"][0]["paidAmount"] = json!(11);
    let mut refreshed = vec![
        second,
        changed_paid,
        first,
        order("9NBLGGH4R315", "9999", 20),
    ];
    retain_prices(&previous, &mut refreshed);
    assert_eq!(refreshed[0]["localPrice"], second_price);
    assert!(refreshed[1].get("localPrice").is_none());
    assert_eq!(refreshed[2]["localPrice"], first_price);
    assert!(refreshed[3].get("localPrice").is_none());
}

#[test]
fn saving_a_new_currency_replaces_the_previous_conversion_and_null_clears_it() {
    let mut orders = json!([order("9PP5G1F0C2B6", "0001", 10)]);
    save(&mut orders, "CNY", &json!([price(7120, "2025-11-07")])).unwrap();
    let euro = json!({"currency":"EUR", "totalMinor":920, "lines":[920],
        "rates":{"USD":{"rate":0.92, "date":"2025-11-07"}}});
    save(&mut orders, "EUR", &json!([euro.clone()])).unwrap();
    assert_eq!(orders[0]["localPrice"], euro);
    save(&mut orders, "EUR", &json!([null])).unwrap();
    assert!(orders[0].get("localPrice").is_none());
}
