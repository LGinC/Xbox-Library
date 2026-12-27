use super::*;

#[test]
fn cached_bundles_and_editions_resolve_only_when_their_games_are_present() {
    let data = open(json!({"games":[
        {"id":"p:P","name":"Pack","source":"xbox","productId":"P","baseProductIds":["A","B"]},
        {"id":"p:A","name":"First","source":"xbox","productId":"A","played":true,"titleId":"77","minutes":120},
        {"id":"p:B","name":"Second","source":"xbox","productId":"B"},
        {"id":"p:E","name":"Deluxe","source":"xbox","productId":"E","baseProductIds":["A"],"skuIds":["0002"]},
        {"id":"p:Q","name":"Other pack","source":"xbox","productId":"Q","baseProductIds":["X","Y"]},
        {"id":"m:first","name":"First","source":"manual"}
    ]})).unwrap();
    let games = data["games"].as_array().unwrap();
    assert_eq!(
        games
            .iter()
            .map(|game| game["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["p:B", "p:E", "p:Q", "m:first"]
    );
    assert_eq!(games[1]["minutes"], 120);
    assert_eq!(games[1]["titleId"], "77");
    assert_eq!(games[1]["skuIds"], json!(["0002"]));
}

#[test]
fn local_orders_are_separate_from_library_tabs_and_portable_backups() {
    let data = open(json!({"view":"orders","libraryView":"later","orders":[{
        "orderId":"private-order", "orderDate":"2025-01-01", "orderState":"Purchased",
        "orderLineItems":[{"productId":"b123", "skuId":"0012","billingState":"Charged",
            "paymentInstrument":"private-payment","title":"Bundle"}]
    }]}))
    .unwrap();
    assert_eq!(data["libraryView"], "later");
    assert_eq!(data["view"], "orders");
    assert_eq!(data["orders"][0]["orderLineItems"][0]["skuId"], "0012");
    assert!(!data.to_string().contains("private-"));
    assert_eq!(open(data.clone()).unwrap()["orders"], data["orders"]);
    let backup = crate::backup::create(&data);
    assert!(!backup.contains("Bundle"));
}

#[test]
fn old_client_id_is_discarded_without_losing_library_data() {
    let model = open(json!({
        "clientId":"00000000-0000-0000-0000-000000000001",
        "games":[{"id":"m:ori","name":"Ori","source":"manual"}],
        "settings":{"online":false}
    }))
    .unwrap();
    assert!(model.get("clientId").is_none());
    assert_eq!(model["games"][0]["name"], "Ori");
    assert_eq!(model["settings"]["online"], false);
}

#[test]
fn migrates_cached_scores_and_preserves_supported_preferences() {
    let model = open(json!({
        "settings":{"minHours":0.5,"goal":0,"online":false}, "sort":{"key":"progress","dir":"asc"},
        "games":[{"id":"h","name":"Hidden"}], "hidden":{"h":{"name":"Hidden"}},
        "mc":{"a":{"status":"loading"},"b":{"status":"ok","meta":0,"user":0,"year":9999,"releaseDate":"2018-01-02"}}
    })).unwrap();
    assert_eq!(
        model["mc"],
        json!({"b":{"status":"ok","meta":null,"user":null,"year":2018,"releaseDate":"2018-01-02"}})
    );
    assert_eq!(model["settings"]["minHours"], 0.5);
    assert_eq!(model["settings"]["goal"], 3);
    assert_eq!(model["settings"]["online"], false);
    assert_eq!(model["sort"]["key"], "mine");
    assert_eq!(model["games"], json!([]));
}

#[test]
fn preferences_cannot_replace_library_fields_or_set_invalid_values() {
    let mut data = open(json!({})).unwrap();
    let before = data.clone();
    for (key, v) in [
        ("games", json!([])),
        ("account", json!({})),
        ("settings", json!({})),
        ("daily", json!(0)),
        ("filters", json!({"minUser":"NaN"})),
        ("view", json!("oops")),
    ] {
        assert!(preference(&mut data, key, v).is_err());
    }
    assert_eq!(data, before);
    preference(&mut data, "view", json!("later")).unwrap();
    preference(&mut data, "view", json!("stats")).unwrap();
    assert_eq!(data["libraryView"], "later");
}

#[test]
fn local_currency_defaults_to_language_and_survives_reopening() {
    let mut data = open(json!({})).unwrap();
    assert_eq!(data["settings"]["localCurrency"], "auto");
    for invalid in [
        json!("usd"),
        json!("US"),
        json!("US1"),
        json!("CNYX"),
        json!("AUTO"),
        json!(""),
        json!(null),
        json!(12),
    ] {
        assert!(preference(&mut data, "localCurrency", invalid).is_err());
        assert_eq!(data["settings"]["localCurrency"], "auto");
    }
    preference(&mut data, "localCurrency", json!("USD")).unwrap();
    assert_eq!(
        open(data.clone()).unwrap()["settings"]["localCurrency"],
        "USD"
    );
    let backup = crate::backup::create(&data);
    assert_eq!(
        open(crate::backup::parse(&backup).unwrap()).unwrap()["settings"]["localCurrency"],
        "USD"
    );
    preference(&mut data, "localCurrency", json!("auto")).unwrap();
    assert_eq!(open(data).unwrap()["settings"]["localCurrency"], "auto");
    assert_eq!(
        open(json!({"settings":{"localCurrency":"usd"}})).unwrap()["settings"]["localCurrency"],
        "auto"
    );
}

#[test]
fn generic_xbox_filter_survives_reopening() {
    let mut data = open(json!({})).unwrap();
    preference(&mut data, "filters", json!({"device":"Xbox"})).unwrap();
    assert_eq!(open(data).unwrap()["filters"]["device"], "Xbox");
}

#[test]
fn original_xbox_filter_survives_reopening() {
    let mut data = open(json!({})).unwrap();
    preference(&mut data, "filters", json!({"device":"XboxOriginal"})).unwrap();
    assert_eq!(
        open(data.clone()).unwrap()["filters"]["device"],
        "XboxOriginal"
    );
    let backup = crate::backup::create(&data);
    let restored = crate::backup::parse(&backup).unwrap();
    assert_eq!(open(restored).unwrap()["filters"]["device"], "XboxOriginal");
}
