use super::*;
use serde_json::json;

fn at(date: &str) -> i64 {
    timestamp(&json!(date)).unwrap()
}

fn year(y: i32) -> Vec<f64> {
    (0..=12)
        .map(|m| at(&format!("{}-{:02}-01", y + m / 12, m % 12 + 1)) as f64)
        .collect()
}

#[test]
fn repeat_plays_and_manual_finishes_count_once_within_the_selected_period() {
    let index = GameIndex::build(json!({
        "games":[{"id":"a","name":"Apex"}],
        "marks":{"a":{"status":"finished","statusAt":at("2026-03-04"),"rating":9}},
        "activity":{"since":at("2026-01-04"),"log":[
            {"at":at("2026-02-04"),"changes":[{"id":"a","minutes":20,"achievements":1,"points":10}]},
            {"at":at("2026-03-04"),"changes":[{"id":"a","minutes":30,"achievements":1,"points":10}]}
        ]}
    }));
    let bounds = year(2026);
    let annual = report(&index, &bounds).unwrap();
    assert_eq!(
        (annual.played, annual.finished, annual.achievements),
        (1, 1, 2.0)
    );
    assert_eq!(annual.favorite.as_deref(), Some("Apex"));
    assert_eq!(annual.since, Some(at("2026-01-04") as f64));
    assert_eq!(report(&index, &bounds[1..=2]).unwrap().finished, 0);
    assert_eq!(report(&index, &bounds[2..=3]).unwrap().points, 10.0);
    assert_eq!(report(&index, &year(2025)).unwrap().played, 0);
}

#[test]
fn minutes_qualify_but_do_not_break_rating_ties_or_override_the_translated_title() {
    let index = GameIndex::build(json!({
        "lang":"zh-CN", "games":[{"id":"a","name":"Apex","localized":{"zh-CN":{"name":"顶点"}}},{"id":"b","name":"Berry"}],
        "marks":{"a":{"rating":9},"b":{"rating":9}},
        "activity":{"since":at("2026-01-04"),"log":[{"at":at("2026-02-04"),"changes":[
            {"id":"b","minutes":2},{"id":"a","minutes":1}
        ]}]}
    }));
    let r = report(&index, &year(2026)[1..=2]).unwrap();
    assert_eq!(r.played, 2);
    assert_eq!(r.favorite.as_deref(), Some("顶点"));
}

#[test]
fn pre_sync_years_separate_acquisitions_from_actual_last_plays_and_respect_scope() {
    let mut data = json!({
        "games":[
            {"id":"a","name":"A","lastPlayed":"2025-10-12T08:15:00.1234567Z","acquired":"2024-04-13T04:00:00Z","ach":{"cur":3,"gs":50}},
            {"id":"b","name":"B","lastPlayed":"2024-10-01","acquired":"2025-02-05"},
            {"id":"c","name":"C","lastPlayed":"2025-10-12","owned":false},
            {"id":"d","name":"D","lastPlayed":"invalid"}
        ],
        "marks":{"d":{"played":at("2025-06-15")}},
        "activity":{"since":at("2026-01-04"),"log":[{"at":at("2026-02-04"),"changes":[{"id":"a","achievements":2}]}]}
    });
    let bounds = year(2025);
    let all = GameIndex::build(data.clone());
    assert_eq!(report(&all, &bounds).unwrap().played, 2);
    let october = report(&all, &bounds[9..=10]).unwrap();
    assert_eq!(october.achievements, 0.0);
    assert!(october.library.is_none());
    data["statsPrefs"]["scope"] = json!("owned");
    let r = report(&GameIndex::build(data.clone()), &bounds).unwrap();
    assert_eq!((r.played, r.added, r.finished), (1, 1, 0));
    assert_eq!((r.achievements, r.points), (3.0, 50.0));
    let library = r.library.unwrap();
    assert!(library.has_achievements);
    assert_eq!(library.by_month[9], 1);
    data["games"][0]["lastPlayed"] = json!("2026-02-13");
    data["games"][0]["acquired"] = json!("2026-02-13");
    let tracked = report(&GameIndex::build(data), &year(2026)).unwrap();
    assert_eq!((tracked.achievements, tracked.added), (2.0, 0));
    assert!(tracked.library.is_none());
}

#[test]
fn baseline_allows_library_totals_but_zero_delta_and_out_of_scope_changes_are_observations() {
    let start = at("2026-04-04");
    let mut data = json!({
        "games":[{"id":"a","name":"A","lastPlayed":"2026-02-13","ach":{"cur":3}}],
        "statsPrefs":{"scope":"owned"},
        "activity":{"since":start,"log":[{"at":start,"changes":[]}]}
    });
    let bounds = year(2026);
    let baseline = report(&GameIndex::build(data.clone()), &bounds).unwrap();
    assert_eq!(baseline.achievements, 3.0);
    assert!(!baseline.observed);
    data["activity"]["log"]
        .as_array_mut()
        .unwrap()
        .push(json!({"at":start+1,"changes":[]}));
    let unchanged = report(&GameIndex::build(data.clone()), &bounds).unwrap();
    assert!(unchanged.observed);
    assert_eq!(unchanged.achievements, 0.0);
    assert!(unchanged.library.is_none());
    data["activity"]["log"] =
        json!([{"at":start,"changes":[{"id":"removed","added":true,"points":20}]}]);
    let owned = report(&GameIndex::build(data.clone()), &bounds).unwrap();
    assert!(owned.observed);
    assert_eq!((owned.added, owned.played, owned.points), (0, 0, 0.0));
    data["statsPrefs"]["scope"] = json!("all");
    let all = report(&GameIndex::build(data), &bounds).unwrap();
    assert_eq!((all.added, all.played, all.points), (1, 1, 20.0));
}

#[test]
fn local_boundaries_follow_daylight_saving_and_are_half_open() {
    let mut bounds = year(2025);
    for (i, bound) in bounds.iter_mut().enumerate() {
        *bound += if (3..=10).contains(&i) {
            14_400_000.0
        } else {
            18_000_000.0
        };
    }
    let index = GameIndex::build(json!({"games":[
        {"id":"a","lastPlayed":"2025-01-01T05:00:00Z"},
        {"id":"b","lastPlayed":"2025-04-01T03:59:59.999Z"},
        {"id":"c","lastPlayed":"2025-04-01T04:00:00Z"},
        {"id":"d","lastPlayed":"2026-01-01T05:00:00Z"}
    ]}));
    let r = report(&index, &bounds).unwrap();
    assert_eq!(r.played, 3);
    let library = r.library.unwrap();
    assert_eq!(library.by_month, [1, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(!library.has_achievements);
    assert!(report(&index, &[]).is_err());
    assert!(report(&index, &[2.0, 1.0]).is_err());
}

#[test]
fn calendar_choices_use_local_game_activity_and_order_dates() {
    let index = GameIndex::build(json!({
        "games":[{"id":"a","name":"A","owned":false,"lastPlayed":"2021-12-31T20:00:00Z","acquired":"2019-06-01"},
            {"id":"b","name":"B","lastPlayed":0,"acquired":0}],
        "marks":{"a":{"statusAt":at("2022-12-31T20:00:00Z"),"played":at("2018-10-01")}},
        "statsPrefs":{"scope":"owned"},
        "activity":{"since":at("2023-12-31T20:00:00Z"),"log":[{"at":at("2023-12-31T20:00:00Z"),"changes":[]}]},
        "orders":[{"orderDate":at("2026-12-31T20:00:00Z")},{"orderDate":null}]
    }));
    let choices = years(&index, 2028, |ms| {
        Ok(utc(ms as i64 + 8 * 3_600_000).unwrap().year())
    })
    .unwrap();
    assert_eq!(choices, [2019, 2022, 2023, 2024, 2027, 2028]);
}

#[test]
fn order_calendar_choices_use_the_local_year_on_both_sides_of_new_year() {
    let index = GameIndex::build(json!({"orders":[
        {"orderDate":at("2026-12-31T20:00:00Z")},
        {"orderDate":at("2027-01-01T04:00:00Z")}
    ]}));
    for (offset, expected) in [(8, 2027), (-8, 2026)] {
        let choices = years(&index, 2028, |ms| {
            Ok(utc(ms as i64 + offset * 3_600_000).unwrap().year())
        })
        .unwrap();
        assert_eq!(choices, [expected, 2028]);
    }
}
