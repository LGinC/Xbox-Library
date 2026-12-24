use super::*;

#[test]
fn titles_keep_achievements_and_play_status() {
    let response = json!({"titles":[{"titleId":"123","name":"Hades","type":"Game","devices":["PC"],"achievement":{"currentAchievements":10,"totalAchievements":49,"currentGamerscore":300,"totalGamerscore":1000,"progressPercentage":30}}]});
    let parsed = parse_titles(&response).unwrap();
    assert_eq!(parsed[0]["progress"], 30);
    assert_eq!(
        parsed[0]["ach"],
        json!({"cur":10,"total":49,"gs":300,"gsTotal":1000})
    );
    assert!(parse_titles(&json!({})).is_err());
}

#[test]
fn collection_deduplicates_and_rejects_trials_and_inactive_items() {
    let entries = json!([
        {"productId":"9game","productKind":"Game","status":"Active","productTitleId":42,"acquiredDate":"2024-07-01"},
        {"productId":"9GAME","productKind":"Game","status":"Active"},
        {"productId":"9NEVERPLAYED","productKind":"Game","status":"Active"},
        {"productId":"9APP","productKind":"Application","status":"Active"},
        {"productId":"cfq7ttc0sub","productKind":"Game","status":"Active"},
        {"productId":"","productKind":"Game","status":"Active"},
        {"productId":"9TRIALSKU","productKind":"Game","status":"Active","skuType":"Trial"},
        {"productId":"9TRIAL","productKind":"Game","status":"Active","isTrial":true},
        {"productId":"9OLD","productKind":"Game","status":"Expired"}
    ]);
    assert_eq!(
        parse_collection(entries.as_array().unwrap()),
        vec![
            json!({"productId":"9GAME","acquired":"2024-07-01","titleId":"42"}),
            json!({"productId":"9NEVERPLAYED","acquired":null,"titleId":null})
        ]
    );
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
