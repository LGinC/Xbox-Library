use super::*;

#[test]
fn bundle_license_precedence_and_edition_choice_do_not_depend_on_product_order() {
    let grants = json!({
        "A":{"kind":"Game","gold":true}, "Z":{"kind":"Game","gold":true},
        "PACK":{"kind":"Game","skuIds":["007"]}, "TRIAL":{"kind":"Game","gold":true}
    });
    let catalog = json!({
        "A":{"name":"First","devices":["PC"]}, "Z":{"name":"Second","devices":["XboxOne"]},
        "PACK":{"name":"Both","bundles":[{"id":"A","skuId":"007"},{"id":"Z","skuId":"007"},{"id":"OTHER","skuId":"008"}]},
        "TRIAL":{"name":"Gold edition","bundles":[{"id":"A"}]}
    });
    let result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert!(result.unknown.is_empty());
    assert_eq!(result.games.len(), 2);
    assert!(
        result
            .games
            .iter()
            .all(|game| game["owned"] == true && game.get("subscription").is_none())
    );
    assert_eq!(result.games[0]["devices"], json!(["PC"]));
    assert_eq!(result.games[1]["devices"], json!(["XboxOne"]));
}

#[test]
fn gold_bundles_pass_on_their_license_unless_the_extra_was_also_bought() {
    let grants = json!({"B":{"kind":"Game","gold":true}, "D":{"kind":"Durable"}});
    let catalog = json!({
        "B":{"name":"Pack","bundles":[{"id":"D"},{"id":"S"}]},
        "D":{"kind":"Durable","name":"Car","parent":"G"},
        "S":{"kind":"Durable","name":"Track","parent":"G"}
    });
    let result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert!(result.games.is_empty());
    assert_eq!(result.extras.len(), 2);
    assert_eq!(result.extras[0]["owned"], true);
    assert_eq!(result.extras[1]["subscription"], "GamesWithGold");
    assert_eq!(result.extras[1]["owned"], false);
}

#[test]
fn edition_and_extra_keep_catalog_metadata() {
    let grants = json!({"ED":{"kind":"Game"}, "D":{"kind":"Durable"}});
    let catalog = json!({
        "ED":{"name":"Edition","bundles":[{"id":"BASE"}]},
        "BASE":{"kind":"Game","name":"Game","devices":["PC"],"genres":["Shooter"],"developer":"Studio","publisher":"Publisher","releaseDate":"2021-11-15T18:00:00Z","supportedLanguages":["zh-cn"]},
        "D":{"name":"Expansion","parent":"BASE","publisher":"Publisher"}
    });
    let inventory = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert_eq!(inventory.games.len(), 1);
    assert_eq!(inventory.games[0]["genres"], json!(["Shooter"]));
    assert_eq!(inventory.games[0]["supportedLanguages"], json!(["zh-cn"]));
    assert_eq!(inventory.games[0]["developer"], "Studio");
    assert_eq!(inventory.games[0]["publisher"], "Publisher");
    assert_eq!(inventory.games[0]["releaseDate"], "2021-11-15T18:00:00Z");
    assert_eq!(inventory.extras[0]["publisher"], "Publisher");
}

#[test]
fn same_name_products_remain_distinct_and_gold_is_subscription_access() {
    let grants = json!({"ONE":{"kind":"Game"},"TWO":{"kind":"Game","gold":true},"X360":{"kind":"Game","xbox360":true}});
    let catalog = json!({
        "ONE":{"name":"Game","devices":["PC"]},
        "TWO":{"name":"Game","devices":["XboxOne"]},
        "X360":{"name":"Old","devices":["XboxOne","XboxSeries"]}
    });
    let result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert_eq!(result.games.len(), 3);
    assert_eq!(result.games[0]["id"], "p:ONE");
    assert_eq!(result.games[0]["owned"], true);
    assert_eq!(result.games[1]["owned"], false);
    assert_eq!(result.games[1]["subscription"], "GamesWithGold");
    assert_eq!(result.games[2]["devices"], json!(["Xbox360"]));
    for game in result.games {
        for field in ["minutes", "lastPlayed", "ach", "played", "gamePass"] {
            assert!(game.get(field).is_none());
        }
    }
}

#[test]
fn history_cannot_override_a_known_original_xbox_product() {
    let grants =
        json!({"ORIGINAL":{"kind":"Game","xbox360":true}, "ORDER":{"kind":"Game","xbox360":false}});
    let catalog = json!({
        "ORIGINAL":{"name":"Original","devices":["PC","XboxOriginal"]},
        "ORDER":{"name":"Modern","devices":["XboxOne","XboxSeries"]}
    });
    let result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert_eq!(result.games[0]["devices"], json!(["XboxOne", "XboxSeries"]));
    assert_eq!(result.games[1]["devices"], json!(["PC", "XboxOriginal"]));
}

#[test]
fn edition_uses_base_packages_and_dlc_only_bundles_never_add_games() {
    let grants = json!({
        "ED":{"kind":"Game","skuIds":["1"]}, "DLC":{"kind":"Game"}, "D":{"kind":"Durable"},
        "COINS":{"kind":"Consumable"}, "PASS":{"kind":"Consumable"},
        "DUMMY":{"kind":"Game"}, "APP":{"kind":"Game"}
    });
    let catalog = json!({
        "ED":{"name":"Game Premium Edition","bundles":[{"id":"BASE","skuId":"1"},{"id":"DLC","skuId":"1"},{"id":"OTHER","skuId":"2"}]},
        "BASE":{"kind":"Game","name":"Game","devices":["PC","XboxOne","XboxSeries"]},
        "DLC":{"name":"Premium Add-Ons Bundle","bundles":[{"id":"D"},{"id":"MAP"},{"id":"MORE"}]},
        "D":{"name":"Rally Adventure","parent":"BASE"},
        "MORE":{"name":"Nested","kind":"Game","bundles":[{"id":"DLC"}]},
        "MAP":{"name":"Map","kind":"Game","parent":"BASE"},
        "COINS":{"name":"Season Pass Credits","parent":"BASE"},
        "PASS":{"name":"Rally Adventure","parent":"BASE"},
        "DUMMY":{"name":"Game demo","demo":true},
        "APP":{"kind":"Application","name":"App"}
    });
    let mut result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert_eq!(result.extras.len(), 4);
    let pass = result
        .extras
        .iter_mut()
        .find(|item| item["productId"] == "PASS")
        .unwrap();
    pass["igdbId"] = json!(42);
    filter_consumables(&mut result);
    assert_eq!(result.games.len(), 1);
    assert_eq!(result.games[0]["productId"], "ED");
    assert_eq!(
        result.games[0]["devices"],
        json!(["PC", "XboxOne", "XboxSeries"])
    );
    assert_eq!(result.games[0]["baseProductIds"], json!(["BASE"]));
    assert_eq!(result.extras.len(), 3);
    assert!(
        result
            .extras
            .iter()
            .all(|entry| entry["parentProductId"] == "BASE"
                && entry["owned"] == true
                && entry.get("consumable").is_none()
                && entry["productId"] != "COINS")
    );
}

#[test]
fn unknown_products_are_distinct_from_products_without_names() {
    let grants = json!({"A":{"kind":"Game"},"B":{"kind":"Game"}});
    let mut catalog = json!({"A":{"name":"Game"}});
    let parse =
        |catalog: &Value| inventory(grants.as_object().unwrap(), catalog.as_object().unwrap());
    let result = parse(&catalog).unwrap();
    assert_eq!(result.games.len(), 1);
    assert!(result.unknown.contains("B"));
    catalog["B"] = json!({"name":"Edition","bundles":[{"id":"missing"}]});
    let result = parse(&catalog).unwrap();
    assert_eq!(result.games.len(), 1);
    assert!(result.unknown.contains("B") && result.unknown.contains("missing"));
    catalog["B"] = json!({"name":""});
    let result = parse(&catalog).unwrap();
    assert!(result.unknown.is_empty());
    assert_eq!(result.games[1]["name"], "B");
}

#[test]
fn missing_catalog_names_reuse_names_for_the_same_store_product() {
    let snapshot = json!({
        "games":[{"productId":"G", "name":"Game"}, {"productId":"U", "name":"Old title"}],
        "hidden":{"p:H":{"game":{"productId":"H", "name":"Hidden game"}}},
        "extras":[{"productId":"E", "name":"Expansion"}, {"productId":"P", "name":"P"}]
    });
    let mut catalog =
        json!({"G":{"name":null}, "H":{"name":""}, "E":{}, "P":{}, "U":{"name":"New title"}});
    retain_catalog_names(catalog.as_object_mut().unwrap(), &snapshot);
    assert_eq!(catalog["G"]["name"], "Game");
    assert_eq!(catalog["H"]["name"], "Hidden game");
    assert_eq!(catalog["E"]["name"], "Expansion");
    assert_eq!(catalog["U"]["name"], "New title");
    assert!(catalog["P"]["name"].is_null());
}

#[test]
fn a_game_with_its_own_package_can_bundle_extras_regardless_of_title() {
    let grants = json!({"G":{"kind":"Game"}, "PACK":{"kind":"Game","skuIds":["1"]}});
    let catalog = json!({
        "G":{"name":"The Trial","devices":["Xbox"],"bundles":[{"id":"PACK"}]},
        "PACK":{"name":"Expansion","bundles":[{"id":"A","skuId":"1"},{"id":"B","skuId":"2"}]},
        "A":{"kind":"Durable","name":"First","parent":"G"},
        "B":{"kind":"Durable","name":"Second","parent":"G"}
    });
    let result = inventory(grants.as_object().unwrap(), catalog.as_object().unwrap()).unwrap();
    assert_eq!(result.games.len(), 1);
    assert_eq!(result.games[0]["name"], "The Trial");
    assert_eq!(result.games[0]["devices"], json!(["Xbox"]));
    assert_eq!(result.extras.len(), 2);
}
