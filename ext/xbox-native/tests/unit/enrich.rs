use super::*;

#[test]
fn combines_only_game_cards_and_uses_user_achievements_not_last_unlock_as_play_time() {
    let entry = json!({"titleId":"42","currentAchievements":3,"currentGamerscore":75,"totalGamerscore":1000,
                       "lastUnlock":"2023-01-01T00:00:00Z"});
    let card = json!({"titleId":42,"achievement":{"totalAchievements":8,"currentAchievements":2},
                      "gamePass":{"isGamePass":true},"stats":[{"name":"MinutesPlayed","value":"95"}]});
    let detail = json!({"titleId":"42","type":"Game","name":"Example","devices":["PC",false],
                        "detail":{"availabilities":[{"ProductId":"9mv0b5hzvk9z"}]}});
    let game = verified_game(&entry, card.clone(), &detail).unwrap();
    assert_eq!(game["id"], "t:42");
    assert_eq!(
        game["ach"],
        json!({"cur":3,"total":8,"gs":75,"gsTotal":1000})
    );
    assert_eq!(game["productId"], "9MV0B5HZVK9Z");
    assert_eq!(game["minutes"], 95.0);
    assert_eq!(game["devices"], json!(["PC"]));
    assert!(game["lastPlayed"].is_null());
    assert_eq!(game["owned"], false);
    assert_eq!(game["gamePass"], true);
    assert!(verified_game(&entry, card, &json!({"name":"App","type":"Application"})).is_none());
    assert!(title_id(&json!({"titleId":"4294967296"})).is_none());
}

#[test]
fn hidden_keys_manual_products_and_conflicting_titles_never_become_new_games() {
    let games = [
        json!({"id":"p:A","source":"xbox","productId":"A","owned":true}),
        json!({"id":"p:B","source":"manual","productId":"B"}),
        json!({"id":"p:C","source":"xbox","productId":"C","titleId":"55"}),
    ];
    let hidden = json!({"t:1":{"game":null},"p:H":{"game":{"id":"p:H","titleId":"2"}}});
    let targets = targets(games.iter(), &hidden);
    let entries = [(1,"X"),(2,"Y"),(3,"H"),(4,"B"),(5,"C"),(6,"A"),(7,"Z")].map(|(id, product)| {
        json!({"id":format!("t:{id}"), "titleId":id.to_string(),"productId":product,"owned":false})
    });
    let changes = plan(&targets, entries.into(), |i| &games[i]);
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0].0, Some(0));
    assert_eq!(changes[1].0, None);
    assert_eq!(changes[1].1["titleId"], "7");
    let mut owned = games[0].clone();
    supplement(&mut owned, &changes[0].1, true);
    assert_eq!(owned["titleId"], "6");
    assert_eq!(owned["owned"], true);
}

#[test]
fn refresh_keeps_verified_history_but_never_a_revoked_license_or_old_progress() {
    let old = json!({"games":[{"id":"p:A","source":"xbox","productId":"A","titleId":"42","name":"Example",
                              "owned":true,"subscription":"GamesWithGold","historyAudit":true,"ach":{"cur":1}}]});
    let mut next = Vec::new();
    retain(&old, &mut next);
    assert_eq!(next[0]["id"], "t:42");
    assert_eq!(next[0]["owned"], false);
    assert!(next[0]["subscription"].is_null());
    let mut next =
        vec![json!({"id":"p:A","productId":"A","owned":true,"source":"xbox","ach":{"cur":5}})];
    retain(&old, &mut next);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0]["titleId"], "42");
    assert_eq!(next[0]["ach"]["cur"], 5);
}
