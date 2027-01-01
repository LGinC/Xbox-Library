use super::*;
use serde_json::json;
use std::time::Instant;

fn page(
    index: &mut GameIndex,
    query: &str,
    offset: usize,
    limit: usize,
    target: &str,
    now: i64,
    filters: &Value,
) -> OrderPage {
    super::page(
        index,
        query,
        offset,
        limit,
        target,
        now,
        filters,
        &mut crate::calendar::Calendar::new(crate::calendar::utc_month_start),
    )
    .unwrap()
}

#[test]
fn local_month_filters_keep_cross_year_receipts_and_pagination_aligned() {
    for offset in [8 * 3_600_000, -5 * 3_600_000] {
        let start = crate::calendar::utc_month_start(2027, 1).unwrap() as i64 - offset;
        let orders: Vec<_> = (0..96)
            .map(|i| {
                json!({
                    "orderState":"Purchased", "orderDate":start + (i - 32) * 60_000,
                    "orderLineItems":[{"productId":format!("GAME{i}")}]
                })
            })
            .collect();
        let mut index = GameIndex::build(json!({"orders":orders}));
        let mut calendar = crate::calendar::Calendar::new(|year, month| {
            crate::calendar::utc_month_start(year, month).map(|at| at - offset as f64)
        });
        let filters = json!({"year":2027, "month":1, "sort":"oldest", "timeZone":offset});
        let first = super::page(&mut index, "", 0, 32, "USD", 0, &filters, &mut calendar).unwrap();
        assert_eq!(
            (first.visible, first.total, first.items.len()),
            (96, 64, 32)
        );
        assert_eq!(first.years, [2027, 2026]);
        assert_eq!(first.items[0].order_date, Some(start));
        assert_eq!(first.items[0].order_line_items[0].product_id, "GAME32");
        let second =
            super::page(&mut index, "", 32, 32, "USD", 0, &filters, &mut calendar).unwrap();
        assert_eq!(second.items[0].order_line_items[0].product_id, "GAME64");
        assert_eq!(second.items[31].order_line_items[0].product_id, "GAME95");
        assert!(
            super::page(&mut index, "", 64, 32, "USD", 0, &filters, &mut calendar)
                .unwrap()
                .items
                .is_empty()
        );
        let december = json!({"year":2026, "month":12});
        assert_eq!(
            super::page(&mut index, "", 0, 100, "USD", 0, &december, &mut calendar)
                .unwrap()
                .total,
            32
        );
        let mut failed = crate::calendar::Calendar::new(|_, _| Err("timezone unavailable".into()));
        assert_eq!(
            super::page(
                &mut index,
                "changed",
                0,
                32,
                "USD",
                0,
                &filters,
                &mut failed
            )
            .err()
            .unwrap(),
            "timezone unavailable"
        );
    }
}

#[test]
fn a_qualified_sku_is_scoped_to_the_product_on_the_receipt() {
    let index = GameIndex::build(
        json!({"orders":[{"currencyCode":"USD", "orderState":"Purchased",
        "orderLineItems":[{"productId":"9NBFGKQLMV33", "skuId":"001A", "billingState":"Charged", "paidAmount":12.50}]}]}),
    );
    let mut game = json!({"productId":"9NBFGKQLMV33", "skuIds":["9nbfgkqlmv33/001a"]});
    assert_eq!(
        purchase(&index, &game, "USD", false).unwrap().paid_minor,
        1250
    );
    game["skuIds"][0] = json!("9NKX70BBCDRN/001A");
    assert!(purchase(&index, &game, "USD", true).is_none());
}

#[test]
fn receipts_only_hide_intermediate_states() {
    let visible = [
        "Purchased",
        "Refunded",
        "RefundFailed",
        "ChargedBack",
        "Absense",
        "Abandoned",
        "Canceled",
        "Cancelled",
        "Unknown",
        "",
    ];
    let hidden = ["Editing", "CheckingOut", "Ordered", "Pending"];
    let mut orders: Vec<_> = visible
        .iter()
        .chain(&hidden)
        .map(|state| {
            json!({
                "orderState": state,
                "orderLineItems": [{"title": state, "productId": "GAME", "skuId": "0001"}]
            })
        })
        .collect();
    orders.push(json!({"orderLineItems": [{"title": "Missing state"}]}));
    let mut index = GameIndex::build(json!({"orders": orders}));
    let all = page(&mut index, "", 0, 100, "USD", 0, &Value::Null);
    assert_eq!((all.visible, all.total, all.items.len()), (11, 11, 11));
    assert_eq!(
        all.items
            .iter()
            .map(|item| item.order_state.as_str())
            .collect::<Vec<_>>(),
        visible.into_iter().chain([""]).collect::<Vec<_>>()
    );
    let found = page(&mut index, "absense", 0, 32, "USD", 0, &Value::Null);
    assert_eq!((found.visible, found.total), (11, 1));
    assert_eq!(found.items[0].order_state, "Absense");
    for state in hidden {
        assert_eq!(
            page(&mut index, state, 0, 32, "USD", 0, &Value::Null).total,
            0
        );
    }
}

#[test]
fn paged_receipts_and_purchases_use_the_right_snapshot_and_offsets() {
    let orders: Vec<_> = (0..1000).map(|i| json!({
        "orderState":"Purchased", "orderDate":1_700_000_000_000_i64+i, "currencyCode":"USD", "totalAmount":i,
        "orderLineItems":[{"title":format!("Title {i}"), "productId":format!("GAME{i}"), "skuId":"0001", "billingState":"Charged", "paidAmount":i}]
    })).collect();
    let games: Vec<_> = (0..1000)
        .map(|i| json!({"id":format!("g{i}"), "productId":format!("GAME{i}"), "minutes":60}))
        .collect();
    let mut index = GameIndex::build(json!({"orders":orders,"games":games}));
    let start = Instant::now();
    let first = page(&mut index, "", 0, 32, "USD", 0, &Value::Null);
    let cold = start.elapsed();
    assert_eq!(
        (first.visible, first.total, first.items.len()),
        (1000, 1000, 32)
    );
    let start = Instant::now();
    let last = page(&mut index, "", 992, 32, "USD", 0, &Value::Null);
    let warm = start.elapsed();
    assert_eq!(last.items.len(), 8);
    assert_eq!(last.items[7].amounts[0].minor, 99900);
    let start = Instant::now();
    let found = page(&mut index, "  titLE 99 ", 1, 100, "USD", 0, &Value::Null);
    let search = start.elapsed();
    assert_eq!(
        (found.visible, found.total, found.items.len()),
        (1000, 11, 10)
    );
    assert_eq!(found.items[0].order_line_items[0].product_id, "GAME990");
    assert!(
        page(&mut index, "title 99", 11, 32, "USD", 0, &Value::Null)
            .items
            .is_empty()
    );
    let start = Instant::now();
    assert_eq!(
        index
            .purchase("g999".into(), "USD".into())
            .unwrap()
            .paid_minor,
        99900
    );
    let purchase = start.elapsed();
    let start = Instant::now();
    for i in 0..1000 {
        assert_eq!(
            index
                .purchase(format!("g{i}"), "USD".into())
                .unwrap()
                .paid_minor,
            i * 100
        );
    }
    let repeated = start.elapsed();
    let start = Instant::now();
    std::hint::black_box(
        crate::spending::report(
            &index,
            0,
            0,
            "USD",
            &mut crate::calendar::Calendar::new(crate::calendar::utc_month_start),
        )
        .unwrap(),
    );
    eprintln!(
        "1000 orders: first 32 {cold:?}, last 8 {warm:?}, search {search:?}, first purchase {purchase:?}, 1000 indexed purchases {repeated:?}, spending {:?}",
        start.elapsed()
    );
    let mut next = GameIndex::reconcile(
        json!({"orders":[],"games":[{"id":"g999","productId":"GAME999"}]}),
        Some(&index),
    );
    assert!(next.purchase("g999".into(), "USD".into()).is_none());
    assert_eq!(
        page(&mut next, "title 99", 0, 32, "USD", 0, &Value::Null).total,
        0
    );
    assert_eq!(
        page(&mut index, "title 99", 0, 32, "USD", 0, &Value::Null).total,
        11
    );
}

#[test]
fn receipt_filters_combine_and_keep_global_options() {
    let at = |date| crate::index::timestamp(&json!(date)).unwrap();
    let mut index = GameIndex::build(json!({"orders": [
        {"orderState":"Absense", "orderDate":at("2025-01-01T00:00:00Z"), "currencyCode":"USD",
         "payments":[{"currencyCode":"JPY", "amount":500}],
         "orderLineItems":[{"title":"January game", "productId":"GAME1", "skuId":"0001", "currencyCode":"EUR", "paidAmount":10}]},
        {"orderState":"Purchased", "orderDate":at("2025-02-01T00:00:00Z"), "currencyCode":"USD"},
        {"orderState":"Cancelled", "orderDate":at("2024-12-31T23:59:59Z"), "currencyCode":"EUR"},
        {"orderState":"Canceled", "orderDate":at("2024-12-30T00:00:00Z"), "currencyCode":"EUR"},
        {"payments":[{"currencyCode":"GBP"}], "orderLineItems":[{"payments":[{"currencyCode":"CAD"}]}]},
        {"orderState":"Absense", "orderDate":at("2026-01-01T00:00:00Z"), "currencyCode":"USD",
         "localPrice":{"currency":"CNY", "totalMinor":100}},
        {"orderState":"Pending", "orderDate":at("2023-01-01T00:00:00Z"), "currencyCode":"AUD"}
    ]}));
    let all = page(&mut index, "", 0, 32, "USD", 0, &Value::Null);
    assert_eq!((all.visible, all.total), (6, 6));
    assert_eq!(all.years, [2026, 2025, 2024]);
    assert_eq!(all.states, ["", "Absense", "Cancelled", "Purchased"]);
    assert_eq!(all.currencies, ["CAD", "EUR", "GBP", "JPY", "USD"]);
    for (filters, count) in [
        (json!({"year":2025}), 2),
        (
            json!({"year":2024,"month":12,"state":"Cancelled","currency":"EUR"}),
            2,
        ),
        (json!({"month":1,"state":"Absense"}), 2),
        (
            json!({"year":2025,"month":1,"state":"Absense","currency":"JPY"}),
            1,
        ),
        (json!({"state":"","currency":"CAD"}), 1),
        (json!({"year":2025,"state":""}), 0),
        (json!({"currency":"CNY"}), 0),
        (json!({"month":13}), 0),
    ] {
        let found = page(&mut index, "", 0, 32, "USD", 0, &filters);
        assert_eq!((found.visible, found.total), (6, count), "{filters}");
        assert_eq!(found.years, all.years);
        assert_eq!(found.states, all.states);
        assert_eq!(found.currencies, all.currencies);
    }
    let filters = json!({"year":2025,"state":"Absense","currency":"EUR"});
    assert_eq!(
        page(&mut index, "  JANUARY  ", 0, 32, "USD", 0, &filters).total,
        1
    );
    assert_eq!(
        page(&mut index, "GAME1", 0, 32, "USD", 0, &filters).total,
        1
    );
    assert_eq!(page(&mut index, "0001", 0, 32, "USD", 0, &filters).total, 1);
    assert!(
        page(&mut index, "January", 1, 32, "USD", 0, &filters)
            .items
            .is_empty()
    );
    assert_eq!(
        page(&mut index, "missing", 0, 32, "USD", 0, &filters).visible,
        6
    );
    assert_eq!(page(&mut index, "", 0, 32, "USD", 0, &Value::Null).total, 6);
}

#[test]
fn receipt_date_sorting_is_stable_across_pages_and_keeps_undated_last() {
    let mut orders: Vec<_> = (0..75)
        .map(|i| {
            json!({
                "orderDate": (i % 3 != 0).then_some(1000 + i / 2),
                "orderState": if i % 2 == 0 { "Absense" } else { "Purchased" },
                "orderLineItems": [{"productId":format!("GAME{i}")}]
            })
        })
        .collect();
    orders[1]["orderDate"] = json!(i64::MIN);
    let mut index = GameIndex::build(json!({"orders":orders}));
    for sort in ["newest", "oldest"] {
        let filters = json!({"sort": sort});
        let all = page(&mut index, "", 0, 100, "USD", 0, &filters);
        assert_eq!(all.total, 75);
        assert!(all.items[..50].iter().all(|item| item.order_date.is_some()));
        assert!(all.items[50..].iter().all(|item| item.order_date.is_none()));
        for pair in all.items[..50].windows(2) {
            assert!(if sort == "newest" {
                pair[0].order_date >= pair[1].order_date
            } else {
                pair[0].order_date <= pair[1].order_date
            });
            if pair[0].order_date == pair[1].order_date {
                let id = |item: &Receipt| {
                    item.order_line_items[0].product_id[4..]
                        .parse::<usize>()
                        .unwrap()
                };
                assert!(id(&pair[0]) < id(&pair[1]));
            }
        }
        for offset in [0, 32, 64] {
            let part = page(&mut index, "", offset, 32, "USD", 0, &filters);
            for (a, b) in part.items.iter().zip(all.items.iter().skip(offset)) {
                assert_eq!(
                    a.order_line_items[0].product_id,
                    b.order_line_items[0].product_id
                );
            }
        }
        let selected = page(
            &mut index,
            "",
            0,
            100,
            "USD",
            0,
            &json!({"sort":sort,"state":"Absense"}),
        );
        let ids = |items: &[Receipt]| {
            items
                .iter()
                .map(|item| item.order_line_items[0].product_id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            ids(&selected.items),
            all.items
                .iter()
                .filter(|item| item.order_state == "Absense")
                .map(|item| item.order_line_items[0].product_id.clone())
                .collect::<Vec<_>>()
        );
    }
}
