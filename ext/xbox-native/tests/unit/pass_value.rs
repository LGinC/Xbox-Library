use super::*;
use serde_json::json;

#[test]
fn only_known_pass_lines_contribute_once_per_refund_and_currency() {
    let pass = json!({"productId":products::ULTIMATE,"billingState":"Charged","paidAmount":15,"refundAmount":3});
    let other = json!({"productId":"OTHER","title":"Game Pass bonus","billingState":"Charged","paidAmount":60});
    let index = GameIndex::build(json!({"orders":[
        {"orderDate":10,"orderState":"Purchased","currencyCode":"USD","totalAmount":75,"totalRefundAmount":3,"orderLineItems":[pass,other]},
        {"orderDate":11,"orderState":"Purchased","currencyCode":"JPY","totalAmount":500,"orderLineItems":[{"productId":"cfq7ttc0kgq8","billingState":"Charged"}]},
        {"orderDate":12,"orderState":"Refunded","currencyCode":"USD","totalAmount":15,"totalRefundAmount":15,"orderLineItems":[pass]},
        {"orderDate":13,"orderState":"Purchased","currencyCode":"USD","totalAmount":75,"totalRefundAmount":10,"orderLineItems":[pass,other]},
        {"orderDate":14,"orderState":"Purchased","currencyCode":"USD","totalAmount":60,"orderLineItems":[other]},
        {"orderDate":15,"orderState":"Cancelled","currencyCode":"USD","orderLineItems":[pass]},
        {"orderDate":16,"orderState":"Purchased","currencyCode":"USD","orderLineItems":[pass]}
    ]}));
    let report = history(&index, 10, 15);
    let parts: Vec<_> = report
        .charges
        .iter()
        .map(|c| (c.currency.as_str(), c.minor))
        .collect();
    assert_eq!(parts, [("USD", 1200), ("JPY", 500), ("USD", 0)]);
    assert_eq!(report.incomplete, 1);
    assert!(report.plays.is_empty());
}

#[test]
fn an_unresolved_refund_cannot_be_replaced_with_the_manual_full_charge() {
    let line = json!({"productId":products::PC,"billingState":"Charged","paidAmount":"16.90"});
    let index = GameIndex::build(json!({"orders":[
        {"orderDate":8,"orderState":"Refunded","currencyCode":"USD","orderLineItems":[line]},
        {"orderDate":9,"orderState":"Refunded","currencyCode":"USD","totalRefundAmount":"6.90","orderLineItems":[line]}
    ]}));
    let report = history(&index, 1, 10);
    assert_eq!(report.unresolved_refunds, [8]);
    assert_eq!(report.incomplete, 1);
    assert_eq!(report.charges.len(), 1);
    assert_eq!(report.charges[0].minor, 1000);
}

#[test]
fn an_unallocated_payment_refund_also_blocks_the_manual_renewal() {
    let index = GameIndex::build(json!({"orders":[{
        "orderDate":9, "orderState":"Purchased", "currencyCode":"USD",
        "payments":[{"refundAmount":5}], "orderLineItems":[
            {"productId":products::ULTIMATE, "billingState":"Charged", "paidAmount":15},
            {"productId":"GAME", "billingState":"Charged", "paidAmount":40}
        ]
    }]}));
    let report = history(&index, 1, 10);
    assert_eq!(report.unresolved_refunds, [9]);
    assert!(report.charges.is_empty());
}

#[test]
fn only_complete_sync_intervals_supply_minutes_and_finish_dates_are_scoped() {
    let index = GameIndex::build(json!({
        "games":[{"id":"a","name":"A","owned":false,"minutes":9000},
            {"id":"b","name":"B","lastPlayed":17,"minutes":13000},
            {"id":"c","name":"C","minutes":500,"lastPlayed":4},
            {"id":"d","name":"D","lastPlayed":22}],
        "marks":{"a":{"status":"finished","statusAt":15},"b":{"status":"finished","statusAt":8}},
        "statsPrefs":{"scope":"owned"},
        "activity":{"since":1,"log":[
            {"at":12,"changes":[{"id":"a","minutes":600}]},
            {"at":16,"changes":[{"id":"a","minutes":40}]},
            {"at":20,"changes":[{"id":"a","minutes":30}]},
            {"at":22,"changes":[{"id":"a","minutes":90}]}
        ]}
    }));
    let report = history(&index, 10, 20);
    let plays: Vec<_> = report
        .plays
        .iter()
        .map(|p| (p.id.as_str(), p.minutes, p.finished))
        .collect();
    assert_eq!(plays, [("a", 70, true), ("b", 0, false)]);
    assert_eq!((report.since, report.until), (Some(12), Some(20)));
}

#[test]
fn hidden_licences_exclude_played_bases_but_temporary_access_does_not() {
    let index = GameIndex::build(json!({
        "games":[{"id":"a","productId":"9NBFGKQLMV33","lastPlayed":5},
            {"id":"b","productId":"9NKX70BBCDRN","lastPlayed":5},
            {"id":"c","source":"xbox","owned":true,"lastPlayed":5}],
        "hidden":{"edition":{"game":{"source":"xbox","owned":true,"baseProductIds":["9nbfgkqlmv33"]}},
            "gold":{"game":{"source":"xbox","owned":true,"subscription":"GamesWithGold","productId":"9NKX70BBCDRN"}}}
    }));
    let report = history(&index, 1, 10);
    assert_eq!(
        report
            .plays
            .iter()
            .map(|p| (p.id.as_str(), p.permanent))
            .collect::<Vec<_>>(),
        [("a", true), ("b", false), ("c", true)]
    );
}

#[test]
fn validates_renewal_calendar_amount_and_unique_day_and_game() {
    let row = json!({"date":"2028-02-29","currency":"USD","minor":100});
    let original = json!({"renewals":[row],"confirmed":["t:123"]});
    assert!(valid(&original));
    for (field, value) in [
        ("date", json!("2027-02-29")),
        ("date", json!("2027-01-+3")),
        ("currency", json!("12a")),
        ("minor", json!(-1)),
        ("minor", json!(1.5)),
    ] {
        let mut corrupt = original.clone();
        corrupt["renewals"][0][field] = value;
        assert!(!valid(&corrupt));
    }
    assert!(!valid(&json!({"renewals":[row,row],"confirmed":[]})));
    assert!(!valid(
        &json!({"renewals":[],"confirmed":["t:123","t:123"]})
    ));
    assert!(!valid(&json!({"renewals":[],"confirmed":["__proto__"]})));
}

#[test]
fn expired_and_future_tiers_do_not_inflate_current_coverage() {
    let item = json!({"availableOn":["PC"],"includedWithPassesProductIds":[products::ULTIMATE,products::PREMIUM,products::PC],
    "passMetadataByPassProductId":{
        "CFQ7TTC0KHS0":{"entryDateUTC":"2020-01-01T00:00:00Z","exitDateUTC":"2026-01-01T00:00:00Z"},
        "CFQ7TTC0P85B":{"entryDateUTC":"2027-01-01T00:00:00Z"}
    }});
    let result = offer(
        &item,
        "9NBFGKQLMV33".into(),
        timestamp(&json!("2026-01-01")).unwrap(),
    );
    assert_eq!(result.plans, ["PC"]);
    assert!(result.pc && !result.console && result.price.is_none());
}
