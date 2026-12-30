use super::*;
use serde_json::json;
use std::time::Instant;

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
    let first = page(&mut index, "", 0, 32, "USD", 0);
    let cold = start.elapsed();
    assert_eq!(
        (first.visible, first.total, first.items.len()),
        (1000, 1000, 32)
    );
    let start = Instant::now();
    let last = page(&mut index, "", 992, 32, "USD", 0);
    let warm = start.elapsed();
    assert_eq!(last.items.len(), 8);
    assert_eq!(last.items[7].amounts[0].minor, 99900);
    let start = Instant::now();
    let found = page(&mut index, "  titLE 99 ", 1, 100, "USD", 0);
    let search = start.elapsed();
    assert_eq!(
        (found.visible, found.total, found.items.len()),
        (1000, 11, 10)
    );
    assert_eq!(found.items[0].order_line_items[0].product_id, "GAME990");
    assert!(
        page(&mut index, "title 99", 11, 32, "USD", 0)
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
    std::hint::black_box(index.spending(0, 0, "USD".into()));
    eprintln!(
        "1000 orders: first 32 {cold:?}, last 8 {warm:?}, search {search:?}, first purchase {purchase:?}, 1000 indexed purchases {repeated:?}, spending {:?}",
        start.elapsed()
    );
    let mut next = GameIndex::reconcile(
        json!({"orders":[],"games":[{"id":"g999","productId":"GAME999"}]}),
        Some(&index),
    );
    assert!(next.purchase("g999".into(), "USD".into()).is_none());
    assert_eq!(page(&mut next, "title 99", 0, 32, "USD", 0).total, 0);
    assert_eq!(page(&mut index, "title 99", 0, 32, "USD", 0).total, 11);
}
