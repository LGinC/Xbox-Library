use super::*;

#[test]
fn selects_uncached_xbox_games_and_refreshes_when_forced() {
    let snapshot = json!({"games":[
        {"id":"store","source":"xbox","productId":"p1"},
        {"id":"history","source":"xbox","titleId":"42"},
        {"id":"cached","source":"xbox","productId":"p2","localized":{"zh-CN":{}}},
        {"id":"manual","source":"manual","productId":"p3"}
    ]});
    let (products, history) = targets(&snapshot, "zh-CN", false);
    assert_eq!(
        products
            .iter()
            .map(|target| target.id.as_str())
            .collect::<Vec<_>>(),
        vec!["store"]
    );
    assert_eq!(
        history
            .iter()
            .map(|target| target.id.as_str())
            .collect::<Vec<_>>(),
        vec!["history"]
    );
    assert_eq!(targets(&snapshot, "zh-CN", true).0.len(), 2);
}

#[test]
fn merge_preserves_other_locales_and_latest_game_changes() {
    let snapshot = json!({"games":[{"id":"store","name":"Forza","img":"old","source":"xbox","productId":"p1","localized":{"tr":{"name":"Yarış"}}}]});
    let (products, _) = targets(&snapshot, "zh-CN", false);
    let latest = json!({"games":[{"id":"store","name":"Forza","img":"old","source":"xbox","productId":"p1","minutes":42,"localized":{"tr":{"name":"Yarış"}}}]});
    let entries = HashMap::from([("store".to_owned(), json!({"name":"极限竞速","img":"new"}))]);
    let games = merge(&latest, "zh-CN", &products, &entries).unwrap();
    assert_eq!(games[0]["minutes"], 42);
    assert_eq!(games[0]["localized"]["tr"]["name"], "Yarış");
    assert_eq!(
        games[0]["localized"]["zh-CN"],
        json!({"name":"极限竞速","img":"new"})
    );
}

#[test]
fn merge_ignores_removed_replaced_or_concurrently_localized_games() {
    let snapshot = json!({"games":[
        {"id":"removed","source":"xbox","productId":"p1"},
        {"id":"replaced","source":"xbox","productId":"p2"},
        {"id":"changed","source":"xbox","titleId":"42"},
        {"id":"cached","source":"xbox","productId":"p3"}
    ]});
    let (mut products, history) = targets(&snapshot, "zh-CN", false);
    products.extend(history);
    let latest = json!({"games":[
        {"id":"replaced","source":"xbox","productId":"different"},
        {"id":"changed","source":"xbox","titleId":"43"},
        {"id":"cached","source":"xbox","productId":"p3","localized":{"zh-CN":{"name":"用户已有译名"}}}
    ]});
    let entries = ["removed", "replaced", "changed", "cached"]
        .into_iter()
        .map(|id| (id.to_owned(), json!({"name":"新译名"})))
        .collect();
    assert!(merge(&latest, "zh-CN", &products, &entries).is_none());
}

#[test]
fn unchanged_or_missing_translations_are_cached_without_duplicates() {
    let snapshot = json!({"games":[{"id":"one","name":"Game","img":"cover","source":"xbox","productId":"p1"}]});
    let (products, _) = targets(&snapshot, "tr", false);
    let entries = HashMap::from([("one".to_owned(), json!({"name":"Game","img":"cover"}))]);
    let games = merge(&snapshot, "tr", &products, &entries).unwrap();
    assert_eq!(games[0]["localized"]["tr"], json!({}));
    assert!(targets(&json!({"games":games}), "tr", false).0.is_empty());
}
