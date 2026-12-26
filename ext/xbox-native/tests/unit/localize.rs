use super::*;

#[test]
fn damaged_store_names_use_cached_translations_while_refreshing() {
    let mut game = json!({"name":"Game","source":"xbox","localized":{
        "zh-CN":{"name":"G�me","nameVerified":true}, "zh-TW":{"name":"遊戲"}
    }});
    assert_eq!(display_name(&game, "zh-CN"), "遊戲");
    game["localized"]["zh-TW"]["name"] = json!("?????");
    assert_eq!(display_name(&game, "zh-CN"), "Game");
    game["source"] = json!("manual");
    assert_eq!(display_name(&game, "zh-CN"), "G�me");
}

#[test]
fn refreshing_english_preserves_other_locales_and_uses_product_languages() {
    let mut game = json!({"name":"Old","developer":"Studio","skuIds":["A"],
        "localized":{"zh-CN":{"name":"旧译名"}},"supportedLanguages":["tr"]});
    refresh_game(
        &mut game,
        "en",
        &json!({
            "name":"New", "img":"new-cover", "developer":null, "publisher":"Label",
            "supportedLanguages":["en","fr"],"skuLanguages":{"A":["en"],"B":["fr"]}
        }),
    );
    assert_eq!(game["name"], "New");
    assert_eq!(game["img"], "new-cover");
    assert_eq!(game["developer"], "Studio");
    assert_eq!(game["publisher"], "Label");
    assert_eq!(game["localized"]["zh-CN"]["name"], "旧译名");
    assert_eq!(game["supportedLanguages"], json!(["en", "fr"]));
}

#[test]
fn selects_uncached_xbox_games_and_refreshes_when_forced() {
    let snapshot = GameIndex::build(json!({"games":[
        {"id":"store","source":"xbox","productId":"p1"},
        {"id":"history","source":"xbox","titleId":"42"},
        {"id":"empty","source":"xbox","productId":""},
        {"id":"cached","source":"xbox","productId":"p2","localized":{"zh-CN":{}}},
        {"id":"manual","source":"manual","productId":"p3"}
    ]}));
    let products = targets(&snapshot, "zh-CN", false);
    assert_eq!(
        products
            .iter()
            .map(|target| target.id.as_str())
            .collect::<Vec<_>>(),
        vec!["store", "history"]
    );
    assert!(products[1].history);
    assert_eq!(targets(&snapshot, "zh-CN", true).len(), 3);
}

#[test]
fn older_synced_games_receive_languages_without_changing_their_titles() {
    for lang in ["zh-CN", "en"] {
        let index = GameIndex::build(json!({"lang":lang, "sync":{"libAt":1},"games":[
            {"id":"one","source":"xbox","name":"Forza","productId":"P","localized":{"zh-CN":{"name":"极限竞速"}}},
            {"id":"two","source":"xbox","name":"Other","productId":"Q","supportedLanguages":[],"localized":{"zh-CN":{}}}
        ]}));
        let batch = targets(&index, lang, false);
        assert_eq!(batch.len(), 1);
        let entries = HashMap::from([(
            "one".to_owned(),
            json!({"supportedLanguages":["zh-cn","en-us"]}),
        )]);
        let saved = index.updated(merge(&index, lang, &batch, &entries));
        let delta = saved.delta(index.view()["revision"].as_u64().unwrap() as u32);
        assert_eq!(delta["changes"][0][1]["supportedLanguage"], lang);
        assert_eq!(
            saved.records[0].game["localized"],
            index.records[0].game["localized"]
        );
        assert!(targets(&saved, lang, false).is_empty());
    }
}

#[test]
fn rechecks_suspicious_store_names_once_and_keeps_other_cached_data() {
    let snapshot = GameIndex::build(json!({"lang":"zh-CN","games":[
        {"id":"ad","name":"Game","source":"xbox","productId":"p1",
         "localized":{"zh-CN":{"name":"体验刺激的合作游戏。","img":"cover"}}},
        {"id":"real","name":"Party","source":"xbox","productId":"p2",
         "localized":{"zh-CN":{"name":"一起派对！"}}},
        {"id":"excerpt","name":"Journey","source":"xbox","productId":"p4",
         "localized":{"zh-CN":{"name":"与好友并肩作战探索神秘大陆"}}},
        {"id":"ok","source":"xbox","productId":"p3","localized":{"zh-CN":{"name":"极限竞速"}}},
        {"id":"history","source":"xbox","titleId":"42","localized":{"zh-CN":{"name":"一起派对！"}}}
    ]}));
    let products = targets(&snapshot, "zh-CN", false);
    assert_eq!(products.len(), 3);
    let mut entries = HashMap::from([
        ("ad".to_owned(), Value::Null),
        ("real".to_owned(), json!({"name":"一起派对！"})),
        ("excerpt".to_owned(), json!({"name":"Journey"})),
    ]);
    let saved = snapshot.updated(merge(&snapshot, "zh-CN", &products, &entries));
    assert_eq!(saved.records[2].game["localized"]["zh-CN"], json!({}));
    let retry = targets(&saved, "zh-CN", false);
    assert_eq!(retry.len(), 1);
    assert_eq!(retry[0].id, "ad");
    entries.insert("ad".to_owned(), json!({"name":"Game"}));
    let fixed = saved.updated(merge(&saved, "zh-CN", &retry, &entries));
    assert_eq!(
        fixed.records[0].game["localized"]["zh-CN"],
        json!({"img":"cover"})
    );
    assert_eq!(
        fixed.records[1].game["localized"]["zh-CN"]["name"],
        "一起派对！"
    );
    assert!(targets(&fixed, "zh-CN", false).is_empty());
}

#[test]
fn merge_preserves_other_locales_and_latest_game_changes() {
    let snapshot = GameIndex::build(
        json!({"games":[{"id":"store","name":"Forza","img":"old","source":"xbox","productId":"p1","localized":{"tr":{"name":"Yarış"}}}]}),
    );
    let products = targets(&snapshot, "zh-CN", false);
    let latest = GameIndex::build(
        json!({"games":[{"id":"store","name":"Forza","img":"old","source":"xbox","productId":"p1","minutes":42,"localized":{"tr":{"name":"Yarış"}}}]}),
    );
    let entries = HashMap::from([("store".to_owned(), json!({"name":"极限竞速","img":"new"}))]);
    let games = merge(&latest, "zh-CN", &products, &entries).translations;
    assert_eq!(games[&0]["minutes"], 42);
    assert_eq!(games[&0]["localized"]["tr"]["name"], "Yarış");
    assert_eq!(
        games[&0]["localized"]["zh-CN"],
        json!({"name":"极限竞速","img":"new"})
    );
}

#[test]
fn merge_ignores_removed_replaced_or_concurrently_localized_games() {
    let snapshot = GameIndex::build(json!({"games":[
        {"id":"removed","source":"xbox","productId":"p1"},
        {"id":"replaced","source":"xbox","productId":"p2"},
        {"id":"changed","source":"xbox","titleId":"42"},
        {"id":"cached","source":"xbox","productId":"p3"}
    ]}));
    let products = targets(&snapshot, "zh-CN", false);
    let latest = GameIndex::build(json!({"games":[
        {"id":"replaced","source":"xbox","productId":"different"},
        {"id":"changed","source":"xbox","titleId":"43"},
        {"id":"cached","source":"xbox","productId":"p3","localized":{"zh-CN":{"name":"用户已有译名"}}}
    ]}));
    let entries = ["removed", "replaced", "changed", "cached"]
        .into_iter()
        .map(|id| (id.to_owned(), json!({"name":"新译名"})))
        .collect();
    assert!(
        merge(&latest, "zh-CN", &products, &entries)
            .translations
            .is_empty()
    );
}

#[test]
fn partial_refresh_keeps_the_cached_title_and_updates_the_cover() {
    let snapshot = GameIndex::build(json!({"games":[
        {"id":"one","name":"Game","source":"xbox","productId":"p1",
         "localized":{"tr":{"name":"Oyun","img":"old"}}}
    ]}));
    let products = targets(&snapshot, "tr", true);
    let mut entries = HashMap::from([("one".to_owned(), Value::Null)]);
    assert!(
        merge(&snapshot, "tr", &products, &entries)
            .translations
            .is_empty()
    );
    entries.insert("one".into(), json!({"name":"", "img":"new"}));
    let changes = merge(&snapshot, "tr", &products, &entries);
    assert_eq!(
        changes.translations[&0]["localized"]["tr"],
        json!({"name":"Oyun","img":"new"})
    );
}

#[test]
fn unchanged_or_missing_translations_are_cached_without_duplicates() {
    let snapshot = GameIndex::build(
        json!({"lang":"tr","games":[{"id":"one","name":"Game","img":"cover","source":"xbox","productId":"p1"}]}),
    );
    let products = targets(&snapshot, "tr", false);
    let entries = HashMap::from([("one".to_owned(), json!({"name":"Game","img":"cover"}))]);
    let games = merge(&snapshot, "tr", &products, &entries).translations;
    assert_eq!(games[&0]["localized"]["tr"], json!({}));
    let saved = snapshot.updated(Patch {
        translations: games,
        ..Default::default()
    });
    assert!(targets(&saved, "tr", false).is_empty());
    assert_eq!(
        saved.delta(snapshot.view()["revision"].as_u64().unwrap() as u32)["changes"],
        json!([])
    );
    assert!(
        merge(&saved, "tr", &targets(&saved, "tr", true), &entries)
            .translations
            .is_empty()
    );
}
