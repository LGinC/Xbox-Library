use super::*;
use crate::{backup, model, personal};
use serde_json::json;

#[test]
fn selection_is_bounded_unique_and_local_to_the_profile() {
    for markets in [
        json!([]),
        json!(["US", "US"]),
        json!(["HK", 2]),
        json!(["US&market=JP"]),
        json!(["US", "JP", "HK", "DE", "GB", "CN", "TW"]),
    ] {
        assert!(model::open(json!({"settings":{"markets":markets}})).is_err());
    }
    let selected = json!(["HK", "JP", "GB", "US", "IT", "DE"]);
    let first = model::open(json!({"settings":{"markets":selected}})).unwrap();
    let saved = backup::create(&first);
    assert_eq!(
        model::open(backup::parse(&saved).unwrap()).unwrap()["settings"]["markets"],
        selected
    );
    let next = model::open(personal::switch(first, "", 1).unwrap()).unwrap();
    assert_eq!(next["settings"]["markets"], json!(["US"]));
    assert_eq!(
        personal::switch(next, "local-1", 2).unwrap()["settings"]["markets"],
        selected
    );
}

#[test]
fn languages_belong_to_the_regional_non_trial_sku_not_the_listing() {
    let id = "9NKX70BBCDRN";
    let data = json!({"Products":[{"ProductId":id,"PreferredSkuId":"0010",
        "LocalizedProperties":[{"Language":"zh-CN"}],"DisplaySkuAvailabilities":[
        {"Sku":{"SkuId":"0010","MarketProperties":[{"Markets":["JP"],"SupportedLanguages":["ja-JP"]}]}},
        {"Sku":{"SkuId":"0011","Properties":{"IsTrial":true,"Packages":[{"Languages":["zh"]}]}}},
        {"Sku":{"SkuId":"0012","Properties":{"Packages":[{"Languages":["zh_Hant","zh-Hans-CN","zh-cn"]}]}}},
        {"Sku":{"SkuId":"0013","MarketProperties":[
            {"Markets":["HK"],"SupportedLanguages":["zh-Hant"]},
            {"Markets":["JP"],"SupportedLanguages":["ja-JP"]}
        ]}}
    ]}]});
    assert_eq!(chinese(&data, id, "JP", None), Some(vec![]));
    assert_eq!(chinese(&data, id, "HK", Some("0010")), None);
    assert_eq!(chinese(&data, id, "JP", Some("0011")), None);
    assert_eq!(
        chinese(&data, id, "JP", Some("0012")).unwrap(),
        ["zh-Hans", "zh-Hant"]
    );
    assert_eq!(chinese(&data, id, "JP", Some("0013")), Some(vec![]));
    assert_eq!(chinese(&data, id, "HK", Some("0013")).unwrap(), ["zh-Hant"]);
    assert_eq!(chinese(&data, id, "US", Some("0013")), None);
    assert_eq!(chinese(&data, "9NBFGKQLMV33", "JP", None), None);
}

#[test]
fn a_fallback_currency_is_neither_a_price_nor_proof_of_delisting() {
    let mut item = json!({"preferredSkuId":"0010","specificPrices":{"purchaseable":[{"skuId":"0010",
        "listPrice":5,"currency":"USD","availabilityActions":["Purchase"],"eligibilityInfo":{"eligibility":"None"},
        "endDateUtc":"2099-01-01T00:00:00Z"}]}});
    assert_eq!(products::price(&item, 1).unwrap().current, 5.0);
    products::check_currency(&mut item, "JP");
    assert!(products::price(&item, 1).is_none());
    assert!(!products::no_offers(&item));
    assert!(products::no_offers(
        &json!({"specificPrices":{"purchaseable":[]}})
    ));
}
