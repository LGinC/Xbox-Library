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
fn reopening_migrates_hidden_and_orphaned_base_edits_without_reviving_deleted_groups() {
    let base = json!({"id":"p:B","productId":"B","name":"Base","source":"xbox","owned":true});
    let edition =
        json!({"id":"p:E","productId":"E","name":"Edition","source":"xbox","baseProductIds":["B"]});
    let mut data = open(json!({
        "games":[edition],"hidden":{"p:B":{"game":base,"name":"Base"}},
        "marks":{"p:B":{"note":"saved"},"p:E":{"rating":8}},
        "stamps":{"p:B":{"rating":20},"p:E":{"rating":10}}
    }))
    .unwrap();
    assert_eq!(data["games"], json!([]));
    assert_eq!(data["marks"], json!({"p:E":{"note":"saved"}}));
    assert_eq!(data["hidden"]["p:E"]["game"]["id"], "p:E");
    let backup = crate::backup::create(&data);
    data = open(crate::backup::parse(&backup).unwrap()).unwrap();
    crate::edits::edit(&mut data, "unhide", &json!({}), 1).unwrap();
    assert_eq!(data["games"], json!([edition]));
    assert_eq!(data["stamps"], json!({"p:E":{"rating":20}}));

    let orphan = open(json!({"games":[edition],"marks":{"p:B":{"tags":["rpg"]}}})).unwrap();
    assert_eq!(orphan["marks"], json!({"p:E":{"tags":["rpg"]}}));
    assert_eq!(open(orphan.clone()).unwrap(), orphan);
}

#[test]
fn ambiguous_relationships_never_choose_a_winner_by_product_order() {
    let games = json!([
        {"id":"p:B","productId":"B","source":"xbox","name":"Game"},
        {"id":"p:E","productId":"E","source":"xbox","name":"Game","baseProductIds":["B"]},
        {"id":"p:F","productId":"F","source":"xbox","name":"Game","baseProductIds":["B"]}
    ]);
    let data = open(json!({"games":games,"marks":{"p:B":{"rating":8}}})).unwrap();
    assert_eq!(data["games"], games);
    assert_eq!(data["marks"], json!({"p:B":{"rating":8}}));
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
fn stream_region_persists_and_rejects_invalid_values() {
    let mut data = open(json!({})).unwrap();
    let defaults = data.clone();
    assert!(data["settings"].get("streamRegion").is_none());
    for valid in [
        "auto".to_owned(),
        "a".to_owned(),
        "AZaz09-_".to_owned(),
        "a".repeat(64),
    ] {
        preference(&mut data, "streamRegion", json!(valid)).unwrap();
        assert_eq!(data["settings"]["streamRegion"], valid);
        assert_eq!(
            open(data.clone()).unwrap()["settings"]["streamRegion"],
            valid
        );
    }
    let backup = crate::backup::create(&data);
    assert_eq!(
        open(crate::backup::parse(&backup).unwrap()).unwrap()["settings"]["streamRegion"],
        "a".repeat(64)
    );
    let mut without_region = data.clone();
    without_region["settings"]
        .as_object_mut()
        .unwrap()
        .remove("streamRegion");
    assert_eq!(without_region, defaults);
    let saved = data.clone();
    for invalid in [
        json!(""),
        json!("a".repeat(65)),
        json!("https://example.com"),
        json!("é"),
        json!("a b"),
        json!("a.b"),
        json!(null),
        json!(true),
        json!(1),
        json!([]),
        json!({}),
    ] {
        assert!(preference(&mut data, "streamRegion", invalid.clone()).is_err());
        assert_eq!(data, saved);
        assert!(
            open(json!({"settings":{"streamRegion":invalid}})).unwrap()["settings"]
                .get("streamRegion")
                .is_none()
        );
    }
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
