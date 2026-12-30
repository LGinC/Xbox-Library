use super::*;

#[test]
fn empty_and_missing_data_are_safe() {
    assert_eq!(
        profile(&[], 2026),
        json!({"kind":"stats.balancedPlayer","traits":[],"xp":0,"level":1,"progress":0.0,"grades":[]})
    );
    let result = profile(&[json!({})], 2026);
    assert_eq!(result["kind"], "stats.balancedPlayer");
    assert_eq!(result["xp"], 0);
    assert_eq!(result["grades"], json!([]));
}

#[test]
fn game_pass_profile_uses_membership_instead_of_ownership() {
    let history = vec![json!({"touched":true,"owned":false,"gamePass":false}); 6];
    let pass = vec![json!({"touched":true,"owned":true,"gamePass":true}); 6];
    assert_eq!(profile(&history, 2026)["kind"], "stats.balancedPlayer");
    assert_eq!(profile(&pass, 2026)["kind"], "stats.gamePassExplorer");
}

#[test]
fn backlog_requires_eight_owned_games() {
    let rows = vec![json!({"owned":true,"played":false}); 8];
    let result = profile(&rows, 2026);
    assert_eq!(result["kind"], "stats.hoardingDragon");
    assert_eq!(
        result["grades"],
        json!([{"key":"stats.backlogDiscipline","grade":1}])
    );
    assert_eq!(profile(&rows[..7], 2026)["kind"], "stats.balancedPlayer");
}

#[test]
fn computes_xp_grades_and_stable_type_order() {
    let mut rows = vec![
        json!({"owned":true,"played":true,"touched":true,"hasMin":true,"hrs":8,"prog":100,"completed":true,"ach":{"gs":100},"plus":50,"user":8.4,"meta":70,"votes":100,"year":2012,"genres":["Action","RPG"],"later":true});
        8
    ];
    rows[0]["rating"] = json!(8);
    rows[1]["rating"] = json!(9);
    let result = profile(&rows, 2026);
    assert_eq!(result["kind"], "stats.completionist");
    assert_eq!(
        result["traits"],
        json!([
            "stats.marathoner",
            "stats.nostalgiaHunter",
            "stats.cultHunter"
        ])
    );
    assert_eq!(result["xp"], 2360);
    assert_eq!(result["level"], 7);
    assert_eq!(
        result["grades"],
        json!([
            {"key":"stats.taste","grade":5},
            {"key":"stats.finishing","grade":5},
            {"key":"stats.backlogDiscipline","grade":5},
            {"key":"stats.variety","grade":1},
            {"key":"stats.patience","grade":4},
            {"key":"stats.keepingPromises","grade":5}
        ])
    );
}

#[test]
fn weights_opinion_gaps_and_uses_year_argument() {
    let critic_rows = vec![json!({"played":true,"user":7,"meta":90}); 6];
    assert_eq!(profile(&critic_rows, 2026)["kind"], "stats.criticsFriend");
    let recent_rows = vec![json!({"played":true,"year":2025}); 6];
    assert_eq!(profile(&recent_rows, 2026)["kind"], "stats.hypeChaser");
    assert_eq!(profile(&recent_rows, 2030)["kind"], "stats.balancedPlayer");
}

#[test]
fn uses_progress_for_achievement_xp_when_gamerscore_is_missing() {
    let rows = vec![json!({"touched":true,"played":true,"prog":50})];
    let result = profile(&rows, 2026);
    assert_eq!(result["xp"], 140);
    assert_eq!(result["level"], 2);
}
