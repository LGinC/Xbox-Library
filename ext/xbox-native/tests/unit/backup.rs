use super::*;

fn backup(data: Value) -> String {
    json!({"app": "xbox-metacritic", "format": 1, "data": data}).to_string()
}

#[test]
fn large_utf8_backup_round_trips_at_the_byte_limit_and_rejects_one_more_byte() {
    let mut text = create(&json!({"games":[], "marks":{"a":{"note":"游戏"}}}));
    text.extend(std::iter::repeat_n(' ', TRANSFER_LIMIT - text.len()));
    let mut text = checked_export(text).unwrap();
    assert_eq!(parse(&text).unwrap()["marks"]["a"]["note"], "游戏");
    text.push(' ');
    assert_eq!(parse(&text).unwrap_err(), "backup.tooLarge");
    assert_eq!(checked_export(text).unwrap_err(), "backup.tooLarge");
}

#[test]
fn extras_survive_backup_and_are_validated_separately_from_games() {
    let data = json!({"games":[{"id":"p:G","name":"Race","supportedLanguages":["zh-hans","en-us"]}], "extras":[{"productId":"D","parentProductId":"G","parentName":"Race","devices":["PC"],"name":"Track","igdbId":12,"supportedLanguages":["ja"]}]});
    let restored = crate::model::open(parse(&create(&data)).unwrap()).unwrap();
    assert_eq!(restored["games"], data["games"]);
    assert_eq!(restored["extras"], data["extras"]);
    assert!(parse(&backup(json!({"games": [], "extras": [{"productId":"D"}]}))).is_err());
    let mut invalid = data;
    invalid["extras"][0]["parentName"] = json!(42);
    assert!(parse(&backup(invalid)).is_err());
}

#[test]
fn restores_only_allowed_fields_without_session_credentials() {
    let games = json!([{"id": "p:1", "name": "Forza", "skuIds": ["0010"], "localized": {"zh-CN": {"name": "极限竞速"}}}]);
    let input = backup(
        json!({"games": games, "lang": "zh-CN", "xbl": {"xuid": "42"}, "winBounds": {"left": 5}}),
    );
    assert_eq!(
        parse(&input).unwrap(),
        json!({"games": games, "lang": "zh-CN"})
    );
    assert_eq!(
        parse(&backup(json!({"games": {}}))),
        Err("backup.invalid".to_string())
    );
}

#[test]
fn rejects_invalid_games_and_hidden_entries() {
    let game = json!({"id": "m:one", "name": "One"});
    for data in [
        json!({"games": [game, game]}),
        json!({"games": [null]}),
        json!({"games": [{"id":"p:1","name":"Game","skuIds":[10]}]}),
        json!({"games": [{"id":"p:1","name":"Game","genres":[{}]}]}),
        json!({"games": [{"id":"p:1","name":"Game","supportedLanguages":"zh-CN"}]}),
        json!({"games": [{"id":"p:1","name":"Game","supportedLanguages":["zh-CN", 42]}]}),
        json!({"games": [game], "extras": [{"productId":"D","parentProductId":"G","name":"Track","developer":42}]}),
        json!({"games": [game], "extras": [{"productId":"D","parentProductId":"G","name":"Track","supportedLanguages":[null]}]}),
        json!({"games": [game], "mc": {"m:one": {"genres": [null]}}}),
        json!({"games": [], "hidden": {"m:one": {"game": {"id": "bad"}}}}),
        json!({"games": [], "hidden": {"m:one": {"game": {"id":"m:one", "name":"One", "supportedLanguages":[false]}}}}),
        json!({"games": [], "hidden": {"m:one": {"game": false}}}),
        json!({"games": [{"id": "__proto__", "name": "Bad"}]}),
        json!({"games": [], "marks": {"constructor": {}}}),
    ] {
        assert_eq!(parse(&backup(data)), Err("backup.invalid".to_string()));
    }
}

#[test]
fn exports_an_extension_compatible_backup_without_session_fields() {
    let source = json!({"games": [{"id": "m:one", "name": "One"}], "marks": {"m:one": {"note": "private"}}, "xbl": {"token": "secret"}});
    let exported = create(&source);
    assert!(!exported.contains("secret"));
    let envelope: Value = serde_json::from_str(&exported).unwrap();
    assert_eq!(envelope["app"], "xbox-metacritic");
    assert_eq!(envelope["format"], 1);
    assert!(OffsetDateTime::parse(envelope["exportedAt"].as_str().unwrap(), &Rfc3339).is_ok());
    assert_eq!(
        parse(&exported).unwrap(),
        json!({"games": source["games"], "marks": source["marks"]})
    );
    assert_eq!(parse(&create(&json!({}))).unwrap(), json!({"games": []}));
}

#[test]
fn portable_backup_preserves_home_and_library_tab_but_excludes_credentials_and_orders() {
    let data = json!({
        "games": [], "view": "stats", "libraryView": "later",
        "home": {"collapsed":true, "challenge":{"month":"2026-12", "base":["m:ori"]}},
        "account":{"xuid": 123, "gamertag":"Player", "refreshToken":"private"},
        "orders":[{"orderId":"private"}]
    });
    let text = create(&data);
    assert!(!text.contains("private"));
    let restored = crate::model::open(parse(&text).unwrap()).unwrap();
    assert_eq!(restored["home"], data["home"]);
    assert_eq!(restored["libraryView"], "later");
    assert_eq!(restored["view"], "stats");
    assert_eq!(
        restored["account"],
        json!({"xuid":"123","gamertag":"Player"})
    );
    assert_eq!(
        parse(&backup(data)).unwrap()["account"].get("refreshToken"),
        None
    );
}

#[test]
fn accepts_legacy_backup_and_bom_but_rejects_unrecognized_format() {
    let text = format!(
        "\u{feff}{}",
        json!({"app": "xbox-metacritic", "data": {"games": []}})
    );
    assert_eq!(parse(&text).unwrap(), json!({"games": []}));
    assert_eq!(
        parse(&json!({"app": "xbox-metacritic", "format": 2, "data": {"games": []}}).to_string()),
        Err("backup.invalid".to_string())
    );
    assert_eq!(parse("invalid json"), Err("backup.invalid".to_string()));
}
