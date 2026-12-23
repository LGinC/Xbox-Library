use super::*;

fn backup(data: Value) -> String {
    json!({"app": "xbox-metacritic", "format": 1, "data": data}).to_string()
}

#[test]
fn restores_only_allowed_fields_without_session_credentials() {
    let games =
        json!([{"id": "p:1", "name": "Forza", "localized": {"zh-CN": {"name": "极限竞速"}}}]);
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
        json!({"games": [game], "mc": {"m:one": {"genres": [null]}}}),
        json!({"games": [], "hidden": {"m:one": {"game": {"id": "bad"}}}}),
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
