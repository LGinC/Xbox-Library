use super::*;
use serde_json::json;

#[test]
fn unplayed_picks_use_library_scores_without_assuming_ownership() {
    let rows = vec![
        json!({"owned":false,"meta":80,"user":4}),
        json!({"user":8}),
        json!({"meta":79,"user":9}),
        json!({"meta":90,"played":true}),
        json!({"meta":90,"type":"Application"}),
        json!({}),
    ];
    assert_eq!(
        filter(&rows, "all", &json!({"collection":"picks"}), ""),
        vec![0, 1]
    );
    let mut data = json!({});
    assert!(crate::model::preference(&mut data, "filters", json!({"collection":"picks"})).is_ok());
}

#[test]
fn smart_collections_cover_all_presets_and_boundaries() {
    let now = 1_800_000_000_000;
    let day = 86_400_000;
    let mut row = json!({"languages":["hant"],"owned":true,"plus":10,"user":8.5,"prog":99.5,"rating":9,"last":now-180*day,"acq":now-365*day});
    for name in ["weekend", "gems", "almost", "dust", "replay"] {
        assert!(collection(&row, name, now), "{name}");
    }
    row["touched"] = json!(true);
    row["last"] = json!(now - 30 * day);
    row["prog"] = json!(100);
    assert!(!collection(&row, "dust", now));
    assert!(collection(&row, "recent", now));
    assert!(!collection(&row, "replay", now));
    assert!(!collection(&row, "almost", now));
}

fn rows() -> Vec<Value> {
    vec![
        json!({"id":"a","name":"Alpha","search":"alpha 极限竞速","owned":true,"played":false,"later":1,"devices":["Win32"],"genres":["Racing"],"user":8.8,"meta":85,"votes":145,"year":2008,"plus":7.5,"minutes":3,"acq":300,"last":200}),
        json!({"id":"b","name":"Beta","search":"beta","owned":false,"played":true,"gamePass":true,"devices":["PC"],"user":6.5,"meta":70,"votes":50,"minutes":120,"acq":100}),
        json!({"id":"c","name":"Gamma","search":"gamma","owned":true,"played":false,"genres":[],"last":100}),
        json!({"id":"d","name":"App","search":"app","owned":null,"type":"Application"}),
    ]
}

#[test]
fn company_includes_selected_game_but_only_lists_other_games_by_year_and_title() {
    let index = crate::index::GameIndex::build(json!({"games":[
        {"id":"a","name":"A","developer":"  Studio  ","publisher":"Label","minutes":60,"genres":["Action","RPG"],"releaseDate":"2018-01-01"},
        {"id":"b","name":"Beta","developer":"studio","genres":["RPG"],"releaseDate":"2024-01-01"},
        {"id":"c","name":"Alpha","developer":"STUDIO","genres":["Sport"],"releaseDate":"2024-01-01"},
        {"id":"d","name":"D","developer":"Studio","type":"App","minutes":300},
        {"id":"e","name":"E","publisher":"Label","developer":"Other"}
    ]}));
    let data = company(&index, "a", "developer", str::cmp);
    assert_eq!((data.count, data.played, data.minutes), (3, 1, 60.0));
    assert_eq!((data.first, data.last), (Some(2018), Some(2024)));
    assert_eq!(data.genres, ["RPG", "Action", "Sport"]);
    assert_eq!(data.others, [2, 1]);
    assert_eq!(company(&index, "a", "publisher", str::cmp).others, [4]);
}

#[test]
fn generic_xbox_filter_matches_unknown_generation() {
    let rows = vec![
        json!({"devices":["Xbox"]}),
        json!({"devices":["XboxOne"]}),
        json!({"devices":["PC", "Xbox"]}),
        json!({"devices":["XboxOriginal"]}),
        json!({"devices":["Xbox360"]}),
    ];
    assert_eq!(
        filter(&rows, "all", &json!({"device":"Xbox"}), ""),
        vec![0, 2]
    );
    assert_eq!(
        filter(&rows, "all", &json!({"device":"XboxOriginal"}), ""),
        vec![3]
    );
    assert_eq!(
        filter(&rows, "all", &json!({"device":"Xbox360"}), ""),
        vec![4]
    );
}

#[test]
fn original_xbox_is_counted_and_accepts_old_release_dates() {
    let data = crate::model::open(json!({
        "games": [{"id":"original","name":"Original","devices":["XboxOriginal"]}],
        "mc": {"original":{"status":"ok","year":2002}}
    }))
    .unwrap();
    let index = crate::index::GameIndex::build(data);
    assert_eq!(index.view()["games"][0]["sus"], false);
    assert_eq!(
        crate::summary::summary(
            &index.rows,
            2027,
            1,
            &mut crate::calendar::Calendar::new(crate::calendar::utc_month_start)
        )
        .unwrap()["devices"]["XboxOriginal"],
        1
    );
}

#[test]
fn filters_compose_search_ownership_scores_devices_and_length() {
    let rows = rows();
    let filters = json!({"device":"PC","ownership":"owned","minUser":"8","min100":true,"genre":"Racing","maxHours":"10"});
    assert_eq!(filter(&rows, "unplayed", &filters, "极限"), vec![0]);
    assert_eq!(filter(&rows, "later", &json!({}), "alpha"), vec![0]);
    assert_eq!(
        filter(&rows, "played", &json!({"gpOnly":true}), ""),
        vec![1]
    );
    assert_eq!(
        filter(&rows, "all", &json!({"ownership":"notowned"}), ""),
        vec![1]
    );
    assert_eq!(
        filter(&rows, "all", &json!({"hideApps":true}), ""),
        vec![0, 1, 2]
    );
    assert_eq!(
        filter(&rows, "all", &json!({"minHours":"10"}), ""),
        Vec::<u32>::new()
    );
    assert_eq!(
        filter(&[] as &[Value], "all", &json!({}), ""),
        Vec::<u32>::new()
    );
}

#[test]
fn sort_keeps_missing_values_and_invalid_indices_last() {
    fn sort(rows: &[Value], indices: &mut [u32], key: &str, descending: bool) {
        indices.sort_by(|&a, &b| {
            compare(
                rows.get(a as usize).unwrap_or(&Value::Null),
                rows.get(b as usize).unwrap_or(&Value::Null),
                key,
                descending,
            )
        });
    }
    let rows = rows();
    let mut indices = [0, 1, 2, 99];
    sort(&rows, &mut indices, "user", false);
    assert_eq!(indices, [1, 0, 2, 99]);
    sort(&rows, &mut indices, "user", true);
    assert_eq!(indices, [0, 1, 2, 99]);
    sort(&rows, &mut indices, "lastPlayed", false);
    assert_eq!(indices, [2, 0, 1, 99]);
    sort(&rows, &mut indices, "acquired", true);
    assert_eq!(indices, [0, 1, 2, 99]);
}

#[test]
fn pick_and_weighted_draw_ignore_invalid_indices() {
    let rows = rows();
    for mood in ["gem", "short", "classic"] {
        assert_eq!(pick(&rows, &[0, 1, 2, 99], "all", mood), vec![0]);
    }
    assert_eq!(
        pick(&rows, &[0, 1, 2, 99], "later", "long"),
        Vec::<u32>::new()
    );
    assert_eq!(draw(&rows, &[99, 0, 2], 0.0), Some(0));
    assert_eq!(draw(&rows, &[99, 0, 2], 0.99999), Some(2));
    assert_eq!(draw(&rows, &[99], 0.5), None);
    assert_eq!(draw(&rows, &[0, 2], 1.1), None);
}

#[test]
fn similar_prefers_unplayed_genre_overlap_then_user_score() {
    let rows = vec![
        json!({"id":"source","genres":["Action","Racing"]}),
        json!({"id":"played","genres":["Action","Racing"],"user":10,"played":true}),
        json!({"id":"one","genres":["Action"],"user":9,"played":false}),
        json!({"id":"two","genres":["Action","Racing"],"user":7,"played":false}),
        json!({"id":"three","genres":["Action","Racing"],"user":8,"played":false}),
        json!({"id":"app","genres":["Action","Racing"],"type":"Application","user":10}),
        json!({"id":"unscored","genres":["Action","Racing"]}),
    ];
    assert_eq!(similar(&rows, "source"), vec![4, 3, 2, 1]);
    assert_eq!(similar(&rows, "missing"), Vec::<u32>::new());
}
