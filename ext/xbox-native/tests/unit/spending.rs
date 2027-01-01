use super::*;
use serde_json::json;

fn line(id: &str, paid: impl Into<Value>) -> Value {
    json!({"productId":id, "skuId":"1", "billingState":"Charged", "paidAmount":paid.into()})
}

fn order(day: &str, lines: Vec<Value>) -> Value {
    json!({"orderDate":crate::index::timestamp(&json!(day)).unwrap(), "orderState":"Purchased",
        "currencyCode":"USD", "orderLineItems":lines})
}

fn game(id: &str) -> Value {
    json!({"id":id,"productId":id,"skuIds":["1"]})
}

fn utc_report(index: &GameIndex, year: i32, month: u32, target: &str) -> SpendingReport {
    report(
        index,
        year,
        month,
        target,
        &mut Calendar::new(crate::calendar::utc_month_start),
    )
    .unwrap()
}

#[test]
fn sums_by_year_month_and_currency_with_partial_and_full_refunds() {
    let mut first = line("A", "0.10");
    first["discountAmount"] = json!("-0.20");
    let mut partial = order("2026-05-01", vec![line("B", "12.34")]);
    partial["totalAmount"] = json!("12.34");
    partial["totalRefundAmount"] = json!("2.34");
    partial["orderLineItems"][0]["refundAmount"] = json!("2.34");
    let mut returned = order("2026-05-02", vec![line("C", 20)]);
    returned["orderState"] = json!("Refunded");
    returned["totalAmount"] = json!(20);
    returned["totalRefundAmount"] = json!(20);
    let index = GameIndex::build(
        json!({"orders":[order("2025-01-03",vec![first]), order("2025-01-04",vec![line("D","0.20")]),
        partial, returned, {"orderState":"Pending","totalAmount":999}]}),
    );
    let all = utc_report(&index, 0, 0, "USD");
    assert_eq!(all.skipped, 0);
    assert_eq!(all.total, Some(1030));
    assert_eq!(
        all.yearly.iter().map(|row| row.year).collect::<Vec<_>>(),
        [2026, 2025]
    );
    let old = &all.yearly[1].totals[0];
    assert_eq!(
        (old.minor, old.discount_minor, old.average_discount),
        (Some(30), Some(20), Some(2000.0 / 30.0))
    );
    assert_eq!(utc_report(&index, 2026, 5, "").totals[0].minor, Some(1000));
    assert!(utc_report(&index, 2026, 1, "").totals.is_empty());
}

#[test]
fn distinguishes_zero_from_unknown_and_excludes_played_games() {
    let mut full = line("FULL", 14);
    full["discountAmount"] = json!(3);
    let mut yen = order("2026-02-02", vec![line("PLAYED", 500)]);
    yen["currencyCode"] = json!("JPY");
    let mut played = game("PLAYED");
    played["minutes"] = json!(60);
    let index = GameIndex::build(json!({"games":[game("FREE"),game("FULL"),played],"orders":[
        order("2025-01-01",vec![line("FREE",0)]),order("2026-02-01",vec![full]),yen]}));
    let all = utc_report(&index, 0, 0, "USD");
    let jpy = &all.totals[0];
    assert_eq!(
        (
            jpy.minor,
            jpy.discount_minor,
            jpy.unplayed_minor,
            jpy.average_discount
        ),
        (Some(500), None, None, None)
    );
    let usd = &all.totals[1];
    assert_eq!(
        (
            usd.minor,
            usd.discount_minor,
            usd.unplayed_minor,
            usd.average_discount
        ),
        (Some(1400), Some(300), Some(1400), Some(300.0 / 17.0))
    );
    let free = &all.yearly[1].totals[0];
    assert_eq!(
        (
            free.minor,
            free.discount_minor,
            free.unplayed_minor,
            free.average_discount
        ),
        (Some(0), None, Some(0), None)
    );
}

#[test]
fn mixed_payments_stay_separate_and_incomplete_orders_are_skipped() {
    let mut euro = line("B", "5.25");
    euro["currencyCode"] = json!("EUR");
    let mut mixed = order("2026-01-01", vec![line("A", 10), euro]);
    mixed["totalAmount"] = json!("15.25");
    let mut split = order("2026-01-02", vec![line("C", Value::Null)]);
    split["currencyCode"] = Value::Null;
    split["payments"] =
        json!([{"currencyCode":"USD","amount":"1.10"},{"currencyCode":"JPY","amount":600}]);
    let mut refunded = order("2026-01-04", vec![line("E", 10)]);
    refunded["orderState"] = json!("Refunded");
    refunded["totalAmount"] = json!(10);
    let index = GameIndex::build(
        json!({"orders":[mixed,split,order("2026-01-03",vec![line("D",Value::Null)]),refunded,{"orderState":"Cancelled"}]}),
    );
    let all = utc_report(&index, 0, 0, "USD");
    assert_eq!(all.skipped, 2);
    assert_eq!(
        all.totals
            .iter()
            .map(|r| (r.currency.as_str(), r.minor.unwrap()))
            .collect::<Vec<_>>(),
        [("EUR", 525), ("JPY", 600), ("USD", 1110)]
    );
    assert_eq!((all.missing, all.total), (2, None));
}

#[test]
fn purchase_match_excludes_duplicate_products_refunds_and_subscriptions() {
    let mut kwd = line("B", "1.2345");
    kwd["currencyCode"] = json!("KWD");
    let mut refunded = line("D", 9);
    refunded["payments"] = json!([{"currencyCode":"USD","refundAmount":2}]);
    let mut played = game("B");
    played["minutes"] = json!(60);
    let index = GameIndex::build(
        json!({"games":[game("A"),played,game("C"),{"id":"copy","productId":"C"},game("D"),
        {"id":"E","productId":"E","owned":false,"subscription":"GamePass"}],"orders":[
        order("2026-02-01",vec![line("A","1.005"),kwd,line("C",9),refunded,line("E",9)])]}),
    );
    let all = utc_report(&index, 0, 0, "USD");
    assert_eq!(all.totals[1].unplayed_minor, Some(101));
    assert_eq!(all.best[0].currency, "KWD");
    assert_eq!(
        (all.best[0].items[0].position, all.best[0].items[0].amount),
        (1, 1.235)
    );
    assert!(index.purchase("D".into(), "USD".into()).is_none());
}

#[test]
fn owned_sku_counts_once_and_an_unknown_later_refund_invalidates_attribution() {
    let mut different = line("A", 30);
    different["skuId"] = json!("2");
    let mut refund = order("2026-03-01", vec![line("B", 20)]);
    refund["totalAmount"] = json!(20);
    refund["orderLineItems"][0]["billingState"] = json!("Refunded");
    let index = GameIndex::build(json!({"games":[game("A"),game("B"),game("C")],"orders":[
        order("2026-02-01",vec![line("A",10),different,line("B",20)]),refund]}));
    let all = utc_report(&index, 0, 0, "USD");
    assert_eq!(all.skipped, 1);
    assert_eq!(all.totals[0].unplayed_minor, Some(1000));
    assert_eq!(
        index.purchase("B".into(), "USD".into()).unwrap().paid_minor,
        2000
    );
}

#[test]
fn discount_averages_count_eligible_skus_not_orders_or_months() {
    let mut jan = order(
        "2025-01-01",
        vec![
            line("SALE", 30),
            line("FULL", 10),
            line("CODE", 0),
            line("UNKNOWN", 2),
            line("VOID", 10),
        ],
    );
    jan["totalAmount"] = json!(42);
    let lines = &mut jan["orderLineItems"];
    lines[0]["retailPrice"] = json!(30);
    lines[0]["quantity"] = json!(2);
    lines[1]["retailPrice"] = json!(10);
    lines[2]["retailPrice"] = json!(100);
    lines[3]["listPrice"] = json!(2);
    lines[4]["billingState"] = json!("Cancelled");
    lines[4]["discountAmount"] = json!(50);
    let mut tax = line("TAX", "8.80");
    tax["retailPrice"] = json!(10);
    tax["isTaxIncluded"] = json!(false);
    tax["taxAmount"] = json!("0.80");
    let mut refund = order("2025-03-01", vec![line("REFUND", 20)]);
    refund["totalAmount"] = json!(20);
    refund["totalRefundAmount"] = json!(5);
    refund["orderLineItems"][0]["retailPrice"] = json!(30);
    let index = GameIndex::build(json!({"orders":[jan,order("2025-02-01",vec![tax]),refund]}));
    let usd = &utc_report(&index, 2025, 0, "USD").totals[0];
    assert_eq!(
        (usd.minor, usd.discount_minor, usd.average_discount),
        (Some(6580), Some(3200), Some(70.0 / 3.0))
    );
    assert_eq!(
        utc_report(&index, 2025, 1, "USD").totals[0].average_discount,
        Some(25.0)
    );
    assert_eq!(
        utc_report(&index, 2025, 3, "USD").totals[0].average_discount,
        None
    );
}

#[test]
fn split_payments_and_invalid_original_prices_never_inflate_savings() {
    let mut split = order("2025-01-01", vec![line("JPY", 300), line("USD", 3)]);
    split["currencyCode"] = Value::Null;
    split["payments"] = json!([{"currencyCode":"JPY","amount":200},{"currencyCode":"JPY","amount":100},{"currencyCode":"USD","amount":3}]);
    for (i, code, price) in [(0, "JPY", 500), (1, "USD", 4)] {
        split["orderLineItems"][i]["currencyCode"] = json!(code);
        split["orderLineItems"][i]["retailPrice"] = json!(price);
    }
    let mut bad = order("2025-01-01", vec![line("BAD", 4), line("QTY", 5)]);
    bad["orderLineItems"][0]["retailPrice"] = json!(3);
    bad["orderLineItems"][1]["retailPrice"] = json!(15);
    bad["orderLineItems"][1]["quantity"] = json!(0);
    let mut free = order("2025-01-01", vec![line("FREE", 20)]);
    free["totalAmount"] = json!(0);
    free["orderLineItems"][0]["retailPrice"] = json!(80);
    let index = GameIndex::build(json!({"orders":[split,bad,free]}));
    let all = utc_report(&index, 0, 0, "USD");
    assert_eq!(
        all.totals
            .iter()
            .map(|r| (r.minor, r.discount_minor, r.average_discount))
            .collect::<Vec<_>>(),
        [
            (Some(300), Some(200), Some(40.0)),
            (Some(1200), Some(100), Some(25.0))
        ]
    );
}

#[test]
fn spending_uses_local_month_and_year_for_totals_and_unplayed() {
    let index = GameIndex::build(json!({"games":[game("A"),game("B")],"orders":[
        order("2026-12-31T20:00:00Z", vec![line("A", 10)]),
        order("2027-01-01T04:00:00Z", vec![line("B", 20)])
    ]}));
    for (offset, year, month) in [(8, 2027, 1), (-8, 2026, 12)] {
        let mut calendar = Calendar::new(|year, month| {
            crate::calendar::utc_month_start(year, month)
                .map(|at| at - f64::from(offset) * 3_600_000.0)
        });
        let selected = report(&index, year, month, "", &mut calendar).unwrap();
        assert_eq!(selected.totals[0].minor, Some(3000));
        let all = report(&index, 0, 0, "USD", &mut calendar).unwrap();
        assert_eq!(all.yearly.len(), 1);
        assert_eq!(all.yearly[0].year, year);
        assert_eq!(all.yearly[0].totals[0].unplayed_minor, Some(3000));
    }
    let mut failing = Calendar::new(|_, _| Err("calendar failed".into()));
    assert!(report(&index, 0, 0, "USD", &mut failing).is_err());
}
