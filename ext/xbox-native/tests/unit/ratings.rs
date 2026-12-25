use super::*;

#[test]
fn skips_future_years_and_uses_release_date() {
    assert_eq!(year_of(&[&json!(2097), &json!("2019-02-19")]), Some(2019));
    assert_eq!(year_of(&[&json!("2020-09-17")]), Some(2020));
    assert_eq!(year_of(&[&json!(2097)]), None);
}

#[test]
fn parses_scores_and_missing_data() {
    let data = json!({"components": [
        {"meta":{"componentName":"product"},"data":{"item":{"title":"Clue","slug":"clue","premiereYear":1998,"genres":[{"name":"Board"}, {}, 1, {"name":null}, " " , "Puzzle"]}}},
        {"meta":{"componentName":"critic-score-summary"},"data":{"item":{"score":0,"reviewCount":0}}},
        {"meta":{"componentName":"user-score-summary"},"data":{"item":{"score":0,"reviewCount":3}}}
    ]});
    let result = parse_detail(&data);
    assert!(result["user"].is_null());
    assert!(result["meta"].is_null());
    assert_eq!(result["userCount"].as_f64(), Some(3.0));
    assert_eq!(result["genres"], json!(["Board", "Puzzle"]));
    assert!(result["image"].is_null());
}

#[test]
fn parses_search_and_safe_images() {
    let search = json!({"components": [{"meta":{"componentName":"search"},"data":{"items":[{"title":"Hades","slug":"hades","typeId":13,"premiereYear":2020}]}}]});
    assert_eq!(parse_search(&search)[0]["year"], json!(2020));
    let detail = json!({"components":[{"meta":{"componentName":"product"},"data":{"item":{"images":[{"typeName":"mainImage","bucketPath":"/provider/image.png"}]}}}]});
    assert_eq!(
        parse_detail(&detail)["image"],
        json!(format!("{MC_IMAGE}/provider/image.png"))
    );
    let unsafe_detail = json!({"components":[{"meta":{"componentName":"product"},"data":{"item":{"images":[{"typeName":"mainImage","bucketPath":"/provider/image.png?redirect=evil"}]}}}]});
    assert!(parse_detail(&unsafe_detail)["image"].is_null());
}

#[test]
fn reads_optional_honeypot_fields_from_the_session() {
    let auth = parse_hltb_auth(&json!({"token": "abc"})).unwrap();
    assert_eq!(auth.token, "abc");
    assert!(auth.hp_key.is_none());
    let auth =
        parse_hltb_auth(&json!({"token": "abc", "hpKey": "ign_1", "hpVal": "secret"})).unwrap();
    assert_eq!(auth.hp_key.as_deref(), Some("ign_1"));
    assert_eq!(auth.hp_val.as_deref(), Some("secret"));
    assert!(parse_hltb_auth(&json!({})).is_err());
}

#[test]
fn builds_hltb_queries_and_converts_seconds_to_hours() {
    assert_eq!(
        hltb_body("Hades™ - Deluxe")["searchTerms"],
        json!(["Hades", "Deluxe"])
    );
    let result = parse_hltb(
        &json!({"data":[{"game_id":1,"game_name":"Hades","game_type":"game","release_world":2020,"comp_main":79200,"comp_plus":144000,"comp_100":345600}, {"game_id":0}]}),
    );
    assert_eq!(result.as_array().unwrap().len(), 1);
    assert_eq!(result[0]["year"].as_i64(), Some(2020));
    assert_eq!(result[0]["main"].as_f64(), Some(22.0));
    assert_eq!(result[0]["plus"].as_f64(), Some(40.0));
    assert_eq!(result[0]["full"].as_f64(), Some(96.0));
    assert_eq!(result[0]["count"].as_f64(), Some(0.0));
}
