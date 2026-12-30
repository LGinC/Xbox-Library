use super::*;
use crate::index::timestamp;
use serde_json::json;

fn dashboard(index: &GameIndex, date: &str) -> HomeData {
    day_data(index, timestamp(&json!(date)).unwrap())
}

fn day_data(index: &GameIndex, midnight: i64) -> HomeData {
    collect(
        index,
        midnight as f64 + DAY / 2.0,
        (midnight / DAY as i64) as i32,
        12,
        |s| timestamp(&json!(format!("{s}Z"))).map(|n| n as f64),
        |ms| {
            let date = OffsetDateTime::from_unix_timestamp((ms / 1000.0) as i64).ok()?;
            Some(
                date.year() * 10000
                    + i32::from(u8::from(date.month())) * 100
                    + i32::from(date.day()),
            )
        },
        str::cmp,
    )
}

#[test]
fn daily_draw_prefers_good_unplayed_games_over_replays_and_offline_games() {
    let index = GameIndex::build(json!({
        "games":[{"id":"unrated"},{"id":"low"},{"id":"candidate"},{"id":"old","lastPlayed":"2026-01-01"}],
        "mc":{"low":{"status":"ok","user":7.4},"candidate":{"status":"ok","user":7.5},"unrated":{"status":"error","user":10}},
        "marks":{"old":{"played":1,"rating":9}}
    }));
    let data = dashboard(&index, "2026-12-24");
    assert_eq!(data.picks, [2]);
    assert!(!data.replay && !data.fallback);
    assert_eq!(dashboard(&index, "2026-12-24").picks, data.picks);
}

#[test]
fn daily_rotation_has_no_repeats_within_a_cycle_or_across_periods() {
    for count in [1, 2, 3, 10] {
        let mut library = json!({"games":[], "mc":{}});
        for i in 0..count {
            let id = format!("game-{i}");
            library["games"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":id}));
            library["mc"][id] = json!({"status":"ok","user":8.5});
        }
        let index = GameIndex::build(library);
        let mut previous = None;
        let first = timestamp(&json!("2026-11-01")).unwrap();
        for day in 0..62 {
            let data = day_data(&index, first + day * DAY as i64);
            assert_eq!(data.picks.iter().collect::<HashSet<_>>().len(), count);
            assert_eq!(data.picks.len(), count);
            if count > 1 {
                assert_ne!(previous, data.picks.first().copied());
            }
            previous = data.picks.first().copied();
        }
    }
}

#[test]
fn replay_requires_a_high_rating_and_strictly_more_than_120_days() {
    let mut library = json!({
        "games":[{"id":"recent","lastPlayed":"2026-12-01"}, {"id":"low","lastPlayed":"2026-01-01"},
            {"id":"old","lastPlayed":"2026-08-26T12:00:00"},{"id":"bad","lastPlayed":"invalid"}],
        "marks":{"recent":{"played":1,"rating":10},"low":{"played":1},"old":{"played":1,"rating":8},"bad":{"played":1,"rating":9}},
        "mc":{"low":{"status":"ok","user":8.2}}
    });
    let fallback = dashboard(&GameIndex::build(library.clone()), "2026-12-24");
    assert!(!fallback.replay && fallback.fallback);
    assert_eq!(fallback.picks.len(), 4);
    library["games"][2]["lastPlayed"] = json!("2026-08-26T11:59:59");
    let replay = dashboard(&GameIndex::build(library.clone()), "2026-12-24");
    assert!(replay.replay && !replay.fallback);
    assert_eq!(replay.picks, [2]);
    library["games"][2]["lastPlayed"] = Value::Null;
    library["marks"]["old"] = json!({"played":timestamp(&json!("2026-12-23"))});
    library["mc"]["old"] = json!({"status":"ok","user":8.3});
    let missing = dashboard(&GameIndex::build(library), "2026-12-24");
    assert!(missing.replay);
    assert_eq!(missing.picks, [2]);
    assert_eq!(missing.message, "away");
    assert_eq!(missing.count, 23);
}

#[test]
fn offline_draw_prefers_unplayed_and_empty_libraries_have_no_pick() {
    let index = GameIndex::build(json!({"games":[{"id":"played","minutes":180},{"id":"offline"}]}));
    let data = dashboard(&index, "2026-12-24");
    assert_eq!(data.picks, [1]);
    assert!(data.fallback);
    assert!(
        dashboard(&GameIndex::build(json!({})), "2026-12-24")
            .picks
            .is_empty()
    );
}

#[test]
fn anniversaries_are_stable_oldest_first_capped_at_three_and_omit_this_year() {
    let index = GameIndex::build(json!({"games":[
        {"id":"one","acquired":"2025-12-24T12:00:00"}, {"id":"six","acquired":"2020-12-24T12:00:00"},
        {"id":"four","acquired":"2022-12-24T12:00:00"}, {"id":"two","acquired":"2024-12-24T12:00:00"},
        {"id":"today","acquired":"2026-12-24T12:00:00"}, {"id":"other","acquired":"2018-12-23T12:00:00"},
        {"id":"same","acquired":"2024-12-24T00:00:00Z"}
    ]}));
    let data = dashboard(&index, "2026-12-24");
    assert_eq!(data.month, "2026-12");
    assert_eq!(
        data.anniversaries
            .iter()
            .map(|a| (a.index, a.years))
            .collect::<Vec<_>>(),
        [(1, 6), (2, 4), (3, 2)]
    );
}

#[test]
fn anniversary_uses_the_offset_at_purchase_across_the_year_boundary() {
    let index = GameIndex::build(json!({"games":[{"id":"a","acquired":"2021-01-01T00:30:00Z"}]}));
    let day = timestamp(&json!("2026-12-31")).unwrap() / DAY as i64;
    let data = collect(
        &index,
        (day + 1) as f64 * DAY,
        day as i32,
        23,
        |_| None,
        |_| Some(20201231),
        str::cmp,
    );
    assert_eq!(data.period, "night");
    assert_eq!(data.anniversaries[0].years, 6);
}

#[test]
fn monthly_progress_ignores_the_baseline_and_resets_it_on_rollover() {
    let mut library = json!({
        "games":[{"id":"already","minutes":180},{"id":"new","minutes":180},{"id":"untouched"}],
        "home":{"challenge":{"month":"2026-12","base":["already","already"]}}
    });
    let index = GameIndex::build(library.clone());
    let data = dashboard(&index, "2026-12-24");
    assert_eq!(data.done, 1);
    assert_eq!(data.recent, [1]);
    assert!(data.new_base.is_none());
    let rollover = dashboard(&index, "2027-01-01");
    assert_eq!(rollover.new_base.unwrap(), ["already", "new"]);
    assert_eq!(rollover.done, 0);
    library["home"]["challenge"]["base"] = json!(["already", "new"]);
    let data = dashboard(&GameIndex::build(library), "2026-12-24");
    assert_eq!(data.done, 0);
    assert!(data.recent.is_empty());
}

#[test]
fn facts_use_real_full_lengths_original_names_and_first_matches_for_ties() {
    let mut library = json!({
        "games":[{"id":"a","name":"The Beta II: a title with more than thirty characters","minutes":300,"ach":{"cur":5,"total":5}},
            {"id":"b","name":"Alpha 2","minutes":300},{"id":"c","name":"Alpha"},{"id":"d","name":"beta"},{"id":"e","name":"X"}],
        "mc":{"c":{"status":"ok","user":8.5,"userCount":50},"d":{"status":"ok","user":8.5,"userCount":30},"e":{"status":"error","userCount":999}},
        "hltb":{"a":{"status":"ok","full":10},"b":{"status":"ok","full":10},"c":{"status":"ok","full":10},"d":{"status":"ok","full":10},"e":{"status":"ok","plus":10}}
    });
    for i in 5..15 {
        library["games"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":i.to_string(),"name":"数字"}));
    }
    let facts = dashboard(&GameIndex::build(library.clone()), "2026-12-24").facts;
    assert_eq!(facts.played, 2);
    assert_eq!(facts.achievements, 5.0);
    assert_eq!(facts.complete, 1);
    assert_eq!(facts.hours, 10.0);
    assert_eq!(facts.full_hours, 0.0);
    assert_eq!(facts.sequel_percent, 2.0 / 15.0 * 100.0);
    assert_eq!((facts.letter.as_str(), facts.letter_count), ("B", 2));
    assert_eq!(facts.longest, Some(0));
    assert_eq!(facts.votes, 80.0);
    assert_eq!(facts.shortest, Some(0));
    assert_eq!(facts.most, Some(0));
    assert_eq!(facts.gem, Some(2));
    assert!(facts.finish.is_none());
    library["hltb"]["e"]["full"] = json!(15);
    assert_eq!(
        dashboard(&GameIndex::build(library), "2026-12-24")
            .facts
            .full_hours,
        55.0
    );
}
