use super::*;
use crate::index::GameIndex;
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
    let orders = [Arc::new(original.clone())];
    let patch = price_patch(&orders, "CNY", [(0, valid.clone())]).unwrap();
    assert_eq!(
        restore_order(&patch.orders[0].1).unwrap()["localPrice"],
        valid
    );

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
        assert!(price_patch(&orders, "CNY", [(0, invalid)]).is_err());
        assert!(orders[0].get("localPrice").is_none());
    }
}

#[test]
fn partial_quotes_only_request_missing_currencies_and_patch_changed_receipts() {
    let mut paid = order("9PP5G1F0C2B6", "0001", 10);
    paid["payments"] = json!([{"currencyCode":"EUR", "paymentAmount":3},
        {"currencyCode":"JPY", "amount":0}, {"currencyCode":"USD", "amount":7}]);
    paid["localPrice"] = price(7120, "2025-11-07");
    assert_eq!(
        missing_codes(&paid, "CNY", paid["orderDate"].as_i64().unwrap()),
        ["EUR"]
    );
    let mut quotes = paid["localPrice"]["rates"].clone();
    quotes["EUR"] = json!({"rate":0.13,"date":"2025-11-10"});
    let enriched = estimate(&paid, "CNY", quotes);
    let orders = [Arc::new(paid), Arc::new(order("9NBLGGH4R315", "0002", 20))];
    assert!(price_patch(&orders, "CNY", [(0, enriched.clone()), (1, json!({}))]).is_err());
    assert!(orders[0]["localPrice"]["rates"]["EUR"].is_null());
    let patch = price_patch(&orders, "CNY", [(0, enriched), (1, Value::Null)]).unwrap();
    assert_eq!(patch.orders.len(), 1);
    assert_eq!(patch.orders[0].0, 0);
    let price = &patch.orders[0].1["localPrice"];
    assert_eq!(
        price["rates"]["USD"],
        orders[0]["localPrice"]["rates"]["USD"]
    );
    assert_eq!(price["rates"]["EUR"]["date"], "2025-11-10");
    assert_eq!(price["totalMinor"], 140);
    assert_eq!(price["lines"], json!([140]));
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
    let mut previous = json!([first, second]);
    previous[0]["localPrice"] = first_price.clone();
    previous[1]["localPrice"] = second_price.clone();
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
    let index = GameIndex::build(json!({"orders":[order("9PP5G1F0C2B6", "0001", 10)]}));
    let cny =
        index.updated(price_patch(&index.orders, "CNY", [(0, price(7120, "2025-11-07"))]).unwrap());
    let euro = json!({"currency":"EUR", "totalMinor":920, "lines":[920],
        "rates":{"USD":{"rate":0.92, "date":"2025-11-07"}}});
    let eur = cny.updated(price_patch(&cny.orders, "EUR", [(0, euro.clone())]).unwrap());
    assert_eq!(eur.orders[0]["localPrice"], euro);
    let cleared = eur.updated(price_patch(&eur.orders, "EUR", [(0, Value::Null)]).unwrap());
    assert!(cleared.orders[0].get("localPrice").is_none());
    assert_eq!(cny.orders[0]["localPrice"]["currency"], "CNY");
}

#[test]
fn conversion_rounds_once_in_target_minor_units() {
    let convert = |n, source, target, rate: &str| {
        let quote: Value = serde_json::from_str(&format!(r#"{{"rate":{rate}}}"#)).unwrap();
        convert_minor(n, source, target, &quote)
    };
    assert_eq!(convert(100, "USD", "CNY", "0.125"), Some(800));
    assert_eq!(convert(1, "USD", "CNY", "0.4"), Some(3));
    assert_eq!(convert(-1, "USD", "CNY", "0.4"), Some(-3));
    assert_eq!(convert(1, "USD", "CNY", "0.40000000000000000001"), Some(2));
    assert_eq!(convert(100, "JPY", "KWD", "400"), Some(250));
    assert_eq!(convert(101, "KWD", "JPY", "0.002"), Some(51));
    assert_eq!(convert(101, "KWD", "JPY", "2e-3"), Some(51));
    assert_eq!(convert(1, "EUR", "USD", "0"), None);
    assert_eq!(convert(1, "EUR", "USD", "-1"), None);
    assert_eq!(convert(1, "EUR", "USD", "1e100"), Some(0));
    assert_eq!(convert(1, "EUR", "USD", "1e-100"), None);
    assert_eq!(convert(9_007_199_254_740_991, "EUR", "USD", "0.5"), None);
    assert_eq!(convert_minor(1, "EUR", "USD", &Value::Null), None);
    assert_eq!(convert_minor(0, "EUR", "USD", &Value::Null), Some(0));
    assert_eq!(convert_minor(1, "EUR", "EUR", &Value::Null), Some(1));
}

#[test]
fn stale_targets_and_receipts_are_rejected_even_for_identical_profiles() {
    let first = GameIndex::build(
        crate::model::open(json!({
            "account": {"xuid":"1"}, "lang":"en", "orders":[order("9PP5G1F0C2B6", "0001", 10)]
        }))
        .unwrap(),
    );
    let rev = first.orders_revision;
    assert!(current(&first, rev, "USD"));
    let mut other = first.snapshot();
    other["lang"] = json!("ja");
    let next = GameIndex::reconcile(other.clone(), Some(&first));
    assert!(!current(&next, rev, "USD"));
    assert!(current(&next, rev, "JPY"));
    other["account"]["xuid"] = json!("2");
    let switched = GameIndex::reconcile(other.clone(), Some(&next));
    assert!(!current(&switched, rev, "JPY"));
    other["settings"]["online"] = json!(false);
    let offline = GameIndex::reconcile(other, Some(&switched));
    assert!(!current(&offline, switched.orders_revision, "JPY"));
}
