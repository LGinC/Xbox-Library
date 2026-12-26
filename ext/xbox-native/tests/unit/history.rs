use super::*;

#[test]
fn history_links_by_title_product_or_name_without_overwriting_store_editions() {
    let mut games = vec![
        json!({"id":"p:A","name":"Forza","productId":"A","owned":true,"devices":["XboxOriginal"]}),
        json!({"id":"p:B","name":"Forza","productId":"B","owned":true}),
        json!({"id":"p:C","name":"Ori Ultimate Edition","productId":"C","owned":true}),
    ];
    let catalog = json!({"A":{"titleId":"20"}});
    let rows = [
        json!({"name":"Translated", "titleId":20, "devices":["XboxOne"], "gamePass":{"isGamePass":true},
            "titleHistory":{"lastTimePlayed":"2026-10-02T12:00:00Z"},
            "achievement":{"currentAchievements":"3","totalAchievements":12,"progressPercentage":25,"currentGamerscore":30,"totalGamerscore":100}}),
        json!({"name":"Other version", "titleId":"21","detail":{"availabilities":[{"ProductId":"B"}]}}),
        json!({"name":"Ori", "modernTitleId":22}),
        json!({"name":"Trial","titleId":"18"}),
        json!({"name":"App","type":"App","titleId":"11"}),
        json!({"name":"Pass", "titleId":"23","gamePass":{"isGamePass":true},
            "detail":{"availabilities":[{"ProductId":"bad/id"},{"ProductId":"pass","SkuId":"1"},{"ProductId":"PASS","SkuId":"2"}]}}),
        json!({"name":"Pass", "titleId":"23"}),
    ];
    merge(
        &mut games,
        rows.iter().filter_map(game).collect(),
        catalog.as_object().unwrap(),
        &Map::new(),
    );
    assert_eq!(games.len(), 4);
    assert_eq!(games[0]["id"], "p:A");
    assert_eq!(games[0]["name"], "Forza");
    assert_eq!(games[0]["devices"], json!(["XboxOriginal"]));
    assert_eq!(
        games[0]["ach"],
        json!({"cur":3,"total":12,"gs":30,"gsTotal":100})
    );
    assert_eq!(games[0]["lastPlayed"], "2026-10-02T12:00:00Z");
    assert_eq!(games[0]["progress"].as_f64(), Some(25.0));
    assert_eq!(games[0]["gamePass"], true);
    assert_eq!(games[0]["owned"], true);
    assert_eq!(games[1]["titleId"], "21");
    assert_eq!(games[2]["titleId"], "22");
    assert_eq!(games[3]["id"], "t:23");
    assert_eq!(games[3]["productId"], "PASS");
    assert!(games[3].get("skuIds").is_none());
    assert_eq!(games[3]["owned"], false);
    assert_eq!(games[3]["gamePass"], true);
    assert!(games.iter().all(|g| g.get("products").is_none()));
}

#[test]
fn an_explicit_game_type_takes_precedence_over_words_in_the_title() {
    let mut games = Vec::new();
    let title = json!({"type":"Game", "titleId":5, "name":"The Trial"});
    merge(
        &mut games,
        vec![game(&title).unwrap()],
        &Map::new(),
        &Map::new(),
    );
    assert_eq!(games[0]["name"], "The Trial");
    assert_eq!(games[0]["owned"], false);
}

#[test]
fn conflicting_title_ids_cannot_match_by_name() {
    let mut games = vec![json!({"id":"p:A","name":"Halo","productId":"A","owned":true})];
    let catalog = json!({"A":{"titleId":"42"}});
    let played = [7, 42].map(|id| game(&json!({"name":"Halo","titleId":id})).unwrap());
    merge(
        &mut games,
        played.into(),
        catalog.as_object().unwrap(),
        &Map::new(),
    );
    assert_eq!(games[0]["titleId"], "42");
    assert_eq!(games[1]["id"], "t:7");
    assert_eq!(games[1]["owned"], false);
}
