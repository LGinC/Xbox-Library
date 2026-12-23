use super::*;

fn account() -> Value {
    json!({"xuid":"123", "gamertag":"Player"})
}

#[test]
fn purchase_and_playtime_failures_preserve_the_latest_library_data() {
    let snapshot = json!({
        "account":{"xuid":"123"},
        "games":[
            {"id":"t:5","titleId":"5","name":"Ori","source":"xbox","owned":true,"minutes":33,"localized":{"zh-CN":{"name":"奥日"}}},
            {"id":"m:manual","name":"Manual","source":"manual"},
            {"id":"t:old","name":"Old history","source":"xbox","owned":false}
        ],
        "sync":{"libAt":10,"playAt":7,"totalMinutes":33,"fetchAt":11},
        "hidden":{},
        "settings":{"online":false}
    });
    let original = snapshot.clone();
    let (patch, summary) =
        combine(&snapshot, &account(), &[], Err("HTTP 403".into()), None, 20).unwrap();

    assert_eq!(snapshot, original);
    assert_eq!(patch["account"], account());
    assert!(patch.get("clientId").is_none());
    assert_eq!(patch["games"].as_array().unwrap().len(), 2);
    assert_eq!(patch["games"][0]["id"], "t:5");
    assert_eq!(patch["games"][0]["minutes"], 33);
    assert_eq!(patch["games"][0]["localized"]["zh-CN"]["name"], "奥日");
    assert_eq!(patch["games"][1]["id"], "m:manual");
    assert_eq!(
        patch["sync"],
        json!({"libAt":20,"playAt":7,"totalMinutes":33,"fetchAt":11})
    );
    assert!(patch.get("settings").is_none());
    assert_eq!(
        summary,
        json!({
            "owned":1, "played":0, "added":0, "hidden":0,
            "total":null, "purchases":false, "purchaseError":"HTTP 403"
        })
    );
}

#[test]
fn successful_sync_preserves_manual_games_filters_hidden_and_counts_changes() {
    let snapshot = json!({
        "games":[
            {"id":"t:1","name":"Ori","source":"xbox","productId":"P1","minutes":99,"localized":{"tr":{"name":"Ori"}}},
            {"id":"t:2","name":"Changed","source":"xbox","productId":"OLD","minutes":42,"localized":{"tr":{"name":"Old"}}},
            {"id":"m:local","name":"Local","source":"manual"}
        ],
        "hidden":{"t:3":{"name":"Hidden purchase"},"t:6":true,"t:4":false},
        "sync":{"fetchAt":8,"playAt":10,"totalMinutes":42}
    });
    let owned = json!([
        {"name":"Ori","titleId":"1","productId":"P1"},
        {"name":"Changed","titleId":"2","productId":"P2"},
        {"name":"Hidden purchase","titleId":"3","productId":"P3"}
    ]);
    let history = vec![
        json!({"id":"1","name":"Ori","type":"Game"}),
        json!({"id":"2","name":"Changed","type":"Game"}),
        json!({"id":"3","name":"Hidden purchase","type":"Game"}),
        json!({"id":"4","name":"New history","type":"Game"}),
        json!({"id":"6","name":"Hidden history","type":"Game"}),
        json!({"id":"5","name":"Application","type":"Application"}),
    ];
    let (patch, summary) = combine(
        &snapshot,
        &account(),
        &history,
        Ok(owned),
        Some(json!({"1":12,"3":80,"4":4})),
        50,
    )
    .unwrap();

    let games = patch["games"].as_array().unwrap();
    assert_eq!(
        games
            .iter()
            .map(|game| game["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["t:1", "t:2", "t:4", "m:local"]
    );
    assert_eq!(games[0]["minutes"], 12);
    assert_eq!(games[0]["localized"]["tr"]["name"], "Ori");
    assert_eq!(games[1]["minutes"], 42);
    assert!(games[1].get("localized").is_none());
    assert_eq!(games[2]["minutes"], 4);
    assert_eq!(patch["sync"]["libAt"], 50);
    assert_eq!(patch["sync"]["playAt"], 50);
    assert_eq!(patch["sync"]["totalMinutes"].as_f64(), Some(96.0));
    assert_eq!(patch["sync"]["fetchAt"], 8);
    assert_eq!(summary["owned"], 2);
    assert_eq!(summary["played"], 1);
    assert_eq!(summary["added"], 1);
    assert_eq!(summary["hidden"], 2);
    assert_eq!(summary["total"].as_f64(), Some(96.0));
    assert_eq!(summary["purchases"], true);
    assert!(summary["purchaseError"].is_null());
    assert_eq!(summary.as_object().unwrap().len(), 7);
}

#[test]
fn first_sync_uses_zero_added_and_successful_empty_playtime_resets_total() {
    let snapshot = json!({"games":[],"sync":{"playAt":1,"totalMinutes":90}});
    let history = vec![json!({"id":"1","name":"Game"})];
    let (patch, summary) = combine(
        &snapshot,
        &account(),
        &history,
        Ok(Value::Null),
        Some(json!({})),
        123,
    )
    .unwrap();
    assert_eq!(summary["added"], 0);
    assert_eq!(summary["played"], 1);
    assert_eq!(summary["purchases"], false);
    assert!(summary["purchaseError"].is_null());
    assert_eq!(summary["total"].as_f64(), Some(0.0));
    assert_eq!(patch["sync"]["playAt"], 123);
    assert_eq!(patch["sync"]["totalMinutes"].as_f64(), Some(0.0));
}

#[test]
fn empty_xbox_result_does_not_replace_a_manual_only_library() {
    let snapshot = json!({"games":[{"id":"m:manual","name":"Manual","source":"manual"}]});
    let result = combine(
        &snapshot,
        &account(),
        &[],
        Ok(json!([])),
        Some(json!({})),
        123,
    );
    assert_eq!(result.unwrap_err(), "sync.empty");
}

#[test]
fn only_a_nonempty_different_account_is_rejected() {
    assert!(check_account(&json!({}), "123").is_ok());
    assert!(check_account(&json!({"account":{"xuid":""}}), "123").is_ok());
    assert!(check_account(&json!({"account":{"xuid":"123"}}), "123").is_ok());
    assert_eq!(
        check_account(&json!({"account":{"xuid":"456"}}), "123").unwrap_err(),
        "account.mismatch"
    );
}

#[test]
fn login_and_logout_generations_invalidate_older_work() {
    let mut generations = Generations::default();
    let first_login = generations.start_login();
    let first_sync = generations.start_sync();
    let second_login = generations.start_login();
    assert_ne!(first_login, second_login);
    assert_ne!(first_sync, generations.sync);

    let second_sync = generations.start_sync();
    generations.start_login();
    assert_ne!(second_login, generations.login);
    assert_ne!(second_sync, generations.sync);
}

#[test]
fn sync_requires_both_the_same_generation_and_session_object() {
    let session = Rc::new(Session {
        xuid: "123".into(),
        gamertag: None,
        xbl: "ticket".into(),
        mp: None,
        expires_at: i64::MAX,
    });
    let replacement = Rc::new(Session {
        xuid: "123".into(),
        gamertag: None,
        xbl: "new ticket".into(),
        mp: None,
        expires_at: i64::MAX,
    });
    let mut generations = Generations::default();
    let generation = generations.start_sync();
    assert!(generations.sync_current(generation, &session, Some(&session.clone())));
    assert!(!generations.sync_current(generation, &session, Some(&replacement)));
    assert!(!generations.sync_current(generation, &session, None));
    generations.start_sync();
    assert!(!generations.sync_current(generation, &session, Some(&session)));
}
