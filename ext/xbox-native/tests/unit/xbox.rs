use super::*;

#[test]
fn refresh_sku_ids_are_scoped_to_one_store_product() {
    for game in [
        json!({"productId":"game","skuIds":["001a","001A",""]}),
        json!({"id":"p:GAME","skuIds":["001A"]}),
        json!({"skuId":"game/001a"}),
    ] {
        let (product, skus) = refresh_ids(&game).unwrap();
        assert_eq!(product.as_deref(), Some("GAME"));
        assert_eq!(skus, BTreeSet::from(["001A".to_owned()]));
    }
    for game in [
        json!({"productId":"GAME","skuId":"OTHER/0010"}),
        json!({"skuIds":["A/0010","B/0011"]}),
        json!({"skuIds":["A/0010?market=CN"]}),
    ] {
        assert!(refresh_ids(&game).is_err());
    }
}

#[test]
fn refresh_keeps_only_requested_non_trial_skus_of_the_matching_product() {
    let offers = json!({"ProductId":"GAME","DisplaySkuAvailabilities":[
        {"Sku":{"SkuId":"0010","ProductId":"GAME"}},
        {"Sku":{"SkuId":"0011","ProductId":"GAME","Properties":{"IsTrial":true}}},
        {"Sku":{"SkuId":"0012","ProductId":"OTHER"}}
    ]});
    let mut products = vec![offers.clone()];
    select_skus(&mut products, BTreeSet::from(["0010".to_owned()])).unwrap();
    assert_eq!(
        products[0]["DisplaySkuAvailabilities"],
        json!([offers["DisplaySkuAvailabilities"][0]])
    );
    for id in ["0011", "0012", "0013"] {
        assert!(select_skus(&mut vec![offers.clone()], BTreeSet::from([id.to_owned()])).is_err());
    }
}

#[test]
fn collection_prefers_purchases_and_filters_non_licenses() {
    let response = json!({"continuationToken":"next", "items":[
        {"productId":"9game","productKind":"Game","status":"Active","licensingRequired":true},
        {"productId":"9GAME","productKind":"Game","status":"Active","productTitleId":42,"skuId":"0002"},
        {"productId":"9GAME","productKind":"Game","status":"Active","licensingRequired":true},
        {"productId":"9GOLD","productKind":"Game","status":"Active","licensingRequired":true},
        {"productId":"9DLC","productKind":"Consumable","status":"Active"},
        {"productId":"9PACK","productKind":"Durable","status":"Active"},
        {"productId":"9APP","productKind":"Application","status":"Active"},
        {"productId":"cfq7ttc0sub","productKind":"Game","status":"Active"},
        {"productId":"9PASS","productKind":"Pass","status":"Active"},
        {"productId":"9GP","productKind":"Game","status":"Active","acquisitionType":"Recurring"},
        {"productId":"9TRIALSKU","productKind":"Game","status":"Active","skuType":"Trial"},
        {"productId":"9TRIAL","productKind":"Game","status":"Active","isTrial":true},
        {"productId":"9OLD","productKind":"Game","status":"Expired"},
        {"productId":"9BAD","productKind":"Game","status":"Revoked"},
        {"productId":"9COINS","productKind":"UnmanagedConsumable","status":"Active"}
    ]});
    let mut grants = Map::new();
    assert_eq!(
        collect_page(&mut grants, &response).unwrap().as_deref(),
        Some("next")
    );
    assert_eq!(grants.len(), 4);
    assert_eq!(grants["9DLC"]["kind"], "Consumable");
    assert_eq!(grants["9PACK"]["kind"], "Durable");
    assert_eq!(grants["9GAME"]["gold"], false);
    assert!(grants["9GAME"].get("skuIds").is_none());
    assert_eq!(grants["9GOLD"]["gold"], true);
    for invalid in [
        json!({}),
        json!({"items":[{}]}),
        json!({"items":[],"continuationToken":42}),
        json!({"items":[{"status":"Active","productKind":"Game","productId":"../bad"}]}),
    ] {
        assert!(collect_page(&mut grants, &invalid).is_err());
    }
}

#[test]
fn original_xbox_and_360_editions_share_a_package_prefix_but_not_a_store_id() {
    let mut product = json!({
        "ProductId":"BWV6WF6XMFZX",
        "Properties":{"PackageFamilyName":"Xbox360BackwardCompatibil.PrimarySplinterCell"},
        "LocalizedProperties":[{"ProductTitle":"Double Agent"}]
    });
    assert_eq!(platforms(&product, &[]), ["XboxOriginal"]);
    product["ProductId"] = json!("BPQ8RMCDSLRL");
    assert_eq!(platforms(&product, &[]), ["Xbox360"]);
    product["ProductId"] = json!("brg51c5mwfsg");
    let skus = json!([{"Sku":{"Properties":{"Packages":[{"PlatformDependencies":[
        {"PlatformName":"Windows.Xbox"}, {"PlatformName":"Windows.Desktop"}
    ]}]}}}]);
    assert_eq!(
        platforms(&product, skus.as_array().unwrap()),
        ["PC", "XboxOriginal"]
    );
    let unique: HashSet<_> = ORIGINAL_XBOX.iter().collect();
    assert_eq!(unique.len(), ORIGINAL_XBOX.len());
    assert!(
        ORIGINAL_XBOX
            .iter()
            .all(|id| id.len() == 12 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
    );
}

#[test]
fn platforms_require_a_non_trial_package_and_do_not_guess_a_generation() {
    let skus = json!([
        {"Sku":{"Properties":{"Packages":[{"PlatformDependencies":[{"PlatformName":"Windows.Xbox"}]}]}}},
        {"Sku":{"Properties":{"IsTrial":true,"Packages":[{"PlatformDependencies":[{"PlatformName":"Windows.Desktop"}]}]}}}
    ]);
    let desktop = json!({"Properties":{"XboxConsoleGenCompatible":["ConsoleGen8","ConsoleGen9"]}});
    assert!(platforms(&desktop, &[]).is_empty());
    let skus = skus.as_array().unwrap();
    assert_eq!(platforms(&json!({}), skus), ["Xbox"]);
    for (generation, device) in [("ConsoleGen8", "XboxOne"), ("ConsoleGen9", "XboxSeries")] {
        let product = json!({"Properties":{"XboxConsoleGenCompatible":[generation]}});
        assert_eq!(platforms(&product, skus), [device]);
    }
}

#[test]
fn malformed_relations_and_bundles_cannot_turn_add_ons_into_games() {
    for product in [
        json!({"ProductId":"D","MarketProperties":[{"RelatedProducts":{}}]}),
        json!({"ProductId":"D","MarketProperties":[{"RelatedProducts":[{"RelationshipType":"addOnParent"}]}]}),
        json!({"ProductId":"P","DisplaySkuAvailabilities":[{"Sku":{"Properties":{"BundledSkus":"invalid"}}}]}),
    ] {
        assert_eq!(
            parse_catalog(&[product], "en-US").unwrap_err(),
            "sync.incomplete"
        );
    }
}

#[test]
fn catalog_reads_packages_console_generations_bundles_and_parents() {
    let mut product = json!({
        "ProductId":"base", "Properties":{"XboxConsoleGenCompatible":["ConsoleGen9","ConsoleGen8"]},
        "DisplaySkuAvailabilities":[{"Sku":{"Properties":{"Packages":[
            {"PlatformDependencies":[{"PlatformName":"Windows.Universal"},{"PlatformName":"Windows.Xbox"}]},
            {"PlatformDependencies":[{"PlatformName":"Windows.Desktop"}]}
        ]}}}]
    });
    let entries = parse_catalog(&[product.clone(), json!({
        "ProductId":"add", "MarketProperties":[{"RelatedProducts":[{"RelationshipType":"addOnParent","RelatedProductId":"Base"}]}]
    }),json!({"ProductId":"pack","DisplaySkuAvailabilities":[{"Sku":{"Properties":{"BundledSkus":[{"BigId":"add"}]}}}]})],"en-US").unwrap();
    assert_eq!(
        entries["BASE"]["devices"],
        json!(["PC", "XboxOne", "XboxSeries"])
    );
    assert_eq!(entries["ADD"]["parent"], "BASE");
    assert_eq!(entries["PACK"]["bundles"][0]["id"], "ADD");
    product["Properties"]["PackageFamilyName"] = json!("Xbox360BackwardCompatibil.Test");
    assert_eq!(
        parse_catalog(&[product], "en-US").unwrap()["BASE"]["devices"],
        json!(["Xbox360"])
    );
}

#[test]
fn catalog_preserves_public_classification_and_release_metadata() {
    let product = json!({
        "ProductId":"base",
        "Properties":{"Categories":["Shooter", "Shooter", null, 5], "Category":"Shooter", "Subcategory":"Action"},
        "LocalizedProperties":[{"Language":"en-US", "ProductTitle":"Halo", "DeveloperName":"  343 Industries ", "PublisherName":"Xbox Game Studios"}],
        "MarketProperties":[{"OriginalReleaseDate":"2021-11-15T18:00:00Z"}]
    });
    let entries = parse_catalog(&[product], "en-US").unwrap();
    assert_eq!(entries["BASE"]["genres"], json!(["Shooter", "Action"]));
    assert_eq!(entries["BASE"]["developer"], "343 Industries");
    assert_eq!(entries["BASE"]["publisher"], "Xbox Game Studios");
    assert_eq!(entries["BASE"]["releaseDate"], "2021-11-15T18:00:00Z");
}

#[test]
fn language_badge_prefers_the_current_script_and_limits_nearby_languages() {
    for (lang, tags, expected) in [
        ("zh-CN", json!(["zh-Hant", "zh-Hans"]), Some("zh-CN")),
        ("zh-CN", json!(["zh"]), Some("zh-CN")),
        ("zh-CN", json!(["zh-TW", "zh-HK"]), Some("zh-Hant")),
        ("zh-TW", json!(["zh-SG"]), Some("zh-Hans")),
        ("en", json!(["en-GB"]), Some("en")),
        ("tr", json!(["az-Latn-AZ", "tr-TR"]), Some("tr")),
        ("tr", json!(["az-Cyrl"]), None),
        ("tr", json!(["az"]), Some("az")),
        ("cs-CZ", json!(["sk-SK"]), Some("sk")),
        ("sk", json!(["cs"]), Some("cs")),
        ("en", json!(["tr", "fr"]), None),
        ("zh-CN", json!(["ja", "ko"]), None),
        ("zh-CN", json!([]), None),
    ] {
        assert_eq!(supported_language(&tags, lang), expected, "{lang} {tags}");
    }
}

#[test]
fn catalog_keeps_language_tags_from_paid_skus_and_packages_only() {
    let product = json!({
        "ProductId":"game", "ProductKind":"Game",
        "LocalizedProperties":[{"Language":"en-US","ProductTitle":"Game"}],
        "DisplaySkuAvailabilities":[
            {"Sku":{"SkuId":"1","MarketProperties":[{"SupportedLanguages":["zh-Hans"," en-US ","ZH-hans",null,9,"neutral","!!!"]}],
                "Properties":{"Packages":[{"Languages":["tr_TR","en-us"]}]}}},
            {"Sku":{"SkuId":"2","MarketProperties":[{"SupportedLanguages":["zh-TW"]}]}},
            {"Sku":{"SkuId":"3","Properties":{"IsTrial":true,"Packages":[{"Languages":["de"]}]},
                "MarketProperties":[{"SupportedLanguages":["fr"]}]}}
        ]
    });
    let entries = parse_catalog(&[product], "en-US").unwrap();
    assert_eq!(
        entries["GAME"]["supportedLanguages"],
        json!(["en-us", "tr-tr", "zh-hans", "zh-tw"])
    );
    let grants = json!({"GAME":{"kind":"Game","skuIds":["2"]}});
    let games = merge::inventory(grants.as_object().unwrap(), &entries)
        .unwrap()
        .games;
    assert_eq!(games[0]["supportedLanguages"], json!(["zh-tw"]));
}

#[test]
fn damaged_titles_prefer_local_short_titles_then_nearby_languages() {
    let mut product = json!({"ProductId":"test","LocalizedProperties":[
        {"Language":"zh-Hans","ProductTitle":"?Game� 2? - ???","ShortTitle":"游戏传奇版"},
        {"Language":"en","ProductTitle":"Game"},
        {"Language":"zh-HK","ProductTitle":"遊戲傳奇版"},
    ]});
    let name = |p: &Value| {
        parse_catalog(std::slice::from_ref(p), "zh-CN").unwrap()["TEST"]["name"].clone()
    };
    assert_eq!(name(&product), "游戏传奇版");
    product["LocalizedProperties"][0]["ShortTitle"] = json!("??遊戲????");
    assert_eq!(name(&product), "遊戲傳奇版");
    product["LocalizedProperties"][2]["ProductTitle"] = json!("?????");
    assert_eq!(name(&product), "Game");
    product["LocalizedProperties"][1]["ProductTitle"] = json!("G�me");
    assert!(name(&product).is_null());
    product["LocalizedProperties"][0]["ProductTitle"] = json!("什么情况???");
    assert_eq!(name(&product), "什么情况???");
}

#[test]
fn catalog_matches_language_and_script_without_using_another_locale() {
    let products = json!([{"ProductId":"p1","LocalizedProperties":[
        {"Language":"zh-Hant","ProductTitle":"極限競速"},
        {"Language":"tr","ProductTitle":"Yarış"},
        {"Language":"en-US","ProductTitle":"Forza Motorsport"},
        {"Language":"zh-hans","ProductTitle":"Forza Motorsport","ShortTitle":" 极限竞速 ","Images":[{"ImagePurpose":"BoxArt","Uri":"//example.org/zh.png"}]},
        {"Language":"ru","ProductTitle":"Age of Mythology","ShortTitle":"Эпоха мифов"}
    ]}]);
    let entries = products.as_array().unwrap();
    assert_eq!(
        parse_catalog(entries, "zh-CN").unwrap()["P1"]["name"],
        "极限竞速"
    );
    assert_eq!(
        parse_catalog(entries, "zh-CN").unwrap()["P1"]["img"],
        "https://example.org/zh.png"
    );
    assert_eq!(
        parse_catalog(entries, "zh-TW").unwrap()["P1"]["name"],
        "極限競速"
    );
    assert_eq!(
        parse_catalog(entries, "tr-TR").unwrap()["P1"]["name"],
        "Yarış"
    );
    assert_eq!(
        parse_catalog(entries, "ru-RU").unwrap()["P1"]["name"],
        "Эпоха мифов"
    );
    assert_eq!(
        parse_catalog(entries, "en-US").unwrap()["P1"]["name"],
        "Forza Motorsport"
    );
    assert!(parse_catalog(entries, "ja-JP").unwrap()["P1"]["name"].is_null());
}

#[test]
fn catalog_does_not_use_promotional_short_titles_as_names() {
    let title = "OUTRIDERS COMPLETE EDITION";
    for (locale, short) in [
        ("zh-CN", "惊险刺激的1-3人合作刷宝射击游戏。"),
        ("ja-JP", "暴力的1～3人co-opシューター"),
        ("ar-SA", "لعبة إطلاق نار وحصد غنائم تعاونية تضم 1-3 لاعبين"),
        ("ko-KR", "잔혹한 1~3인 플레이어 협동 루터 슈터입니다."),
        ("ru-RU", "Динамичный кооперативный шутер для 1 – 3 игроков."),
        (
            "tr-TR",
            "Vahşi 1-3 oyunculu eşli ganimet toplamalı nişancı.",
        ),
        ("ru-RU", "Испытайте свои силы в новой игре.  "),
        ("hi-IN", "अपने दोस्तों के साथ खेलें।"),
        ("ja-JP", "仲間と一緒に\n冒険に出よう"),
        ("ru-RU", "В бой за мир и за тех кто верит в нас"),
        (
            "zh-CN",
            "在这片陌生而又充满危险的星球上与伙伴们一起并肩作战寻找最后的幸存者收集隐藏在废墟中的各种珍贵物资并且为人类寻找一个更加安全的新家园",
        ),
    ] {
        let product = json!({"ProductId":"p", "LocalizedProperties":[{
            "Language":locale, "ProductTitle":title, "ShortTitle":short
        }]});
        assert_eq!(
            parse_catalog(&[product], locale).unwrap()["P"]["name"],
            title,
            "{locale}"
        );
    }
}

#[test]
fn catalog_preserves_punctuation_in_product_and_corroborated_short_titles() {
    let entries = parse_catalog(
        &[
            json!({"ProductId":"A","LocalizedProperties":[{
                "Language":"ja", "ProductTitle":"みんなで遊ぼう！", "ShortTitle":"別の名前"
            }]}),
            json!({"ProductId":"B","LocalizedProperties":[{
                "Language":"ja", "ProductTitle":"Overcooked!", "ShortTitle":"オーバークック！",
                "SortTitle":"オーバークック！"
            }]}),
        ],
        "ja-JP",
    )
    .unwrap();
    assert_eq!(entries["A"]["name"], "みんなで遊ぼう！");
    assert_eq!(entries["B"]["name"], "オーバークック！");
}

#[test]
fn catalog_rejects_short_titles_copied_from_descriptions() {
    let products = [
        json!({"ProductId":"A","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Journey", "ShortTitle":"与好友并肩探索充满神秘危险的外星世界",
            "ShortDescription":"史诗冒险", "ProductDescription":"启程吧，与好友并肩探索充满神秘危险的外星世界，揭开古老秘密。"
        }]}),
        json!({"ProductId":"B","LocalizedProperties":[{
            "Language":"ru", "ProductTitle":"Journey", "ShortTitle":"Путешествие сквозь опасный чужой мир",
            "ShortDescription":"Вас ждет ПУТЕШЕСТВИЕ СКВОЗЬ ОПАСНЫЙ, ЧУЖОЙ МИР среди звезд"
        }]}),
        json!({"ProductId":"C","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Journey", "ShortTitle":"在危机四伏的星球探索未知世界寻找幸存者",
            "ProductDescription":"在危机四伏的星球探索未知世界寻觅幸存者并揭示隐藏的真相。"
        }]}),
    ];
    let zh = parse_catalog(&products, "zh-CN").unwrap();
    assert_eq!(zh["A"]["name"], "Journey");
    assert_eq!(zh["C"]["name"], "Journey");
    assert_eq!(
        parse_catalog(&products, "ru-RU").unwrap()["B"]["name"],
        "Journey"
    );
}

#[test]
fn catalog_keeps_names_mentioned_in_descriptions() {
    let long = "极限竞速地平线完整珍藏版";
    let products = [
        json!({"ProductId":"A","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Forza", "ShortTitle":"极限竞速",
            "ProductDescription":"极限竞速带你体验刺激的赛车竞速。"
        }]}),
        json!({"ProductId":"B","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Forza", "ShortTitle":long,
            "ProductDescription":"《极限竞速地平线完整珍藏版》带你体验世界各地的刺激赛道。"
        }]}),
        json!({"ProductId":"C","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Forza", "ShortTitle":long, "SortTitle":long,
            "ShortDescription":"极限竞速地平线完整珍藏版带你探索开放世界。"
        }]}),
        json!({"ProductId":"D","LocalizedProperties":[{
            "Language":"zh", "ProductTitle":"Forza", "ShortTitle":long,
            "ProductDescription":"加入极限竞速俱乐部，体验地平线的魅力，赢取完整珍藏版。"
        }]}),
    ];
    let zh = parse_catalog(&products, "zh-CN").unwrap();
    assert_eq!(zh["A"]["name"], "极限竞速");
    for id in ["B", "C", "D"] {
        assert_eq!(zh[id]["name"], long, "{id}");
    }
}

#[test]
fn catalog_cover_falls_back_to_nearby_locale_then_english() {
    let cover =
        |name: &str| json!({"ImagePurpose": "BoxArt", "Uri": format!("//example.org/{name}.png")});
    let mut product = json!({"ProductId": "p", "LocalizedProperties": [
        {"Language": "zh-Hans", "ProductTitle": "简体", "Images": []},
        {"Language": "zh-Hant", "ProductTitle": "繁體", "Images": [cover("nearby")]},
        {"Language": "en-US", "ProductTitle": "English", "Images": [cover("english")]}
    ]});
    let parsed = parse_catalog(std::slice::from_ref(&product), "zh-CN").unwrap();
    assert_eq!(parsed["P"]["name"], "简体");
    assert_eq!(parsed["P"]["img"], "https://example.org/nearby.png");

    product["LocalizedProperties"][1]["Images"] = json!([]);
    let parsed = parse_catalog(std::slice::from_ref(&product), "zh-CN").unwrap();
    assert_eq!(parsed["P"]["img"], "https://example.org/english.png");
    assert_eq!(
        parse_catalog(std::slice::from_ref(&product), "en-US").unwrap()["P"]["img"],
        "https://example.org/english.png"
    );
}
