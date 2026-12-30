use super::*;
use crate::{backup, index::GameIndex, model, personal};

#[test]
fn wishes_survive_backup_and_profile_switch_without_granting_ownership() {
    let mut data = model::open(json!({"view":"discover","libraryView":"later"})).unwrap();
    assert_eq!(data["libraryView"], "later");
    let id = "9NBFGKQLMV33";
    let index = GameIndex::build(data);
    let args = json!({"id":id.to_lowercase(), "title":"House Flipper", "add":true});
    let next = index.updated(index.edit("wish", &args, 1).unwrap());
    let delta = next.delta(index.view()["revision"].as_u64().unwrap() as u32);
    assert_eq!(delta["wishlist"][id]["title"], "House Flipper");
    let saved = backup::create(&next.backup_data());
    data = model::open(backup::parse(&saved).unwrap()).unwrap();
    assert_eq!(data["games"], json!([]));
    let other = model::open(personal::switch(data, "", 12).unwrap()).unwrap();
    assert_eq!(other["wishlist"], json!({}));
    let restored = personal::switch(other, "local-12", 13).unwrap();
    assert_eq!(restored["wishlist"][id]["title"], "House Flipper");
}

#[test]
fn keeps_only_price_changes_and_rejects_invalid_history_on_restore() {
    let price = |current: f64| products::StorePrice {
        current,
        current_minor: (current * 100.0).round() as i64,
        original: None,
        discount: None,
        currency: "USD".into(),
    };
    let mut item = json!({"title":"Game", "prices":[], "checked":0});
    record(&mut item, Some(price(19.99)), 10);
    record(&mut item, Some(price(19.99)), 11);
    assert_eq!(item["checked"], 11);
    record(&mut item, Some(price(8.99)), 12);
    assert_eq!(
        item["prices"],
        json!([[10, 19.99, "USD"], [12, 8.99, "USD"]])
    );
    let data = model::open(json!({"wishlist":{"9NBFGKQLMV33":item}})).unwrap();
    assert_eq!(
        data["wishlist"]["9NBFGKQLMV33"]["regions"]["US"]["prices"],
        item["prices"]
    );
    assert!(data["wishlist"]["9NBFGKQLMV33"].get("prices").is_none());
    item["prices"][0][2] = json!("???");
    assert!(model::open(json!({"wishlist":{"9NBFGKQLMV33":item}})).is_err());
}

#[test]
fn goals_and_unavailable_prices_are_isolated_by_market_and_preserved_by_backup() {
    let id = "9NBFGKQLMV33";
    let mut data = model::open(json!({"settings":{"markets":["JP","US"]},
        "wishlist":{id:{"title":"House Flipper","prices":[[1,19.99,"USD"]],"checked":1}}}))
    .unwrap();
    let args = |goal: Value| json!({"id":id, "market":"JP", "goal":goal});
    let index = GameIndex::build(data);
    for invalid in [
        json!({"targetMinor":-1}),
        json!({"discount":101}),
        json!({"discount":0}),
        json!({"prices":[]}),
    ] {
        assert!(edit(&index, &args(invalid), 1).is_err());
    }
    data = index
        .updated(edit(&index, &args(json!({"targetMinor":0,"discount":80})), 1).unwrap())
        .snapshot();
    let jp = &mut data["wishlist"][id]["regions"]["JP"];
    record(
        jp,
        Some(products::StorePrice {
            current: 600.0,
            current_minor: 600,
            original: Some(3000.0),
            discount: Some(-80.0),
            currency: "JPY".into(),
        }),
        2,
    );
    record(jp, None, 3);
    let restored = model::open(backup::parse(&backup::create(&data)).unwrap()).unwrap();
    let regions = &restored["wishlist"][id]["regions"];
    assert_eq!(
        regions["US"],
        json!({"checked":1,"prices":[[1,19.99,"USD"]]})
    );
    assert_eq!(regions["JP"]["prices"], json!([[2, 600.0, "JPY"]]));
    assert_eq!(regions["JP"]["unavailable"], true);
    assert_eq!(regions["JP"]["checked"], 3);
    assert_eq!(regions["JP"]["original"], 3000.0);
    assert_eq!(regions["JP"]["targetMinor"], 0);
    assert_eq!(regions["JP"]["discount"], 80);
    assert_eq!(regions["JP"]["low"], json!([2, 600.0]));
    data["wishlist"][id]["regions"]["JP"]["prices"][0][2] = json!("USD");
    assert!(model::open(data).is_err());
}

#[test]
fn merges_observations_without_replacing_independent_edits_or_reviving_alerts() {
    let id = "9NBFGKQLMV33";
    let mut local = model::open(json!({"wishStamps":{id:50, ":Racing":10},
        "wishLists":{"Racing":{"ids":[id],"budgets":{"US":1000}}},
        "wishlist":{id:{"title":"Race","regions":{
            "US":{"checked":30,"prices":[[10,20,"USD"]],"discount":50,"goalAt":50,"pass":true,"passAt":40},
            "JP":{"checked":0,"prices":[]}
        }}}})).unwrap();
    let remote = model::open(json!({"wishStamps":{id:35, ":Racing":10},
        "wishLists":{"Racing":{"ids":[],"budgets":{"US":2500}}},
        "wishlist":{id:{"title":"Race","archived":true,"archiveAt":35,"regions":{
            "US":{"checked":20,"prices":[[20,5,"USD"]],"targetMinor":500,"goalAt":12,"pass":true,"passAt":15,"passAlert":true},
            "JP":{"checked":0,"prices":[],"targetMinor":1000,"goalAt":32}
        }}}})).unwrap();
    let file = personal::export(&remote);
    let preview = personal::merge(&mut local, &file, "preview", 60).unwrap();
    assert_eq!(preview, json!({"count":2,"conflicts":1}));
    assert_eq!(
        personal::merge(&mut local, &file, "local", 60).unwrap(),
        preview
    );
    assert_eq!(local["wishLists"]["Racing"]["budgets"]["US"], 1000);
    let watch = &local["wishlist"][id];
    assert_eq!(watch["archived"], true);
    assert_eq!(watch["regions"]["JP"]["targetMinor"], 1000);
    let us = &watch["regions"]["US"];
    assert_eq!(
        us["prices"],
        json!([[10, 20, "USD"], [20, 5, "USD"], [30, 20, "USD"]])
    );
    assert_eq!(lowest(us), Some((20, 5.0)));
    assert_eq!(us["discount"], 50);
    assert!(us.get("passAlert").is_none() && us.get("targetMinor").is_none());
    assert_eq!(
        personal::merge(&mut local, &file, "preview", 61).unwrap()["count"],
        0
    );
}

#[test]
fn the_last_low_survives_history_eviction_and_only_current_passes_trigger_an_alert() {
    let mut h = json!({"checked":0,"prices":[]});
    for at in 1..=102 {
        record(
            &mut h,
            Some(products::StorePrice {
                current: at as f64,
                current_minor: at * 100,
                original: None,
                discount: None,
                currency: "USD".into(),
            }),
            at,
        );
    }
    assert_eq!(h["prices"][0][0], 3);
    assert_eq!(lowest(&h), Some((1, 1.0)));
    for product in [
        json!({"includedWithPassesProductIds":[products::RETIRED]}),
        json!({"passMetadataByPassProductId":{
            (products::ULTIMATE):{"entryDateUTC":"2099-01-01T00:00:00Z"},(products::PC):{"exitDateUTC":"2020-01-01T00:00:00Z"}
        }}),
    ] {
        update(&mut h, observe(&product, 1_770_000_000_000), 103);
        assert_eq!(h["pass"], false);
    }
    update(
        &mut h,
        observe(&json!({"includedWithPassesProductIds":[products::PC]}), 104),
        104,
    );
    assert_eq!(h["passAlert"], true);
    assert!(valid_history("US", &h));
}

#[test]
fn only_permanent_licences_archive_watches_and_invalid_imports_are_rejected() {
    let id = "9NBFGKQLMV33";
    let mut data = model::open(json!({"wishlist":{id:{"title":"Race","regions":{}}},"games":[
        {"id":"a","source":"manual","name":"A","owned":true,"productId":id},
        {"id":"b","source":"xbox","name":"B","subscription":"GamesWithGold","owned":true,"productId":id}
    ]})).unwrap();
    data["extras"] = json!([{"productId":id,"owned":true,"consumable":true},
        {"productId":id,"owned":true,"source":"manual"}]);
    archive_owned(&mut data, 11);
    assert!(data["wishlist"][id]["archived"].is_null());
    data["extras"] = json!([]);
    data["hidden"]["p:edition"] =
        json!({"game":{"source":"xbox","owned":true,"baseProductIds":[id]}});
    archive_owned(&mut data, 12);
    assert_eq!(data["wishlist"][id]["archived"], true);
    let mut file: Value = serde_json::from_str(&personal::export(&data)).unwrap();
    file["wishLists"]["bad"] = json!({"ids":["9NKX70BBCDRN"],"budgets":{}});
    assert!(personal::merge(&mut data, &file.to_string(), "preview", 13).is_err());
    file["wishLists"] = json!({});
    file["wishlist"][id]["regions"]["JP"] = json!({"checked":12,"prices":[[12,1,"USD"]]});
    assert!(personal::merge(&mut data, &file.to_string(), "remote", 13).is_err());
    for (price_at, low_at) in [(100_000_000, 12), (12, 100_000_000)] {
        file["wishlist"][id]["regions"]["JP"] =
            json!({"checked":12,"prices":[[price_at,10,"JPY"]],"low":[low_at,9]});
        assert!(personal::merge(&mut data, &file.to_string(), "preview", 13).is_err());
    }
}
