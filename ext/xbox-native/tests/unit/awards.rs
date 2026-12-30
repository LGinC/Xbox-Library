use super::*;

fn award_id<'a>(result: &'a Value, key: &str) -> Option<&'a str> {
    result
        .as_array()?
        .iter()
        .find(|award| award["key"] == key)?["id"]
        .as_str()
}

#[test]
fn empty_and_incomplete_rows_produce_no_results() {
    assert_eq!(awards(&[]), json!([]));
    assert_eq!(picks(&[]), json!([]));

    let rows = vec![
        json!({}),
        json!({"id": ""}),
        json!({"id": "missing-values"}),
        json!({"id": null, "year": 2000, "rating": 10, "votes": 100}),
        json!({"id": "wrong-types", "user": "9", "year": "2000", "played": "true"}),
    ];
    assert_eq!(awards(&rows), json!([]));
    assert_eq!(picks(&rows), json!([]));
}

#[test]
fn awards_require_four_and_ignore_rows_without_an_id() {
    let mut rows = vec![json!({
        "id": "valid", "played": true, "hasMin": true,
        "user": 6.9, "hrs": 5, "rating": 10
    })];
    assert_eq!(awards(&rows), json!([]));

    rows.push(json!({"votes": 10000, "hasMin": true, "hrs": 10000}));
    rows.push(json!({"id": "", "votes": 20000}));
    rows[0]["votes"] = json!(1);
    assert_eq!(
        awards(&rows),
        json!([
            {"key": "stats.lifeConsumer", "id": "valid"},
            {"key": "stats.guiltyPleasure", "id": "valid"},
            {"key": "stats.crowdFavourite", "id": "valid"},
            {"key": "stats.numberOne", "id": "valid"}
        ])
    );
}

#[test]
fn awards_select_all_categories_in_reference_order() {
    let rows = vec![
        json!({"id": "devoted", "hasMin": true, "played": true,
            "hrs": 200, "user": 6.5, "votes": 15, "full": 20, "prog": 100, "completed": true}),
        json!({"id": "gem", "user": 9.6, "votes": 20, "plus": 10, "year": 1990}),
        json!({"id": "controversial", "user": 9, "meta": 20, "votes": 1000,
            "touched": true, "played": true, "hasMin": true, "hrs": 1}),
        json!({"id": "night", "full": 100, "year": 2025, "sus": true}),
        json!({"id": "short", "user": 8.6, "votes": 60, "plus": 5}),
        json!({"id": "patient", "owned": true, "touched": false, "acq": 1000}),
        json!({"id": "personal", "played": true, "hasMin": true, "hrs": 30,
            "prog": 100, "completed": true, "full": 40, "rating": 10}),
    ];
    assert_eq!(
        awards(&rows),
        json!([
            {"key": "stats.lifeConsumer", "id": "devoted"},
            {"key": "stats.guiltyPleasure", "id": "devoted"},
            {"key": "stats.everyoneLovesBut", "id": "controversial"},
            {"key": "stats.hiddenGem", "id": "gem"},
            {"key": "stats.crowdFavourite", "id": "controversial"},
            {"key": "stats.mostDivisive", "id": "controversial"},
            {"key": "stats.everest", "id": "night"},
            {"key": "stats.oneSitting", "id": "short"},
            {"key": "stats.grandpa", "id": "gem"},
            {"key": "stats.newborn", "id": "night"},
            {"key": "stats.mostPatient", "id": "patient"},
            {"key": "stats.bullseye", "id": "personal"},
            {"key": "stats.overtime", "id": "devoted"},
            {"key": "stats.finestTaste", "id": "controversial"},
            {"key": "stats.numberOne", "id": "personal"}
        ])
    );
}

#[test]
fn awards_apply_tiebreakers_and_preserve_input_order() {
    let rows = vec![
        json!({"id": "earlier", "user": 8.9, "votes": 199, "rating": 8,
            "hrs": 2, "year": 1990, "hasMin": true}),
        json!({"id": "lower-votes", "user": 8.9, "votes": 15, "rating": 8,
            "hrs": 3, "year": 1990, "hasMin": true}),
        json!({"id": "too-popular", "user": 10, "votes": 200}),
    ];
    let result = awards(&rows);
    assert_eq!(award_id(&result, "stats.hiddenGem"), Some("lower-votes"));
    assert_eq!(award_id(&result, "stats.grandpa"), Some("earlier"));
    assert_eq!(award_id(&result, "stats.newborn"), Some("earlier"));
    assert_eq!(award_id(&result, "stats.numberOne"), Some("lower-votes"));
}

#[test]
fn award_eligibility_enforces_time_and_match_conditions() {
    let rows = vec![
        json!({"id": "eligible", "user": 8.3, "votes": 100,
            "touched": true, "hasMin": true, "hrs": 1.99}),
        json!({"id": "too-long", "user": 10, "votes": 1000,
            "touched": true, "hasMin": true, "hrs": 2}),
        json!({"id": "too-few-votes", "user": 10, "votes": 99,
            "touched": true, "hasMin": true, "hrs": 1}),
        json!({"id": "untouched", "user": 10, "votes": 100,
            "touched": false, "hasMin": true, "hrs": 1}),
        json!({"id": "no-minutes", "user": 10, "votes": 100,
            "touched": true, "hasMin": false, "hrs": 1}),
    ];
    assert_eq!(
        award_id(&awards(&rows), "stats.everyoneLovesBut"),
        Some("eligible")
    );

    let rows = vec![
        json!({"id": "eligible", "hasMin": true, "hrs": 5, "full": 2,
            "year": 1990, "rating": 1}),
        json!({"id": "equal", "hasMin": true, "hrs": 100, "full": 100}),
        json!({"id": "suspicious", "hasMin": true, "hrs": 1000, "full": 1, "sus": true}),
        json!({"id": "no-minutes", "hasMin": false, "hrs": 1000, "full": 1}),
    ];
    assert_eq!(award_id(&awards(&rows), "stats.overtime"), Some("eligible"));
}

#[test]
fn completion_award_falls_back_to_hours_when_full_time_is_zero() {
    let rows = vec![
        json!({"id": "fallback", "prog": 100, "completed": true, "hrs": 45, "full": 0,
            "rating": 1, "year": 2000, "votes": 30}),
        json!({"id": "prefer-full", "prog": 100, "completed": true, "hrs": 1000, "full": 40}),
        json!({"id": "almost", "prog": 99.99, "hrs": 9999, "full": 9999}),
    ];
    assert_eq!(award_id(&awards(&rows), "stats.bullseye"), Some("fallback"));
}

#[test]
fn picks_require_three_eligible_candidates_and_exclude_bad_matches() {
    let mut rows = vec![
        json!({"id": "weekend", "user": 7.5, "votes": 30, "plus": 12, "owned": true}),
        json!({"id": "long", "user": 7.8, "plus": 35, "owned": true}),
        json!({"id": "played", "user": 10, "plus": 5, "votes": 100, "played": true}),
        json!({"id": "suspicious", "user": 10, "plus": 5, "votes": 100, "sus": true}),
        json!({"id": "unscored", "plus": 5, "votes": 100}),
        json!({"user": 10, "plus": 5, "votes": 100}),
    ];
    assert_eq!(picks(&rows), json!([]));

    rows.push(json!({"id": "shelf", "user": 8.1, "plus": 24, "owned": true}));
    assert_eq!(
        picks(&rows),
        json!([
            {"key": "stats.doneWeekend", "ids": ["weekend"]},
            {"key": "stats.longWinterProject", "ids": ["long"]},
            {"key": "stats.treasuresShelf", "ids": ["shelf"]}
        ])
    );
}

#[test]
fn pick_score_uses_logarithmic_vote_bonus_with_a_cap() {
    assert_eq!(pick_score(&json!({"user": 8, "votes": 100})), 8.5);
    assert_eq!(pick_score(&json!({"user": 8, "votes": 10000})), 9.0);
    assert_eq!(pick_score(&json!({"user": 8, "votes": 100000})), 9.0);
    assert_eq!(pick_score(&json!({"user": 8})), 8.0);
}

#[test]
fn picks_sort_stably_limit_each_group_and_exclude_previously_selected_ids() {
    let mut rows = Vec::new();
    for index in 0..6 {
        rows.push(json!({"id": format!("weekend-{index}"), "user": 8,
            "votes": if index == 5 { 10000 } else { 30 }, "plus": 12, "owned": true}));
    }
    for index in 0..6 {
        rows.push(json!({"id": format!("long-{index}"), "user": 8,
            "votes": if index == 5 { 10000 } else { 30 }, "plus": 35, "owned": true}));
    }
    for index in 0..6 {
        rows.push(json!({"id": format!("shelf-{index}"), "user": 8,
            "votes": 30, "plus": 20, "owned": true}));
    }
    assert_eq!(
        picks(&rows),
        json!([
            {"key": "stats.doneWeekend", "ids": [
                "weekend-5", "weekend-0", "weekend-1", "weekend-2", "weekend-3"]},
            {"key": "stats.longWinterProject", "ids": [
                "long-5", "long-0", "long-1", "long-2", "long-3"]},
            {"key": "stats.treasuresShelf", "ids": [
                "weekend-4", "long-4", "shelf-0", "shelf-1", "shelf-2"]}
        ])
    );
}
