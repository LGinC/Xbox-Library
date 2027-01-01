use super::*;

#[test]
fn languages_status_tags_issues_and_named_filters_follow_edits() {
    let data = crate::model::open(json!({
        "games":[{"id":"a","name":"A","supportedLanguages":["zh_CN","zh-HK"]},
            {"id":"b","name":"B","supportedLanguages":["en-US"]},{"id":"c","name":"C"}],
        "mc":{"a":{"status":"notfound"},"b":{"status":"error"},"c":{"status":"ok","year":1995}},
        "marks":{"a":{"later":1}}
    }))
    .unwrap();
    let mut index = GameIndex::build(data);
    for lang in ["zh", "hans", "hant"] {
        assert_eq!(index.count(json!({"language":lang}), String::new()), 1);
    }
    assert_eq!(index.count(json!({"language":"unknown"}), "C".into()), 1);
    assert_eq!(index.count(json!({"issues":"all"}), String::new()), 3);
    for issue in ["unmatched", "suspect", "error"] {
        assert_eq!(index.count(json!({"issues":issue}), String::new()), 1);
    }
    for (action, args) in [
        ("tags", json!({"id":"a","tags":["RPG"]})),
        ("status", json!({"id":"a","status":"finished"})),
    ] {
        index = index.updated(index.edit(action, &args, 50).unwrap());
    }
    let filters = json!({"language":"zh","status":"finished","tag":"RPG"});
    assert_eq!(index.count(filters.clone(), String::new()), 1);
    assert!(
        index
            .edit("status", &json!({"id":"a","status":"invalid"}), 51)
            .is_err()
    );
    assert!(
        index
            .edit("tags", &json!({"id":"a","tags":[42]}), 51)
            .is_err()
    );
    let mut snapshot = index.snapshot();
    assert_eq!(snapshot["marks"]["a"]["later"], 1);
    assert_eq!(snapshot["marks"]["a"]["statusAt"], 50);
    crate::model::preference(&mut snapshot,"lists",json!({"My RPGs":{"view":"later","query":"A","filters":filters,"sort":{"key":"user","dir":"desc"}}})).unwrap();
    let text = crate::backup::create(&snapshot);
    let mut restored = crate::model::open(crate::backup::parse(&text).unwrap()).unwrap();
    crate::model::preference(&mut restored, "applyList", json!("My RPGs")).unwrap();
    assert_eq!(restored["filters"], filters);
    assert_eq!(restored["view"], "later");
    assert_eq!(restored["stamps"]["a"]["tags"], 50);
}

#[test]
fn old_ports_with_matching_titles_keep_their_scores() {
    let score = json!({"status":"ok","slug":"goldeneye-007","title":"GoldenEye 007","year":1997,"meta":96,"user":8.5});
    let marks = json!({"later":1,"rating":8});
    let data = crate::model::open(json!({
        "games":[{"id":"golden","name":"GoldenEye 007","owned":true,"devices":["XboxOne","XboxSeries"],"releaseDate":"2023-01-27T00:00:00Z"}],
        "mc":{"golden":score},"marks":{"golden":marks}
    }))
    .unwrap();
    let score = data["mc"]["golden"].clone();
    let marks = data["marks"]["golden"].clone();
    let index = GameIndex::build(data);
    let view = index.view();
    assert_eq!(view["games"][0]["sus"], false);
    assert_eq!(view["games"][0]["year"], 1997);
    assert_eq!(view["games"][0]["score"], score);
    assert_eq!(index.count(json!({"issues":"suspect"}), String::new()), 0);
    assert_eq!(index.snapshot()["marks"]["golden"], marks);

    for (name, title, year, suspect) in [
        (
            "GOLDENEYE 007\u{2122} (Xbox One)",
            "GoldenEye 007",
            1997,
            false,
        ),
        ("Quake", "Quake", 1996, false),
        ("GoldenEye 007 Reloaded", "GoldenEye 007", 1997, true),
        ("GoldenEye 007", "GoldenEye 007 Remastered", 1997, true),
        ("DOOM", "DOOM II", 1993, true),
        ("GoldenEye 007", "", 1997, true),
        ("", "", 1997, true),
    ] {
        let game = json!({"name":name,"owned":true,"devices":["XboxOne"]});
        let fields = json!({"mc":{"status":"ok","title":title,"year":year}});
        assert_eq!(row(&game, &json!({}), &fields)["sus"], suspect, "{name}");
    }
    assert_eq!(
        row(
            &json!({"name":"Quake","owned":true}),
            &json!({}),
            &json!({"mc":{"status":"ok","year":1996}})
        )["sus"],
        true
    );

    let mut wrong_score = score.clone();
    wrong_score["title"] = json!("GoldenEye 007 Reloaded");
    let mut patch = Patch::default();
    patch
        .fields
        .insert(("mc", "golden".into()), Some(wrong_score));
    let changed = index.updated(patch);
    assert_eq!(changed.view()["games"][0]["sus"], true);
    assert_eq!(changed.count(json!({"issues":"suspect"}), String::new()), 1);
    assert_eq!(changed.snapshot()["marks"]["golden"], marks);

    let mut patch = Patch::default();
    patch.fields.insert(("mc", "golden".into()), Some(score));
    let restored = changed.updated(patch);
    assert_eq!(restored.view()["games"][0]["sus"], false);
    assert_eq!(
        restored.count(json!({"issues":"suspect"}), String::new()),
        0
    );
}

#[test]
fn perfect_filter_report_and_details_require_the_same_completion_evidence() {
    let index = GameIndex::build(json!({"games":[
        {"id":"rounded", "progress":100, "ach":{"cur":199,"total":200}},
        {"id":"partial", "progress":100, "ach":{"cur":19,"total":0,"gs":950,"gsTotal":1000}},
        {"id":"unknown", "progress":100, "ach":{"cur":19,"gs":0,"gsTotal":0}},
        {"id":"score", "progress":100, "ach":{"cur":19,"gs":1000,"gsTotal":1000}},
        {"id":"count", "ach":{"cur":10,"total":10}}, {"id":"legacy", "progress":100}
    ]}));
    assert_eq!(index.count(json!({"status":"perfect"}), String::new()), 3);
    assert_eq!(
        crate::summary::summary(
            &index.rows,
            2027,
            1,
            &mut crate::calendar::Calendar::new(crate::calendar::utc_month_start)
        )
        .unwrap()["completed"],
        3
    );
    let games = index.view()["games"]
        .as_array()
        .unwrap()
        .iter()
        .map(|game| game["completed"] == true)
        .collect::<Vec<_>>();
    assert_eq!(games, [false, false, false, true, true, true]);
    assert!(!index.completed_with_total("score".into(), 20));
    assert!(index.completed_with_total("partial".into(), 19));
}

#[test]
fn manual_play_state_precedes_thresholds_and_history() {
    let game = json!({"id":"1","name":"Halo","played":true,"minutes":119});
    let mut settings = json!({"rule":true,"minHours":2,"minPct":1});
    assert_eq!(row(&game, &settings, &json!({}))["played"], false);
    assert_eq!(
        row(&game, &settings, &json!({"marks":{"played":123}}))["played"],
        true
    );
    settings["rule"] = json!(false);
    assert_eq!(
        row(&game, &settings, &json!({"marks":{"unplayed":124}}))["played"],
        false
    );
}

#[test]
fn cached_hltb_years_are_available_to_the_library_and_reports() {
    let game = json!({"id":"a", "name":"Game", "releaseDate":"2021-01-01"});
    let mut fields = json!({"hltb":{"status":"ok", "year":2020.0}});
    assert_eq!(row(&game, &json!({}), &fields)["year"], 2020);
    fields["hltb"]["year"] = json!(2020.5);
    assert_eq!(row(&game, &json!({}), &fields)["year"], 2021);
}

#[test]
fn reads_release_date_and_midnight_utc() {
    assert_eq!(timestamp(&json!("2020-01-01")), Some(1577836800000));
    assert_eq!(
        timestamp(&json!("2020-01-01T08:00:00+08:00")),
        Some(1577836800000)
    );
    assert_eq!(timestamp(&json!("not a date")), None);
}

#[test]
fn store_genres_and_release_date_fill_missing_metacritic_data() {
    let game =
        json!({"id":"1","name":"Halo","genres":["Shooter"],"releaseDate":"2021-11-15T18:00:00Z"});
    let mut data = json!({"games":[game],"marks":{},"settings":{},"mc":{"1":{"status":"notfound"}},"libraryView":"all"});
    let index = GameIndex::build(data.clone());
    let view = index.view();
    assert_eq!(view["genres"], json!(["Shooter"]));
    assert_eq!(view["games"][0]["score"]["genres"], json!(["Shooter"]));
    assert_eq!(view["games"][0]["score"]["status"], "notfound");
    assert_eq!(view["games"][0]["year"], 2021);
    assert_eq!(index.count(json!({"genre":"Shooter"}), String::new()), 1);

    data["mc"]["1"] = json!({"status":"ok","genres":["Action"],"year":2020});
    let index = GameIndex::build(data);
    assert_eq!(
        index.view()["games"][0]["score"]["genres"],
        json!(["Action"])
    );
    assert_eq!(index.view()["games"][0]["year"], 2020);
}

#[test]
fn language_list_keeps_regions_and_separates_chinese_scripts() {
    let index = GameIndex::build(json!({"games":[
        {"id":"a","supportedLanguages":["zh","zh-Hans","zh-TW","zh-hant-HK","EN_us"," en-US ","en-gb","qaa","neutral","!!!"]},
        {"id":"b"}
    ]}));
    assert_eq!(
        index.supported_languages("a".into()),
        json!({
            "zh-Hans":["zh","zh-hans"],"zh-Hant":["zh-hant-hk","zh-tw"],
            "en":["en-gb","en-us"],"qaa":["qaa"]
        })
    );
    assert_eq!(index.supported_languages("b".into()), json!({}));
    assert_eq!(index.supported_languages("missing".into()), json!({}));
}

#[test]
fn company_fields_are_normalized_in_full_and_incremental_views() {
    let mut data = crate::model::open(json!({
        "games":[
            {"id":"a","name":"A","type":"Game","developer":"  Studio  ","publisher":" Publisher "},
            {"id":"b","name":"B","type":"App","developer":42,"publisher":"  "},
            {"id":"c","name":"C"}
        ]
    }))
    .unwrap();
    let before = GameIndex::build(data.clone());
    let view = before.view();
    assert_eq!(view["games"][0]["type"], "Game");
    assert_eq!(view["games"][0]["developer"], "Studio");
    assert_eq!(view["games"][0]["publisher"], "Publisher");
    assert_eq!(view["games"][1]["type"], "App");
    assert!(view["games"][1]["developer"].is_null());
    assert!(view["games"][1]["publisher"].is_null());
    assert!(view["games"][2]["developer"].is_null());
    assert!(view["games"][2]["publisher"].is_null());

    data["games"][0]["developer"] = json!(" New Studio ");
    data["games"][0]["publisher"] = json!("New Publisher");
    let after = GameIndex::reconcile(data, Some(&before));
    let changed = &after.delta(before.revision)["changes"][0][1];
    assert_eq!(changed["type"], "Game");
    assert_eq!(changed["developer"], "New Studio");
    assert_eq!(changed["publisher"], "New Publisher");
}

#[test]
fn large_library_shares_unchanged_rows_and_combines_missed_revisions() {
    let games: Vec<_> = (0..1729)
        .map(|i| json!({"id":i.to_string(), "name":format!("Game {i}")}))
        .collect();
    let first = GameIndex::build(crate::model::open(json!({"games":games})).unwrap());
    let mut patch = Patch::default();
    for i in 0..200 {
        let mut game = first.records[i].game.clone();
        game["localized"]["zh-CN"]["name"] = json!(format!("译名{i}"));
        patch.translations.insert(i, game);
    }
    let translated = first.updated(patch);
    let mut patch = Patch::default();
    for i in 198..213 {
        patch.fields.insert(
            ("mc", i.to_string()),
            Some(json!({"status":"ok","genres":["Action"],"user":8})),
        );
    }
    patch.fields.insert(
        ("hltb", "199".into()),
        Some(json!({"status":"ok","main":12})),
    );
    let scored = translated.updated(patch);
    let edited = scored.updated(
        scored
            .edit("note", &json!({"id":"199","note":"keep"}), 1)
            .unwrap(),
    );
    for (old, new, count) in [
        (&first, &translated, 200),
        (&translated, &scored, 15),
        (&scored, &edited, 1),
    ] {
        let changed = old
            .rows
            .iter()
            .zip(new.rows.iter())
            .filter(|(a, b)| !Arc::ptr_eq(a, b))
            .count();
        assert_eq!(changed, count);
        let delta = new.delta(old.revision);
        assert!(delta.get("games").is_none() && delta.get("extras").is_none());
        assert_eq!(delta["changes"].as_array().unwrap().len(), count);
    }
    assert_eq!(
        edited.delta(first.revision)["changes"]
            .as_array()
            .unwrap()
            .len(),
        213
    );
    assert_eq!(
        edited.count(json!({"genre":"Action","minHours":10}), "译名".into()),
        1
    );
    assert_eq!(edited.game_view(199)["mark"]["note"], "keep");
    assert_eq!(edited.game_view(199)["title"], "译名199");
    assert!(scored.game_view(199)["mark"].is_null());
    assert!(Arc::ptr_eq(&first.records[1700], &edited.records[1700]));
    let restored = GameIndex::build(edited.snapshot());
    assert_eq!(restored.game_view(199), edited.game_view(199));
    assert!(restored.delta(edited.revision)["games"].is_array());
}

#[test]
fn skipped_revisions_keep_the_latest_settings_without_resending_them_on_game_edits() {
    let first =
        GameIndex::build(crate::model::open(json!({"games":[{"id":"a","name":"A"}]})).unwrap());
    let mut patch = Patch::default();
    let mut settings = first.meta["settings"].clone();
    settings["hunter"] = json!({"xuid":"", "day":50, "month":500, "marks":{}});
    patch.meta.insert("settings".into(), settings.clone());
    let saved = first.updated(patch);
    let edited = saved.updated(
        saved
            .edit("note", &json!({"id":"a","note":"track"}), 1)
            .unwrap(),
    );
    assert_eq!(edited.delta(first.revision)["settings"], settings);
    assert!(edited.delta(saved.revision).get("settings").is_none());
    let mut data = edited.snapshot();
    data["settings"]["hunter"]["day"] = json!(100);
    let synced = GameIndex::reconcile(data, Some(&edited));
    assert_eq!(
        synced.delta(edited.revision)["settings"]["hunter"]["day"],
        100
    );
}

#[test]
fn price_and_profile_patches_share_the_library_and_isolate_older_snapshots() {
    let data = crate::model::open(json!({
        "games":[{"id":"a","name":"A"}], "marks":{"a":{"rating":8},"hidden":{"note":"keep"}},
        "stamps":{"hidden":{"later":42}},
        "orders":[{"orderDate":"2024-06-08","orderLineItems":[{"productId":"A"}]},
                  {"orderDate":"2024-06-08","orderLineItems":[{"productId":"B"}]}],
        "_profiles":{"1":{"games":[]}, "2":{"games":[{"name":"private"}]}}
    }))
    .unwrap();
    let first = GameIndex::build(data.clone());
    let price = json!({"currency":"CNY","rates":{"USD":{"rate":0.125,"date":"2024-06-08"}},
        "totalMinor":800,"lines":[800]});
    let patch = crate::exchange::price_patch(&first.orders, "CNY", [(1, price.clone())]).unwrap();
    let priced = first.updated(patch);
    assert_eq!(priced.library_revision, first.library_revision);
    assert_ne!(priced.orders_revision, first.orders_revision);
    assert_eq!(priced.delta(first.revision)["changes"], json!([]));
    assert_eq!(priced.orders[1]["localPrice"], price);
    assert!(Arc::ptr_eq(&first.orders[0], &priced.orders[0]));
    assert!(Arc::ptr_eq(&first.profiles, &priced.profiles));
    let deleted = priced.updated(Patch {
        delete_profile: Some("1".into()),
        ..Default::default()
    });
    assert!(!deleted.has_profile("1") && priced.has_profile("1"));
    assert!(Arc::ptr_eq(&priced.profiles["2"], &deleted.profiles["2"]));
    assert!(Arc::ptr_eq(&priced.orders, &deleted.orders));
    assert_eq!(deleted.orders_revision, priced.orders_revision);
    assert_eq!(deleted.library_revision, first.library_revision);
    assert!(Arc::ptr_eq(&first.records, &deleted.records));
    assert!(Arc::ptr_eq(&first.rows, &deleted.rows));
    assert!(Arc::ptr_eq(&first.positions, &deleted.positions));
    assert!(Arc::ptr_eq(&first.rest, &deleted.rest));
    assert_eq!(first.snapshot(), data);
    assert_eq!(
        crate::personal::export(&deleted.personal_data()),
        crate::personal::export(&data)
    );
    assert!(deleted.backup_data().get("orders").is_none());
    assert!(deleted.backup_data().get("_profiles").is_none());
}

#[test]
fn order_revision_tracks_receipts_and_account_not_game_changes() {
    let mut data = crate::model::open(json!({"account":{"xuid":"1"}})).unwrap();
    let first = GameIndex::build(data.clone());
    data["games"] = json!([{"id":"a","name":"A"}]);
    data["settings"]["rule"] = json!(false);
    let added = GameIndex::reconcile(data.clone(), Some(&first));
    assert_eq!(added.orders_revision, first.orders_revision);
    assert!(Arc::ptr_eq(&first.orders, &added.orders));
    data["orders"] = json!([{"orderDate":1}]);
    let purchase = GameIndex::reconcile(data.clone(), Some(&added));
    assert_ne!(purchase.orders_revision, added.orders_revision);
    data["account"]["xuid"] = json!("2");
    let switched = GameIndex::reconcile(data.clone(), Some(&purchase));
    assert_ne!(switched.orders_revision, purchase.orders_revision);
    assert_ne!(
        GameIndex::build(data).orders_revision,
        switched.orders_revision
    );
}

#[test]
fn clearing_a_match_removes_only_its_genres_and_keeps_orphaned_marks() {
    let data = crate::model::open(json!({
        "games":[{"id":"a","name":"A","genres":["Strategy"]},{"id":"b","name":"B"}],
        "marks":{"hidden-game":{"note":"keep"}},
        "mc":{"a":{"status":"ok","genres":["Racing","Action"]},"b":{"status":"ok","genres":["Action"]}},
        "overrides":{"a":"first"}
    })).unwrap();
    let index = GameIndex::build(data.clone());
    assert_eq!(index.snapshot(), data);
    let next = index.updated(index.edit("match", &json!({"id":"a"}), 1).unwrap());
    assert_eq!(next.view()["genres"], json!(["Action", "Strategy"]));
    let saved = next.snapshot();
    assert!(saved["mc"].get("a").is_none() && saved["overrides"].get("a").is_none());
    assert_eq!(saved["marks"], data["marks"]);
    assert_eq!(index.snapshot(), data);
}

#[test]
fn the_picker_remembers_drawn_ids_across_sync_and_reordering() {
    let mut data = crate::model::open(json!({
        "games":[{"id":"a","name":"A"},{"id":"b","name":"B"},{"id":"c","name":"C"}]
    }))
    .unwrap();
    let mut first = GameIndex::build(data.clone());
    assert_eq!(first.pick(String::new(), 0.0, false), Some(0));
    let mut synced = GameIndex::reconcile(data.clone(), Some(&first));
    assert_eq!(synced.pick(String::new(), 0.0, false), Some(1));
    data["games"].as_array_mut().unwrap().reverse();
    let mut reordered = GameIndex::reconcile(data, Some(&synced));
    assert_eq!(reordered.pick(String::new(), 0.99, false), Some(0));
}

#[test]
fn inventory_reuses_matching_ids_and_only_sends_the_changed_game_when_order_is_stable() {
    let mut data = crate::model::open(json!({
        "games":[{"id":"a","name":"A"},{"id":"b","name":"B"}],
        "marks":{"a":{"note":"keep"}}
    }))
    .unwrap();
    let before = GameIndex::build(data.clone());
    data["games"][1]["minutes"] = json!(128);
    let synced = GameIndex::reconcile(data.clone(), Some(&before));
    assert!(Arc::ptr_eq(&before.rows[0], &synced.rows[0]));
    assert!(!Arc::ptr_eq(&before.rows[1], &synced.rows[1]));
    assert_eq!(
        synced.delta(before.revision)["changes"],
        json!([[1, synced.game_view(1)]])
    );
    data["games"].as_array_mut().unwrap().reverse();
    let reordered = GameIndex::reconcile(data.clone(), Some(&synced));
    assert!(Arc::ptr_eq(&synced.rows[0], &reordered.rows[1]));
    assert_eq!(
        reordered.delta(synced.revision)["games"][1]["mark"]["note"],
        "keep"
    );
    assert_eq!(reordered.snapshot(), data);
}
