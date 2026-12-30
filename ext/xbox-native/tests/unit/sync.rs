use super::*;

#[test]
fn keeps_manual_games_user_edits_and_hidden_products_but_drops_play_data() {
    let snapshot = json!({
        "games":[
            {"id":"p:P1","name":"Ori","source":"xbox","productId":"P1","minutes":99,"localized":{"tr":{"name":"Ori"}}},
            {"id":"t:2","name":"Borrowed","source":"xbox","owned":false},
            {"id":"m:local","name":"Local","source":"manual"}
        ],
        "hidden":{"p:OLD":{"name":"Gone","game":{"id":"p:OLD","source":"xbox","name":"Gone"}},"p:P3":{"name":"Hidden","game":{"id":"p:P3","productId":"P3","name":"Hidden"}}},
        "marks":{"p:P1":{"note":"hello"}}, "hltb":{"p:P1":{"manual":true,"main":8}},
        "sync":{"fetchAt":8}
    });
    let inventory = Inventory {
        games: vec![
            json!({"id":"p:P1","name":"Ori","titleId":"1","productId":"P1","owned":true}),
            json!({"id":"p:P3","name":"Hidden","titleId":"3","productId":"P3","owned":true}),
            json!({"id":"p:P4","name":"Gold","productId":"P4","owned":false,"subscription":"GamesWithGold"}),
        ],
        extras: vec![json!({"productId":"D","name":"Extra","parentProductId":"P1"})],
        ..Default::default()
    };
    let (patch, summary) = combine(&snapshot, json!({"xuid":"123"}), inventory, 50);
    assert_eq!(
        summary,
        SyncResult {
            owned: 1,
            gold: 1,
            history: 0,
            time_unavailable: false,
            extras_unavailable: false,
            extras: 1,
            added: 1,
            hidden: 1
        }
    );
    assert_eq!(patch["games"].as_array().unwrap().len(), 3);
    assert_eq!(patch["games"][0]["localized"]["tr"]["name"], "Ori");
    assert!(patch["games"][0].get("minutes").is_none());
    assert_eq!(patch["games"][2]["id"], "m:local");
    assert!(patch.get("marks").is_none() && patch.get("hltb").is_none());
    assert_eq!(patch["hidden"]["p:P3"]["game"]["owned"], true);
    assert!(patch["hidden"]["p:OLD"]["game"].is_null());
    assert_eq!(patch["sync"], json!({"fetchAt":8,"libAt":50}));
}

#[test]
fn sync_replaces_manual_store_selections_only_for_the_same_product() {
    let snapshot = json!({"games":[
        {"id":"p:A","source":"manual","productId":"A","name":"Game"},
        {"id":"m:game","source":"manual","productId":"B","name":"Game","devices":["PC"],"img":"cover"},
        {"id":"p:C","source":"manual","productId":"C","name":"Game"}
    ],"marks":{"m:game":{"note":"keep"}}});
    let inventory = Inventory {
        games: vec![
            json!({"id":"p:A","source":"xbox","productId":"A","owned":true,"name":"Game"}),
            json!({"id":"t:7","source":"xbox","productId":"B","owned":false,"name":"Game"}),
        ],
        ..Default::default()
    };
    let (patch, summary) = combine(&snapshot, json!({}), inventory, 50);
    assert_eq!(summary.owned, 1);
    assert_eq!(summary.history, 1);
    assert_eq!(patch["games"].as_array().unwrap().len(), 3);
    assert_eq!(patch["games"][0]["owned"], true);
    assert_eq!(patch["games"][1]["devices"], json!(["PC"]));
    assert_eq!(patch["games"][1]["img"], "cover");
    assert_eq!(patch["games"][2]["id"], "p:C");
    assert_eq!(patch["marks"]["t:7"]["note"], "keep");
}

#[test]
fn edition_round_trip_keeps_personal_data_and_activity_even_when_hidden() {
    let base = json!({"id":"p:B","source":"xbox","name":"Standard","productId":"B","owned":true,"minutes":100});
    let edition = json!({"id":"p:E","source":"xbox","name":"Deluxe","productId":"E","owned":true,"baseProductIds":["B"],"minutes":120});
    let mut data = crate::model::open(json!({
        "games":[base],"sync":{"libAt":1},
        "marks":{"p:B":{"rating":9,"note":"saved","tags":["rpg"]},"p:E":{"later":3}},
        "stamps":{"p:B":{"rating":6,"later":5},"p:E":{"rating":2,"later":4}},
        "overrides":{"p:B":"chosen"},"mc":{"p:B":{"slug":"chosen"}},
        "hltb":{"p:B":{"manual":true,"main":12}},
        "home":{"challenge":{"month":"2026-12","base":["p:B","p:E"]}},
        "activity":{"since":1,"log":[{"at":2,"changes":[{"id":"p:B","name":"Standard","added":false,"minutes":10,"achievements":0,"points":0}]}]}
    })).unwrap();
    let sync = |data: &mut Value, game, now| {
        let inventory = Inventory {
            games: vec![game],
            ..Default::default()
        };
        let (mut patch, result) = combine(data, json!({}), inventory, now);
        data.as_object_mut()
            .unwrap()
            .append(patch.as_object_mut().unwrap());
        assert_eq!(result.added, 0);
        result.hidden
    };
    assert_eq!(sync(&mut data, edition, 10), 0);
    assert_eq!(
        data["marks"],
        json!({"p:E":{"rating":9,"note":"saved","tags":["rpg"]}})
    );
    assert_eq!(data["stamps"], json!({"p:E":{"rating":6,"later":5}}));
    assert_eq!(data["home"]["challenge"]["base"], json!(["p:E"]));
    assert_eq!(data["activity"]["log"][0]["changes"][0]["id"], "p:E");
    assert_eq!(data["activity"]["log"][1]["changes"][0]["minutes"], 20);
    assert_eq!(data["activity"]["log"][1]["changes"][0]["added"], false);
    crate::edits::edit(&mut data, "hide", &json!({"id":"p:E"}), 11).unwrap();
    assert_eq!(sync(&mut data, base, 12), 1);
    assert_eq!(data["hidden"]["p:B"]["game"]["name"], "Standard");
    assert!(data["hidden"].get("p:E").is_none());
    crate::edits::edit(&mut data, "unhide", &json!({"id":"p:B"}), 13).unwrap();
    assert_eq!(data["games"][0]["id"], "p:B");
    assert_eq!(data["marks"]["p:B"]["note"], "saved");
    assert_eq!(data["stamps"]["p:B"]["later"], 5);
    assert_eq!(data["overrides"]["p:B"], "chosen");
    assert_eq!(data["mc"]["p:B"]["slug"], "chosen");
    assert_eq!(data["hltb"]["p:B"]["main"], 12);
    assert_eq!(data["activity"]["log"][1]["changes"][0]["id"], "p:B");
    assert!(crate::backup::parse(&crate::backup::create(&data)).is_ok());
}

#[test]
fn ambiguous_editions_retained_products_and_packs_do_not_redirect_edits() {
    let base = json!({"id":"p:B","source":"xbox","productId":"B","name":"Game","titleId":"7"});
    let edition = json!({"id":"p:E","source":"xbox","productId":"E","name":"Game","titleId":"7","baseProductIds":["B"]});
    let mut other = edition.clone();
    other["id"] = json!("p:F");
    other["productId"] = json!("F");
    let mut pack = edition.clone();
    pack["baseProductIds"] = json!(["B", "C"]);
    let snapshot = json!({"games":[base],"marks":{"p:B":{"note":"separate"}}});
    for games in [
        vec![edition.clone(), other],
        vec![edition, base],
        vec![pack],
    ] {
        let (patch, _) = combine(
            &snapshot,
            json!({}),
            Inventory {
                games,
                ..Default::default()
            },
            1,
        );
        assert!(patch.get("marks").is_none());
    }
}

#[test]
fn igdb_outage_preserves_only_matching_current_extras_before_filtering_consumables() {
    let snapshot = json!({"extras":[
        {"productId":"A","parentProductId":"G","igdbId":11},
        {"productId":"B","parentProductId":"G","igdbId":22},
        {"productId":"C","parentProductId":"G","igdbId":33},
        {"productId":"D","parentProductId":"G","igdbId":44}
    ]});
    for extras_unavailable in [false, true] {
        let inventory = Inventory {
            extras_unavailable,
            extras: vec![
                json!({"productId":"A","parentProductId":"G","consumable":true,"name":"New"}),
                json!({"productId":"B","parentProductId":"H","consumable":true}),
                json!({"productId":"C","parentProductId":"G","consumable":false,"igdbId":55}),
                json!({"productId":"E","parentProductId":"G","consumable":true}),
            ],
            ..Default::default()
        };
        let (patch, result) = combine(&snapshot, json!({}), inventory, 1);
        assert_eq!(result.extras_unavailable, extras_unavailable);
        let mut expected = vec![json!({"productId":"C","parentProductId":"G","igdbId":55})];
        if extras_unavailable {
            expected.insert(
                0,
                json!({"productId":"A","parentProductId":"G","name":"New","igdbId":11}),
            );
        }
        assert_eq!(result.extras, expected.len());
        assert_eq!(patch["extras"], Value::Array(expected));
    }
}

#[test]
fn linked_history_keeps_its_store_page_without_becoming_a_bundle_license() {
    let history = json!({"id":"t:42","source":"xbox","titleId":"42","name":"Played","owned":false});
    let mut linked = history.clone();
    linked["productId"] = json!("BASE");
    let edition = json!({"id":"p:ED","source":"xbox","name":"Edition","productId":"ED","baseProductIds":["BASE"],"owned":true});
    let snapshot = json!({"games":[linked,edition]});
    let inventory = Inventory {
        games: vec![history.clone(), edition],
        ..Default::default()
    };
    let (patch, _) = combine(&snapshot, json!({}), inventory, 1);
    let reopened = crate::model::open(patch).unwrap();
    assert_eq!(reopened["games"], snapshot["games"]);

    let mut updated = history;
    updated["productId"] = json!("NEW");
    let inventory = Inventory {
        games: vec![updated],
        ..Default::default()
    };
    let (patch, _) = combine(&snapshot, json!({}), inventory, 2);
    assert_eq!(patch["games"][0]["productId"], "NEW");
}

#[test]
fn a_store_license_change_keeps_edits_hidden_games_and_the_monthly_baseline() {
    let mut snapshot = crate::model::open(json!({
        "games":[{"id":"t:21","source":"xbox","titleId":"21","name":"Pass game","minutes":180}],
        "hidden":{"p:B":{"game":{"id":"p:B","source":"xbox","titleId":"22","name":"Hidden"}}},
        "marks":{"t:21":{"note":"Keep this","rating":9},"p:B":{"later":1}},
        "stamps":{"t:21":{"rating":33}},
        "settings":{"markets":["JP"],"passBudget":{"renewals":[],"confirmed":["t:21","p:A","p:B"]}},
        "activity":{"since":1,"log":[{"at":2,"changes":[{"id":"t:21","name":"Pass game","minutes":40,"achievements":1,"points":5,"added":false}]}]},
        "hltb":{"t:21":{"manual":true,"main":7}},
        "overrides":{"t:21":"game"}, "mc":{"t:21":{"status":"ok","user":9}},
        "home":{"challenge":{"month":"2026-12","base":["t:21","p:B"]}}
    }))
    .unwrap();
    let inventory = Inventory {
        games: vec![
            json!({"id":"p:A","name":"Game","source":"xbox","titleId":"21","owned":true}),
            json!({"id":"t:22","name":"Hidden","source":"xbox","titleId":"22","owned":false}),
        ],
        time_unavailable: true,
        ..Default::default()
    };
    let (patch, summary) = combine(&snapshot, json!({}), inventory, 1);
    snapshot
        .as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    assert_eq!(summary.added, 0);
    assert_eq!(summary.hidden, 1);
    assert_eq!(snapshot["games"][0]["minutes"], 180);
    assert_eq!(snapshot["activity"]["log"][0]["changes"][0]["id"], "p:A");
    assert_eq!(snapshot["stamps"]["p:A"]["rating"], 33);
    assert_eq!(
        snapshot["settings"]["passBudget"]["confirmed"],
        json!(["p:A", "t:22"])
    );
    assert_eq!(snapshot["settings"]["markets"], json!(["JP"]));
    assert_eq!(
        snapshot["marks"]["p:A"],
        json!({"note":"Keep this","rating":9})
    );
    assert!(snapshot["marks"].get("t:21").is_none());
    assert_eq!(snapshot["overrides"]["p:A"], "game");
    assert_eq!(snapshot["mc"]["p:A"]["user"], 9);
    assert_eq!(snapshot["hltb"]["p:A"]["main"], 7);
    assert_eq!(
        snapshot["home"]["challenge"]["base"],
        json!(["p:A", "t:22"])
    );
    assert_eq!(snapshot["hidden"]["t:22"]["game"]["id"], "t:22");
    assert_eq!(snapshot["marks"]["t:22"]["later"], 1);
    assert!(snapshot["hidden"].get("p:B").is_none());
    assert!(crate::backup::parse(&crate::backup::create(&snapshot)).is_ok());
}

#[test]
fn a_hidden_history_key_survives_a_gap_and_does_not_overwrite_existing_marks() {
    let snapshot = json!({
        "games": [], "hidden":{"t:21":{"name":"Game","game":null}},
        "marks":{"t:21":{"note":"Saved","played":1}, "p:A":{"rating":9,"unplayed":2}}
    });
    let inventory = Inventory {
        games: vec![json!({"id":"p:A","titleId":"21","source":"xbox","name":"Game","owned":true})],
        ..Default::default()
    };
    let (patch, summary) = combine(&snapshot, json!({}), inventory, 1);
    assert_eq!(summary.hidden, 1);
    assert_eq!(patch["games"], json!([]));
    assert_eq!(patch["hidden"]["p:A"]["game"]["id"], "p:A");
    assert_eq!(
        patch["marks"]["p:A"],
        json!({"rating":9,"unplayed":2,"note":"Saved"})
    );
    assert!(patch["marks"].get("t:21").is_none());
}

#[test]
fn a_license_round_trip_retains_the_latest_note_and_manual_lengths() {
    let history = json!({"id":"t:21","titleId":"21","source":"xbox","name":"Game"});
    let product = json!({"id":"p:A","titleId":"21","source":"xbox","name":"Game","owned":true});
    let mut snapshot = json!({
        "games":[history], "marks":{"t:21":{"note":"first"},"p:A":{"rating":9}},
        "hltb":{"t:21":{"manual":true,"main":7},"p:A":{"main":12}},
        "overrides":{"t:21":"correct"}, "mc":{"p:A":{"slug":"wrong"}}
    });
    let sync = |snapshot: &mut Value, game| {
        let inventory = Inventory {
            games: vec![game],
            ..Default::default()
        };
        let (patch, _) = combine(snapshot, json!({}), inventory, 1);
        snapshot
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
    };
    sync(&mut snapshot, product);
    assert_eq!(snapshot["marks"]["p:A"], json!({"note":"first","rating":9}));
    assert_eq!(snapshot["hltb"]["p:A"], json!({"manual":true,"main":7}));
    assert!(snapshot["mc"].get("p:A").is_none());
    snapshot["marks"]["p:A"]["note"] = json!("updated");
    sync(&mut snapshot, history);
    assert_eq!(
        snapshot["marks"],
        json!({"t:21":{"note":"updated","rating":9}})
    );
    assert_eq!(snapshot["hltb"], json!({"t:21":{"manual":true,"main":7}}));
    assert_eq!(snapshot["overrides"], json!({"t:21":"correct"}));
}

#[test]
fn conflicting_notes_survive_and_an_existing_manual_match_keeps_its_cache() {
    let snapshot = json!({
        "marks":{"t:21":{"note":"history"},"p:A":{"note":"product"}},
        "overrides":{"p:A":"chosen"},
        "mc":{"t:21":{"slug":"automatic"},"p:A":{"slug":"chosen"}},
        "hltb":{"t:21":{"main":12},"p:A":{"manual":true,"main":7}}
    });
    let mut patch = json!({});
    move_personal_data(&snapshot, &mut patch, "t:21", "p:A");
    assert_eq!(patch["marks"], json!({"p:A":{"note":"product\n\nhistory"}}));
    assert_eq!(patch["mc"], json!({"p:A":{"slug":"chosen"}}));
    assert_eq!(patch["hltb"], json!({"p:A":{"manual":true,"main":7}}));
}

#[test]
fn active_edits_win_against_older_manual_values_at_the_destination() {
    let mut snapshot = json!({
        "marks":{"t:21":{"rating":9,"played":5},"p:A":{"rating":3,"unplayed":2}},
        "overrides":{"t:21":"active","p:A":"old"},
        "mc":{"t:21":{"slug":"active"},"p:A":{"slug":"old"}},
        "hltb":{"t:21":{"manual":true,"main":7},"p:A":{"manual":true,"main":3}}
    });
    let mut patch = json!({});
    move_personal_data(&snapshot, &mut patch, "t:21", "p:A");
    assert_eq!(patch["marks"], json!({"p:A":{"rating":9,"played":5}}));
    assert_eq!(patch["overrides"], json!({"p:A":"active"}));
    assert_eq!(patch["mc"], json!({"p:A":{"slug":"active"}}));
    assert_eq!(patch["hltb"], json!({"p:A":{"manual":true,"main":7}}));
    snapshot["hltb"]["t:21"]["ts"] = json!(10);
    snapshot["hltb"]["p:A"]["ts"] = json!(20);
    snapshot["marks"]["p:A"] = json!({"played":10});
    let mut patch = json!({});
    move_personal_data(&snapshot, &mut patch, "t:21", "p:A");
    assert_eq!(patch["hltb"]["p:A"]["main"], 3);
    assert_eq!(patch["marks"]["p:A"]["played"], 10);
}

#[test]
fn matching_titles_do_not_move_edits_away_from_a_product_still_in_the_library() {
    let snapshot = json!({"games":[{"id":"p:A","source":"xbox","titleId":"21"}],
        "marks":{"p:A":{"note":"Keep"}}});
    let inventory = Inventory {
        games: vec![
            json!({"id":"p:A","owned":true}),
            json!({"id":"t:21","titleId":"21"}),
        ],
        ..Default::default()
    };
    let (patch, _) = combine(&snapshot, json!({}), inventory, 1);
    assert!(patch.get("marks").is_none());
}

#[test]
fn an_unknown_product_must_not_erase_a_game_hidden_game_or_extra() {
    let snapshot = json!({"games":[{"productId":"G","baseProductIds":["BASE"]}], "extras":[{"productId":"E"}],
        "hidden":{"p:H":{"game":{"productId":"H"}}}});
    let mut inventory = Inventory::default();
    inventory.unknown.insert("NEW".into());
    assert!(check_catalog(&snapshot, &inventory).is_ok());
    for id in ["G", "H", "E", "BASE"] {
        inventory.unknown.insert(id.into());
        assert_eq!(
            check_catalog(&snapshot, &inventory).unwrap_err(),
            "sync.incomplete"
        );
        inventory.unknown.remove(id);
    }
}

#[test]
fn a_complete_empty_result_keeps_only_manual_games() {
    let snapshot = json!({"games":[{"id":"p:P1","source":"xbox"},{"id":"m:1","source":"manual"}]});
    let (patch, summary) = combine(&snapshot, json!({"xuid":"123"}), Inventory::default(), 10);
    assert_eq!(patch["games"], json!([{"id":"m:1","source":"manual"}]));
    assert_eq!(summary.owned, 0);
}

#[test]
fn never_merges_different_accounts() {
    let numeric = crate::model::open(json!({"account":{"xuid":456}})).unwrap();
    assert_eq!(
        check_account(&numeric, "123").unwrap_err(),
        "account.mismatch"
    );
    assert!(check_account(&numeric, "456").is_ok());
    assert!(crate::model::open(json!({"account":{"xuid":[]}})).is_err());
    assert!(check_account(&json!({}), "123").is_ok());
    assert!(check_account(&json!({"account":{"xuid":"123"}}), "123").is_ok());
    assert_eq!(
        check_account(&json!({"account":{"xuid":"456"}}), "123").unwrap_err(),
        "account.mismatch"
    );
}

#[test]
fn partial_catalog_results_keep_existing_store_metadata() {
    let snapshot = json!({"games":[{"id":"p:G", "source":"xbox", "name":"Old", "genres":["Action"],
        "developer":"Developer", "publisher":"Publisher", "releaseDate":"2020-01-01","supportedLanguages":["en"]}]});
    let inventory = Inventory {
        games: vec![json!({"id":"p:G", "name":"New", "owned":true,
        "genres":[], "developer":"", "publisher":"New publisher","supportedLanguages":[]})],
        ..Default::default()
    };
    let (patch, _) = combine(&snapshot, json!({}), inventory, 1);
    assert_eq!(patch["games"][0]["genres"], json!(["Action"]));
    assert_eq!(patch["games"][0]["developer"], "Developer");
    assert_eq!(patch["games"][0]["publisher"], "New publisher");
    assert_eq!(patch["games"][0]["supportedLanguages"], json!(["en"]));
    assert_eq!(patch["games"][0]["releaseDate"], "2020-01-01");
}
