use super::*;
use serde_json::json;

const ID: &str = "9NBFGKQLMV33";

fn now() -> i64 {
    utc_date(&json!("2026-12-29T00:00:00Z")).unwrap()
}

fn offer() -> Value {
    json!({"skuId":"0010", "listPrice":14.99, "msrp":49.99, "currency":"USD", "hasXPriceOffer":false,
        "eligibilityInfo":{"eligibility":"None"}, "availabilityActions":["Details", "Purchase"],
        "endDateUtc":"01/01/2027 09:59:59"})
}

fn product(offers: Vec<Value>) -> Value {
    json!({"productId":ID, "preferredSkuId":"0010", "specificPrices":{"purchaseable":offers}})
}

#[test]
fn anonymous_post_rejects_invalid_batches_and_malformed_summaries() {
    use nsh_core::platform::HttpBody;
    for ids in [vec![], vec!["bad".into()], vec![ID.into(); 51]] {
        assert!(request(&ids, "US").is_err());
    }
    let req = request(&[ID.into()], "US").unwrap();
    assert_eq!(req.method, "POST");
    assert_eq!(
        req.url,
        "https://emerald.xboxservices.com/xboxcomfd/products?locale=en-US"
    );
    assert!(
        req.headers
            .contains(&("Content-Type".into(), "application/json".into()))
    );
    assert!(
        req.headers
            .contains(&("MS-CV".into(), "XboxLibrary.1.0".into()))
    );
    assert!(
        req.headers
            .iter()
            .all(|(k, _)| !matches!(k.to_lowercase().as_str(), "authorization" | "cookie"))
    );
    let HttpBody::Bytes(bytes) = req.body else {
        panic!("missing POST body")
    };
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({"productIds":[ID]})
    );
    for body in ["null", "{}", r#"{"productSummaries":null}"#] {
        assert!(serde_json::from_str::<Summaries>(body).is_err());
    }
}

#[test]
fn selected_sku_cloud_touch_and_verified_pass_dates() {
    let mut item = product(vec![offer()]);
    item["availableOn"] = json!(["PC", "XCloud"]);
    item["xCloudPropertiesV2"] = json!({"supportsTouch":true});
    item["passMetadataByPassProductId"] = json!({
        "CFQ7TTC0KHS0":{"entryDateUTC":"2024-09-26T11:00:00Z"},
        "CFQ7TTC0KGQ8":{"entryDateUTC":"2025-01-08T00:00:00Z"},
        "CFQ7TTC0K5DJ":{"entryDateUTC":"2025-02-01T00:00:00Z"},
        "CFQ7TTC10QFD":{"entryDateUTC":"2026-01-01T00:00:00Z"},
        "CFQ7TTC00000":{"entryDateUTC":"2026-01-01T00:00:00Z"}
    });
    let value = details(&[item], &ID.to_lowercase(), now()).unwrap();
    let price = value.price.unwrap();
    assert_eq!(
        (price.current, price.original, price.currency.as_str()),
        (14.99, Some(49.99), "USD")
    );
    assert!(value.cloud && value.touch);
    assert_eq!(value.checked_at, now());
    assert_eq!(
        value
            .entries
            .iter()
            .map(|e| (e.pass.as_str(), e.date))
            .collect::<Vec<_>>(),
        [
            (
                "Game Pass Ultimate",
                utc_date(&json!("2024-09-26T11:00:00Z")).unwrap()
            ),
            (
                "PC Game Pass",
                utc_date(&json!("2025-01-08T00:00:00Z")).unwrap()
            ),
            (
                "Game Pass Essential",
                utc_date(&json!("2025-02-01T00:00:00Z")).unwrap()
            ),
            (
                "Game Pass (Starter Edition)",
                utc_date(&json!("2026-01-01T00:00:00Z")).unwrap()
            ),
        ]
    );
}

#[test]
fn purchase_price_excludes_private_expired_and_other_skus() {
    let mut invalid = Vec::new();
    for (key, value) in [
        ("skuId", json!("0011")),
        ("eligibilityInfo", json!({"eligibility":"GamePass"})),
        ("hasXPriceOffer", json!(true)),
        ("availabilityActions", json!(["Gift"])),
        ("endDateUtc", json!("12/28/2026 23:59:59")),
        ("endDateUtc", json!("2027-01-01T00:00:00")),
        ("listPrice", json!("6")),
        ("listPrice", json!(-1)),
        ("listPrice", json!(MAX_SAFE)),
        ("currency", json!("usd")),
    ] {
        let mut entry = offer();
        entry["listPrice"] = json!(1);
        entry[key] = value;
        invalid.push(entry);
    }
    assert!(details(&[product(invalid.clone())], ID, now()).is_none());
    invalid.push(offer());
    let selected = price(&product(invalid), now()).unwrap();
    assert_eq!(
        (
            selected.current,
            selected.original,
            selected.currency.as_str()
        ),
        (14.99, Some(49.99), "USD")
    );
    let mut fractional = offer();
    fractional["listPrice"] = serde_json::from_str("1.004999999999999999").unwrap();
    let selected = price(&product(vec![fractional]), now()).unwrap();
    assert_eq!((selected.current_minor, selected.current), (100, 1.0));
    let mut half = offer();
    half["listPrice"] = json!(1.005);
    half["msrp"] = json!(1.01);
    let selected = price(&product(vec![half]), now()).unwrap();
    assert_eq!(
        (selected.current_minor, selected.current, selected.discount),
        (101, 1.01, None)
    );
    let mut free = offer();
    free["listPrice"] = json!(0);
    let mut euro = free.clone();
    euro["currency"] = json!("EUR");
    let choice = price(&product(vec![offer(), euro, free]), now()).unwrap();
    assert_eq!(
        (choice.current, choice.currency.as_str(), choice.discount),
        (0.0, "USD", Some(-100.0))
    );
}

#[test]
fn unknown_products_and_invalid_or_future_pass_dates_do_not_create_details() {
    assert!(details(&[product(vec![offer()])], "9NFZHXPSB473", now()).is_none());
    let mut item = json!({"productId":ID, "availableOn":["PC"], "xCloudPropertiesV2":{"supportsTouch":true},
    "passMetadataByPassProductId":{
        "CFQ7TTC0KHS0":{"entryDateUTC":"2027-01-01T00:00:00Z"},
        "CFQ7TTC0KGQ8":{"entryDateUTC":"9999-12-31T00:00:00Z"},
        "CFQ7TTC0P85B":{"entryDateUTC":"invalid"}
    }});
    assert!(details(std::slice::from_ref(&item), ID, now()).is_none());
    item["passMetadataByPassProductId"][RETIRED] = json!({"entryDateUTC":"2025-01-08T00:00:00Z"});
    let data = details(&[item], ID, now()).unwrap();
    assert!(!data.cloud && !data.touch);
    assert_eq!(
        data.entries,
        [PassEntry {
            pass: "Game Pass for Console".into(),
            date: utc_date(&json!("2025-01-08T00:00:00Z")).unwrap()
        }]
    );
}

#[test]
fn rating_requires_a_valid_count_and_only_averages_positive_ratings() {
    let rating = |count: Value, average: Value| {
        details(
            &[json!({"productId":ID,"ratingCount":count,"averageRating":average})],
            ID,
            now(),
        )
        .and_then(|p| p.rating)
    };
    assert_eq!(
        rating(json!(2525), json!(4.1)),
        Some(StoreRating {
            count: 2525.0,
            average: Some(4.1)
        })
    );
    assert_eq!(
        rating(json!(0), json!(4)),
        Some(StoreRating {
            count: 0.0,
            average: None
        })
    );
    for average in [json!(0), json!(6), json!(-1), json!("4.1"), Value::Null] {
        assert_eq!(
            rating(json!(5), average),
            Some(StoreRating {
                count: 5.0,
                average: None
            })
        );
    }
    for count in [
        json!(-1),
        json!(1.5),
        json!("5"),
        json!(MAX_SAFE + 1.0),
        Value::Null,
    ] {
        assert!(rating(count, json!(4.1)).is_none());
    }
}

#[test]
fn current_minimum_plans_exclude_future_expired_and_retired_passes() {
    let plans = current_plans(
        &json!({"includedWithPassesProductIds":[RETIRED, PREMIUM, ESSENTIAL, PC],
        "passMetadataByPassProductId":{
            "CFQ7TTC0KHS0":{"entryDateUTC":"2025-01-01T00:00:00Z"},
            "CFQ7TTC0K5DJ":{"entryDateUTC":"2027-01-01T00:00:00Z"},
            "CFQ7TTC0KGQ8":{"entryDateUTC":"2025-01-01T00:00:00Z","exitDateUTC":"2026-12-01T00:00:00Z"}
        }}),
        now(),
    );
    assert_eq!(plans.console, ["Game Pass Premium"]);
    assert_eq!(plans.pc, plans.console);
    let retired = current_plans(
        &json!({"includedWithPassesProductIds":[RETIRED,"unknown"]}),
        now(),
    );
    assert!(retired.pc.is_empty() && retired.console.is_empty());
    let combined = current_plans(
        &json!({"includedWithPassesProductIds":[ULTIMATE, PC]}),
        now(),
    );
    assert_eq!(combined.console, ["Game Pass Ultimate"]);
    assert_eq!(combined.pc, ["PC Game Pass"]);
}
