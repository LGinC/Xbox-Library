use super::*;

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
