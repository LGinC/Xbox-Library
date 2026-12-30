use super::*;
use crate::urls::MC_GAME;

fn call(data: &mut Value, action: &str, args: Value) -> Result<(), String> {
    edit(data, action, &args, 1_700_000_000_000)
}

#[test]
fn deduplicates_multilingual_lists_against_existing_games() {
    let games = manual(
        "1. Hades\n• 光环\n- 极限竞速 ５\n光环\n极限竞速 5\n!!!",
        &["hades"],
    );
    assert_eq!(games.len(), 2);
    assert_eq!(games[0]["id"], "m:光环");
    assert_eq!(games[1]["name"], "极限竞速 ５");
    assert!(manual("!!!", &[]).is_empty());
}

#[test]
fn toggles_keep_other_marks_and_apply_mutual_exclusion() {
    let mut data = json!({
        "games": [{"id": "m:game", "name": "Game"}],
        "marks": {"m:game": {"unplayed": 4, "later": 5, "note": "hello"}},
        "other": 9
    });
    call(
        &mut data,
        "toggle",
        json!({"id": "m:game", "key": "played"}),
    )
    .unwrap();
    assert_eq!(
        data["marks"]["m:game"],
        json!({"played": 1_700_000_000_000_i64, "note": "hello"})
    );
    assert_eq!(data["other"], 9);
    call(
        &mut data,
        "toggle",
        json!({"id": "m:game", "key": "played"}),
    )
    .unwrap();
    assert_eq!(data["marks"]["m:game"], json!({"note": "hello"}));
    call(&mut data, "toggle", json!({"id": "m:game", "key": "later"})).unwrap();
    call(
        &mut data,
        "toggle",
        json!({"id": "m:game", "key": "unplayed"}),
    )
    .unwrap();
    assert_eq!(
        data["marks"]["m:game"],
        json!({
            "note": "hello", "later": 1_700_000_000_000_i64, "unplayed": 1_700_000_000_000_i64
        })
    );
    call(
        &mut data,
        "toggle",
        json!({"id": "m:game", "key": "unplayed"}),
    )
    .unwrap();
    call(&mut data, "toggle", json!({"id": "m:game", "key": "later"})).unwrap();
    assert_eq!(data["marks"]["m:game"], json!({"note": "hello"}));
}

#[test]
fn rating_and_note_clean_empty_entries_without_discarding_zero() {
    let mut data = json!({"games": [{"id": "m:game", "name": "Game"}],
        "marks": {"m:game": {"rating": 8, "note": "old", "played": 4,
        "falseValue": false, "nullValue": null, "zeroValue": 0}}});
    call(&mut data, "rate", json!({"id": "m:game", "rating": 8})).unwrap();
    assert_eq!(
        data["marks"]["m:game"],
        json!({"note": "old", "played": 4, "zeroValue": 0})
    );
    call(&mut data, "rate", json!({"id": "m:game", "rating": 10})).unwrap();
    assert_eq!(data["marks"]["m:game"]["rating"], 10);
    call(
        &mut data,
        "note",
        json!({"id": "m:game", "note": "  kept  "}),
    )
    .unwrap();
    assert_eq!(data["marks"]["m:game"]["note"], "  kept  ");
    call(&mut data, "note", json!({"id": "m:game", "note": ""})).unwrap();
    assert!(data["marks"]["m:game"].get("note").is_none());

    let mut empty = json!({"games": [{"id": "m:game", "name": "Game"}]});
    let before = empty.clone();
    call(&mut empty, "note", json!({"id": "m:game", "note": ""})).unwrap();
    assert_eq!(empty, before);
    call(&mut empty, "rate", json!({"id": "m:game", "rating": 1})).unwrap();
    call(&mut empty, "rate", json!({"id": "m:game", "rating": 1})).unwrap();
    assert_eq!(empty["marks"], json!({}));
}

#[test]
fn hide_and_restore_preserve_the_complete_game_and_other_fields() {
    let game =
        json!({"id": "x:1", "name": "Alpha", "source": "xbox", "devices": ["PC"], "minutes": 99});
    let mut data =
        json!({"games": [game], "marks": {"x:1": {"note": "keep"}}, "mc": {"x:1": {"user": 9}}});
    call(&mut data, "hide", json!({"id": "x:1"})).unwrap();
    assert_eq!(data["games"], json!([]));
    assert_eq!(
        data["hidden"]["x:1"],
        json!({"name": "Alpha", "ts": 1_700_000_000_000_i64, "game": game})
    );
    assert_eq!(data["marks"]["x:1"]["note"], "keep");
    assert_eq!(data["mc"]["x:1"]["user"], 9);
    call(&mut data, "unhide", json!({"id": "x:1"})).unwrap();
    assert_eq!(data["games"], json!([game]));
    assert_eq!(data["hidden"], json!({}));
}

#[test]
fn unhide_supports_legacy_manual_games_and_ignores_duplicate_visible_ids() {
    let mut data = json!({
        "games": [{"id": "x:1", "name": "Visible"}],
        "hidden": {
            "x:1": {"name": "Hidden", "game": {"id": "x:1", "name": "Hidden"}},
            "m:legacy": {"name": "Legacy"}, "x:old": {"name": "Old"}
        }
    });
    call(&mut data, "unhide", json!({})).unwrap();
    assert_eq!(data["hidden"], json!({}));
    assert_eq!(
        data["games"],
        json!([
            {"id": "x:1", "name": "Visible"},
            {"id": "m:legacy", "name": "Legacy", "source": "manual", "type": "Game", "devices": []}
        ])
    );
    let before = data.clone();
    call(&mut data, "unhide", json!({"id": "missing"})).unwrap();
    assert_eq!(data, before);
}

#[test]
fn unhiding_a_temporary_edition_attaches_its_edits_to_the_permanent_game() {
    let mut data = json!({
        "games":[{"id":"p:B","source":"xbox","productId":"B","name":"Base","owned":true}],
        "hidden":{"p:E":{"name":"Trial","game":{
            "id":"p:E","name":"Trial","source":"xbox","productId":"E","baseProductIds":["B"],"owned":false
        }}},
        "marks":{"p:E":{"note":"saved","rating":5},"p:B":{"rating":10}},
        "stamps":{"p:E":{"rating":1},"p:B":{"rating":2}}
    });
    call(&mut data, "unhide", json!({"id":"p:E"})).unwrap();
    assert_eq!(data["games"][0]["id"], "p:B");
    assert_eq!(data["hidden"], json!({}));
    assert_eq!(data["marks"], json!({"p:B":{"note":"saved","rating":10}}));
    assert_eq!(data["stamps"], json!({"p:B":{"rating":2}}));
}

#[test]
fn manual_lengths_accept_comma_and_decimals_then_restore_automatic() {
    let mut data = json!({"games": [{"id": "m:game", "name": "Game"}],
        "hltb": {"m:other": {"status": "ok", "main": 5}}});
    call(
        &mut data,
        "lengths",
        json!({"id": "m:game", "values": {"main": " 1,5 ", "plus": "", "full": " 20.25 "}}),
    )
    .unwrap();
    assert_eq!(
        data["hltb"],
        json!({"m:game": {"main": 1.5, "full": 20.25, "status": "ok", "manual": true, "ts": 1_700_000_000_000_i64},
        "m:other": {"status": "ok", "main": 5}})
    );
    call(&mut data, "lengths", json!({"id": "m:game"})).unwrap();
    assert_eq!(
        data["hltb"],
        json!({"m:other": {"status": "ok", "main": 5}})
    );
    let before = data.clone();
    call(&mut data, "lengths", json!({"id": "m:game"})).unwrap();
    assert_eq!(data, before);
}

#[test]
fn invalid_lengths_leave_the_entire_snapshot_unchanged() {
    for values in [
        json!({}),
        json!({"main": " "}),
        json!({"main": "0"}),
        json!({"main": "-1"}),
        json!({"main": ".5"}),
        json!({"main": "1."}),
        json!({"main": "1e2"}),
        json!({"main": "1,2,3"}),
        json!({"main": 2}),
        json!({"main": "1", "plus": "bad"}),
        Value::Null,
    ] {
        let mut data =
            json!({"games": [{"id": "m:game", "name": "Game"}], "hltb": {"m:game": {"main": 3}}});
        let original = data.clone();
        assert_eq!(
            call(
                &mut data,
                "lengths",
                json!({"id": "m:game", "values": values})
            ),
            Err("invalidLength".into())
        );
        assert_eq!(data, original);
    }
}

#[test]
fn match_accepts_slugs_and_links_and_discards_stale_results() {
    let mut data = json!({"games": [{"id": "x:1", "name": "Halo"}],
        "overrides": {"x:1": "old-game", "x:other": "other-game"},
        "mc": {"x:1": {"status": "ok", "slug": "old-game", "user": 9}, "x:other": {"slug": "other-game"}}});
    call(
        &mut data,
        "match",
        json!({"id": "x:1", "input": format!("{MC_GAME}xbox-one/Halo-5-Guardians/?ref=1")}),
    )
    .unwrap();
    assert_eq!(data["overrides"]["x:1"], "halo-5-guardians");
    assert!(data["mc"].get("x:1").is_none());
    assert_eq!(data["mc"]["x:other"]["slug"], "other-game");
    call(
        &mut data,
        "match",
        json!({"id": "x:1", "input": "  HALO-6  "}),
    )
    .unwrap();
    assert_eq!(data["overrides"]["x:1"], "halo-6");
}

#[test]
fn match_preserves_a_matching_cache_but_removes_a_mismatch_or_automatic_cache() {
    let mut data = json!({"games": [{"id": "m:game", "name": "Game"}],
        "overrides": {"m:game": "game"}, "mc": {"m:game": {"slug": "game", "user": 9}}});
    let before = data.clone();
    call(&mut data, "match", json!({"id": "m:game", "input": "GAME"})).unwrap();
    assert_eq!(data, before);
    data["mc"]["m:game"]["slug"] = json!("wrong-game");
    call(&mut data, "match", json!({"id": "m:game", "input": "game"})).unwrap();
    assert!(data["mc"].get("m:game").is_none());
    data["mc"]["m:game"] = json!({"slug": "game", "user": 9});
    call(&mut data, "match", json!({"id": "m:game"})).unwrap();
    assert!(data["overrides"].get("m:game").is_none());
    assert!(data["mc"].get("m:game").is_none());
    data["mc"]["m:game"] = json!({"slug": "automatic-result"});
    call(&mut data, "match", json!({"id": "m:game"})).unwrap();
    assert!(data["mc"].get("m:game").is_none());
}

#[test]
fn invalid_match_inputs_are_rejected_atomically() {
    for input in [
        json!(""),
        json!("  "),
        json!("not a slug!"),
        json!("https://example.com/game/hades"),
        json!(MC_GAME),
        json!(format!("{MC_GAME}a_bad_slug/")),
        json!(null),
    ] {
        let mut data = json!({"games": [{"id": "m:game", "name": "Game"}],
            "overrides": {"m:game": "existing"}, "mc": {"m:game": {"slug": "existing"}}});
        let before = data.clone();
        assert_eq!(
            call(&mut data, "match", json!({"id": "m:game", "input": input})),
            Err("match.invalidUrl".into())
        );
        assert_eq!(data, before);
    }
}

#[test]
fn mark_match_and_length_edits_require_an_existing_game() {
    let initial = json!({"games": [{"id": "x:1", "name": "Visible"}],
        "marks": {"missing": {"note": "keep"}}, "hltb": {"missing": {"main": 3}},
        "overrides": {"missing": "old"}, "mc": {"missing": {"slug": "old"}}});
    for (action, args) in [
        ("toggle", json!({"id": "missing", "key": "played"})),
        ("rate", json!({"id": "missing", "rating": 7})),
        ("note", json!({"id": "missing", "note": "new"})),
        ("lengths", json!({"id": "missing", "values": {"main": "5"}})),
        ("lengths", json!({"id": "missing"})),
        ("match", json!({"id": "missing", "input": "new"})),
        ("match", json!({"id": "missing"})),
    ] {
        let mut data = initial.clone();
        assert_eq!(call(&mut data, action, args), Err("backup.invalid".into()));
        assert_eq!(data, initial);
    }
    let mut empty = json!({});
    assert_eq!(
        call(&mut empty, "toggle", json!({"id": "x:1", "key": "played"})),
        Err("backup.invalid".into())
    );
    assert_eq!(empty, json!({}));
}

#[test]
fn add_appends_new_games_restores_hidden_and_resets_view_filters() {
    let settings = json!({"rule":false,"goal":8,"localCurrency":"JPY","markets":["JP","US"],
        "hunter":{"xuid":"","day":50,"month":1000,"marks":{}},
        "series":[{"name":"Halo","story":true,"works":[{"title":"Halo","link":"g:x:1"}]}]});
    let mut data = json!({"games": [{"id": "x:1", "name": "Halo", "source": "xbox"}],
        "hidden": {"m:hades": {"name": "Hades"}, "m:other": {"name": "Other"}},
        "settings": settings, "view": "played", "filters": {"device": "PC"}, "marks": {"x:1": {"note": "keep"}}});
    call(
        &mut data,
        "add",
        json!({"text": "Halo\n1. Hades\nHADES", "append": true, "online": false}),
    )
    .unwrap();
    assert_eq!(
        data["games"],
        json!([
            {"id": "x:1", "name": "Halo", "source": "xbox"},
            {"id": "m:hades", "name": "Hades", "type": "Game", "devices": [], "source": "manual"}
        ])
    );
    assert_eq!(data["hidden"], json!({"m:other": {"name": "Other"}}));
    for (key, value) in settings.as_object().unwrap() {
        assert_eq!(&data["settings"][key], value);
    }
    assert_eq!(data["settings"]["online"], false);
    assert_eq!(data["view"], "all");
    assert_eq!(data["filters"], json!({}));
    assert_eq!(data["marks"]["x:1"]["note"], "keep");
}

#[test]
fn selected_editions_enrich_text_games_and_keep_notes_without_granting_ownership() {
    let mut data = json!({
        "games": [{"id":"m:forza","source":"manual","name":"Forza"}],
        "marks":{"m:forza":{"note":"keep"}}
    });
    let item = json!({"id":"9NKX70BBCDRN","title":"Forza","platform":"PC",
        "image":"//store-images.s-microsoft.com/cover", "owned":true});
    let other = json!({"id":"9P1HX37NMJLT","title":"Forza","platform":"Xbox"});
    call(
        &mut data,
        "add",
        json!({"text":"Forza\nHades", "append":true, "online":false,
        "products":[item, other, item]}),
    )
    .unwrap();
    let games = data["games"].as_array().unwrap();
    assert_eq!(games.len(), 3);
    assert_eq!(games[0]["productId"], "9NKX70BBCDRN");
    assert_eq!(
        games[0]["img"],
        "https://store-images.s-microsoft.com/cover"
    );
    assert_eq!(games[0]["devices"], json!(["PC"]));
    assert_eq!(games[0]["owned"], false);
    assert_eq!(
        data["marks"][games[0]["id"].as_str().unwrap()]["note"],
        "keep"
    );
    assert_eq!(games[1]["id"], "p:9P1HX37NMJLT");
    assert_eq!(games[2]["id"], "m:hades");
    assert_eq!(data["settings"]["online"], false);
}

#[test]
fn direct_product_add_restores_hidden_history_and_rejects_forged_fields_atomically() {
    let original = json!({"id":"t:71","source":"xbox","productId":"9NKX70BBCDRN",
        "name":"Original","minutes":90,"devices":["XboxSeries"]});
    let mut data = json!({"games":[],"hidden":{"t:71":{"game":original}},
        "view":"discover","filters":{"device":"PC"}});
    let item = json!({"id":"9NKX70BBCDRN","title":"Forza","platform":"Xbox"});
    call(&mut data, "add", json!({"products":[item]})).unwrap();
    assert_eq!(data["games"], json!([original]));
    assert_eq!(data["hidden"], json!({}));
    assert_eq!(data["view"], "discover");
    assert_eq!(data["filters"]["device"], "PC");
    let before = data.clone();
    assert_eq!(
        call(&mut data, "add", json!({"products":[item]})),
        Err("duplicate".into())
    );
    let bad = json!({"id":"9P1HX37NMJLT","title":"Forza","platform":"PC","image":"file:///secret"});
    assert_eq!(
        call(&mut data, "add", json!({"products":[bad]})),
        Err("backup.invalid".into())
    );
    assert_eq!(data, before);
}

#[test]
fn add_replaces_only_manual_games_and_duplicate_is_atomic() {
    let mut data = json!({"games": [
        {"id": "x:1", "name": "Halo", "source": "xbox"},
        {"id": "m:old", "name": "Old", "source": "manual"}
    ], "settings": {"online": true}});
    let original = data.clone();
    assert_eq!(
        call(
            &mut data,
            "add",
            json!({"text": "Halo", "append": false, "online": false})
        ),
        Err("duplicate".into())
    );
    assert_eq!(data, original);
    call(
        &mut data,
        "add",
        json!({"text": "Old\nNew", "append": false, "online": false}),
    )
    .unwrap();
    assert_eq!(
        data["games"],
        json!([
            {"id": "x:1", "name": "Halo", "source": "xbox"},
            {"id": "m:old", "name": "Old", "type": "Game", "devices": [], "source": "manual"},
            {"id": "m:new", "name": "New", "type": "Game", "devices": [], "source": "manual"}
        ])
    );
    assert_eq!(data["settings"]["online"], false);
}

#[test]
fn add_accepts_default_fields_and_empty_snapshots() {
    for mut data in [
        json!({}),
        json!({"games": [], "filters": {}, "settings": {
            "rule": true, "minHours": 2, "minPct": 1, "goal": 3, "daily": 2
        }}),
    ] {
        call(
            &mut data,
            "add",
            json!({"text": "New Game", "append": true, "online": true}),
        )
        .unwrap();
        assert_eq!(
            data["games"],
            json!([{"id": "m:new game", "name": "New Game", "type": "Game", "devices": [], "source": "manual"}])
        );
        assert_eq!(data["settings"], crate::model::default_settings());
        if data.get("filters").is_some() {
            assert_eq!(data["filters"], json!({}));
        }
    }
}

#[test]
fn invalid_actions_and_late_failures_do_not_change_the_snapshot() {
    let initial =
        json!({"games": [{"id": "m:game", "name": "Game"}], "marks": {"m:game": {"note": "keep"}}});
    for (action, args) in [
        ("unknown", json!({})),
        ("toggle", json!({"id": "m:game", "key": "unknown"})),
        ("toggle", json!({"id": "__proto__", "key": "played"})),
        ("rate", json!({"id": "m:game", "rating": 0})),
        ("rate", json!({"id": "m:game", "rating": 11})),
        ("rate", json!({"id": "m:game", "rating": 1.5})),
        ("note", json!({"id": "m:game", "note": null})),
        ("hide", json!({"id": "missing"})),
        ("add", json!({"text": "Game", "append": true})),
    ] {
        let mut data = initial.clone();
        assert_eq!(call(&mut data, action, args), Err("backup.invalid".into()));
        assert_eq!(data, initial);
    }
    let mut data = json!(null);
    assert_eq!(
        call(
            &mut data,
            "toggle",
            json!({"id": "m:game", "key": "played"})
        ),
        Err("backup.invalid".into())
    );
    assert!(data.is_null());

    let mut data = json!({"games": [], "settings": "invalid"});
    let original = data.clone();
    assert_eq!(
        call(
            &mut data,
            "add",
            json!({"text": "Game", "append": true, "online": true})
        ),
        Err("backup.invalid".into())
    );
    assert_eq!(data, original);

    let mut data = json!({"games": [], "hidden": {
        "m:good": {"name": "Good"}, "m:invalid": {"game": {"id": "m:different", "name": "Invalid"}}
    }});
    let original = data.clone();
    assert_eq!(
        call(&mut data, "unhide", json!({})),
        Err("backup.invalid".into())
    );
    assert_eq!(data, original);
}
