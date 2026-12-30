use super::*;
use nsh_core::platform::HttpBody;

#[test]
fn browse_encodes_sort_and_keeps_the_opaque_cursor() {
    assert!(request("unknown", "", "US").is_err());
    assert!(request("deals", "bad\ncursor", "US").is_err());
    assert!(request("deals", "", "US&market=HK").is_err());
    for (key, sort) in [
        ("deals", "DiscountPercentage desc"),
        ("popular", "MostPopular desc"),
        ("wishlisted", "WishlistCountTotal desc"),
        ("newest", "ReleaseDate desc"),
    ] {
        let req = request(key, "a+b/c==", "JP").unwrap();
        assert!(req.url.ends_with("?locale=ja-JP"));
        let HttpBody::Bytes(bytes) = req.body else {
            panic!("missing browse request body")
        };
        let body = serde_json::from_slice::<Value>(&bytes).unwrap();
        assert_eq!(body["EncodedCT"], "a+b/c==");
        let filters = STANDARD.decode(body["Filters"].as_str().unwrap()).unwrap();
        let filters = serde_json::from_slice::<Value>(&filters).unwrap();
        assert_eq!(filters["orderby"]["choices"][0]["id"], sort);
        assert_eq!(
            body["ChannelId"] == "DynamicChannel.newgames",
            key == "newest"
        );
        assert_eq!(
            filters["Price"]["choices"][0]["id"] == "OnSale",
            key == "deals"
        );
    }
}

#[test]
fn rankings_follow_the_channel_and_exclude_expired_or_private_deals() {
    let now = products::utc_date(&json!("2026-12-29T00:00:00Z")).unwrap();
    let item = |id: &str| {
        json!({"productId":id,"title":"Game","preferredSkuId":"0010",
            "specificPrices":{"purchaseable":[{"skuId":"0010","listPrice":5,"msrp":20,
            "discountPercentage":75,"currency":"USD","eligibilityInfo":{"eligibility":"None"},
            "availabilityActions":["Purchase"],"endDateUtc":"01/01/2027 09:59:59"}]}})
    };
    let mut catalog = json!({
        "channels":{"LIST":{"products":[{"productId":"AAAAAAAAAAAA"},{"productId":"BBBBBBBBBBBB"},
            {"productId":"CCCCCCCCCCCC"},{"productId":"DDDDDDDDDDDD"}],"encodedCT":"next"}},
        "productSummaries":[item("DDDDDDDDDDDD"), item("BBBBBBBBBBBB"), item("aaaaaaaaaaaa"),
            item("EEEEEEEEEEEE"), item("CCCCCCCCCCCC")]
    });
    let rows = &mut catalog["productSummaries"];
    rows[1]["specificPrices"]["purchaseable"][0]["endDateUtc"] = json!("12/29/2026 00:00:00");
    rows[4]["specificPrices"]["purchaseable"][0]["eligibilityInfo"]["eligibility"] =
        json!("GamePass");
    let page = ranking(&catalog, "deals", "", now).unwrap();
    assert_eq!(page.next, "next");
    assert_eq!(page.count, 4);
    assert_eq!(
        page.games
            .iter()
            .map(|g| (g.id.as_str(), g.position))
            .collect::<Vec<_>>(),
        [("AAAAAAAAAAAA", 0), ("DDDDDDDDDDDD", 3)]
    );
    assert!(ranking(&catalog, "popular", "next", now).is_err());
    let full = &mut catalog["productSummaries"][0]["specificPrices"]["purchaseable"][0];
    full["listPrice"] = json!(20);
    full["discountPercentage"] = json!(0);
    let page = ranking(&catalog, "deals", "", now).unwrap();
    assert_eq!(page.next, "next");
    assert_eq!(page.games.len(), 1);
    catalog["productSummaries"][0]["releaseDate"] = json!("2027-01-01T00:00:00Z");
    catalog["productSummaries"][1]["releaseDate"] = json!("2026-12-28T12:00:00Z");
    let releases = ranking(&catalog, "newest", "", now).unwrap();
    assert_eq!(releases.games.len(), 1);
    assert_eq!(releases.games[0].id, "BBBBBBBBBBBB");
}
