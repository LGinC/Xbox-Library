use super::*;
use time::{Date, Month};

fn timestamp(year: i32, month: Month, day: u8) -> i64 {
    Date::from_calendar_date(year, month, day)
        .unwrap()
        .midnight()
        .assume_utc()
        .unix_timestamp()
        * 1_000
}

fn utc_summary(rows: &[impl std::borrow::Borrow<Value>], year: i32, month: u32) -> Value {
    summary(
        rows,
        year,
        month,
        &mut Calendar::new(crate::calendar::utc_month_start),
    )
    .unwrap()
}

#[test]
fn empty_summary_has_twenty_four_months() {
    let result = utc_summary(&[] as &[Value], 2026, 1);
    assert_eq!(result["played"], 0);
    assert_eq!(result["ratings"], json!([]));
    assert_eq!(result["devices"], json!({}));
    assert_eq!(result["scores"], json!([0, 0, 0, 0, 0]));
    assert_eq!(result["averages"], json!([null, null, null]));
    assert!(result["playedAvg"].is_null());
    assert!(result["unplayedAvg"].is_null());
    assert_eq!(result["top"], json!([]));
    assert_eq!(result["gaps"], json!([]));
    assert_eq!(result["topGenres"], json!([]));
    assert_eq!(result["months"].as_array().unwrap().len(), 24);
    assert_eq!(result["months"][0]["label"], "2024/02");
    assert_eq!(result["months"][23]["label"], "2026/01");
}

#[test]
fn unknown_totals_do_not_turn_partial_counts_into_a_library_total() {
    let rows = [
        json!({"ach":{"cur":6,"total":0,"gs":60,"gsTotal":1000}}),
        json!({"ach":{"cur":1,"total":20}}),
    ];
    let result = utc_summary(&rows, 2026, 1);
    assert_eq!(result["unlocked"].as_f64(), Some(7.0));
    assert!(result["achievements"].is_null());
}

#[test]
fn combines_summary_and_report_groups() {
    let rows = vec![
        json!({"id":"a","played":true,"owned":true,"later":1,"marked":timestamp(2026,Month::February,1),"last":timestamp(2026,Month::March,1),"acq":timestamp(2024,Month::May,1),"minutes":150,"hrs":2.5,"plus":20,"main":5,"genres":["Action","RPG"],"user":8.4,"meta":90,"rating":9,"year":2020,"devices":["PC","Win32","XboxSeries"],"ach":{"cur":4,"total":10,"gs":50,"gsTotal":100},"prog":50}),
        json!({"id":"b","played":false,"owned":true,"minutes":0,"plus":40,"genres":["RPG"],"year":2017,"sus":true,"devices":["XboxSeries"],"ach":{"cur":20,"total":20,"gs":100,"gsTotal":100},"prog":100,"completed":true}),
        json!({"id":"c","played":true,"owned":false,"last":timestamp(2026,Month::March,2),"minutes":50,"hrs":50.0/60.0,"genres":["Action"],"user":7,"devices":["PC"]}),
    ];
    let result = utc_summary(&rows, 2026, 3);
    assert_eq!(
        (
            result["played"].as_u64(),
            result["later"].as_u64(),
            result["month"].as_u64()
        ),
        (Some(2), Some(1), Some(1))
    );
    assert_eq!(
        (
            result["backlog"].as_u64(),
            result["known"].as_u64(),
            result["hours"].as_f64()
        ),
        (Some(1), Some(1), Some(40.0))
    );
    assert_eq!(result["minutes"].as_f64(), Some(200.0));
    assert_eq!(result["unlocked"].as_f64(), Some(24.0));
    assert_eq!(result["achievements"].as_f64(), Some(30.0));
    assert_eq!(result["genres"], json!({"Action":2,"RPG":2}));
    assert_eq!(result["purchases"], json!({"2024":1}));
    assert_eq!(result["time"], json!([1, 1, 0, 0]));
    assert_eq!(result["ratings"][0]["id"], "a");
    assert_eq!(result["ratings"][0]["meta"].as_f64(), Some(9.0));
    assert_eq!(result["ratings"][0]["mine"], 9);
    assert_eq!(result["devices"], json!({"PC":2,"XboxSeries":2}));
    assert_eq!(result["eras"], json!({"2020":1}));
    assert_eq!(result["months"][23]["value"], 2);
    assert_eq!(result["scores"], json!([0, 0, 1, 1, 0]));
    assert_eq!(result["lengths"], json!([0, 1, 0, 0]));
    assert_eq!(
        (result["gs"].as_f64(), result["possible"].as_f64()),
        (Some(150.0), Some(200.0))
    );
    assert_eq!(
        (result["half"].as_u64(), result["completed"].as_u64()),
        (Some(2), Some(1))
    );
}

#[test]
fn score_and_length_boundaries_are_grouped_correctly() {
    let rows = [5.9, 6.0, 7.0, 8.0, 9.0, 10.0]
        .into_iter()
        .enumerate()
        .map(|(index, score)| {
            let hours = [4.9, 5.0, 10.0, 20.0, 0.0, 0.0][index];
            json!({"user":score,"main":10,"hrs":hours,"minutes":if index < 4 { 1 } else { 0 }})
        })
        .collect::<Vec<_>>();
    let result = utc_summary(&rows, 2026, 12);
    assert_eq!(result["scores"], json!([1, 1, 1, 1, 2]));
    assert_eq!(result["lengths"], json!([1, 1, 1, 1]));
}

#[test]
fn month_window_excludes_future_dates() {
    let rows = vec![
        json!({"last":timestamp(2024,Month::April,1)}),
        json!({"last":timestamp(2024,Month::March,31)}),
        json!({"last":timestamp(2026,Month::April,1)}),
        json!({"last":timestamp(2026,Month::March,1),"played":true}),
    ];
    let result = utc_summary(&rows, 2026, 3);
    assert_eq!(result["months"][0], json!({"label":"2024/04","value":1}));
    assert_eq!(result["months"][23], json!({"label":"2026/03","value":1}));
    assert_eq!(result["month"], 1);
}

#[test]
fn computes_rankings_and_paired_averages() {
    let rows = vec![
        json!({"id":"a","played":true,"owned":null,"touched":true,"minutes":120,"user":8,"meta":90,"rating":7,"genres":["Z","A"]}),
        json!({"id":"b","played":false,"owned":false,"minutes":240,"user":6,"meta":70,"rating":5,"genres":["Z","B"]}),
        json!({"id":"c","played":true,"owned":true,"touched":true,"minutes":60,"user":10,"rating":0,"genres":["C","A"]}),
        json!({"id":"d","played":false,"owned":true,"minutes":0,"meta":90,"genres":["B"]}),
    ];
    let result = utc_summary(&rows, 2026, 1);
    assert_eq!(
        (
            result["count"].as_u64(),
            result["owned"].as_u64(),
            result["touched"].as_u64()
        ),
        (Some(4), Some(3), Some(2))
    );
    assert_eq!(
        result["averages"]
            .as_array()
            .unwrap()
            .iter()
            .map(Value::as_f64)
            .collect::<Vec<_>>(),
        vec![Some(7.0), Some(8.0), Some(4.0)]
    );
    assert_eq!(result["playedAvg"].as_f64(), Some(9.0));
    assert_eq!(result["unplayedAvg"].as_f64(), Some(6.0));
    assert_eq!(
        result["top"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["b", "a", "c"]
    );
    assert_eq!(
        result["gaps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["a", "b"]
    );
    assert_eq!(result["gaps"][0]["meta"].as_f64(), Some(9.0));
    assert_eq!(result["gaps"][0]["gap"].as_f64(), Some(1.0));
    assert_eq!(
        result["topGenres"],
        json!([
            {"label":"Z","value":2}, {"label":"A","value":2}, {"label":"B","value":2}, {"label":"C","value":1}
        ])
    );
}

#[test]
fn truncates_top_lists_and_keeps_ties_stable() {
    let rows = (0..8).map(|index| json!({"id":index,"minutes":60,"user":6,"meta":80,"genres":[format!("G{index}")]})).collect::<Vec<_>>();
    let result = utc_summary(&rows, 2026, 1);
    assert_eq!(result["top"].as_array().unwrap().len(), 5);
    assert_eq!(result["gaps"].as_array().unwrap().len(), 5);
    assert_eq!(result["topGenres"].as_array().unwrap().len(), 6);
    assert_eq!(result["top"][4]["id"], 4);
    assert_eq!(result["gaps"][4]["id"], 4);
    assert_eq!(result["topGenres"][5]["label"], "G5");
}

#[test]
fn extended_statistics_cover_all_backlog_lists_and_personal_ratings() {
    let rows = vec![
        json!({"id":"a","owned":true,"played":false,"later":1000,"rating":9,"user":7.5,"plus":10}),
        json!({"id":"b","owned":false,"played":false,"later":2000,"rating":4,"user":8.5,"plus":50}),
        json!({"id":"c","owned":true,"played":false,"user":8}),
        json!({"id":"d","owned":true,"played":true,"later":500,"rating":10,"user":8.5,"plus":30}),
        json!({"id":"e","owned":true,"played":false,"rating":0,"plus":0}),
    ];
    let result = utc_summary(&rows, 2026, 1);
    assert_eq!(
        result["backlogs"]["backlog"],
        json!({"count":3,"known":1,"hours":10.0})
    );
    assert_eq!(
        result["backlogs"]["later"],
        json!({"count":2,"known":2,"hours":60.0})
    );
    assert_eq!(
        result["backlogs"]["good"],
        json!({"count":2,"known":1,"hours":50.0})
    );
    assert_eq!(
        result["backlogs"]["all"],
        json!({"count":4,"known":2,"hours":60.0})
    );
    let mine = &result["personalRatings"];
    assert_eq!(mine["count"], 3);
    assert_eq!(mine["distribution"], json!([0, 0, 0, 1, 0, 0, 0, 0, 1, 1]));
    assert_eq!(mine["higher"][0]["id"], "a");
    assert_eq!(mine["higher"][1]["id"], "d");
    assert_eq!(mine["lower"][0]["id"], "b");
    assert!(mine["correlation"].is_null());
    let later = &result["laterInfo"];
    assert_eq!(
        (
            later["count"].as_u64(),
            later["open"].as_u64(),
            later["known"].as_u64()
        ),
        (Some(3), Some(2), Some(2))
    );
    assert_eq!(
        (later["short"].as_u64(), later["long"].as_u64()),
        (Some(1), Some(1))
    );
    assert_eq!(later["average"].as_f64(), Some(8.0));
    assert_eq!(later["libraryAverage"].as_f64(), Some(8.125));
    assert_eq!(later["oldest"]["id"], "a");
    assert_eq!(later["suggestion"]["id"], "b");
}

#[test]
fn extended_statistics_handle_missing_lengths_scores_and_empty_lists() {
    let rows = vec![
        json!({"id":"a","played":false,"later":1000,"rating":7}),
        json!({"id":"b","played":true,"later":500,"rating":11,"user":9,"plus":8}),
    ];
    let result = utc_summary(&rows, 2026, 1);
    assert_eq!(
        result["backlogs"]["good"],
        json!({"count":0,"known":0,"hours":0.0})
    );
    assert_eq!(
        result["backlogs"]["later"],
        json!({"count":1,"known":0,"hours":0.0})
    );
    assert_eq!(result["personalRatings"]["count"], 1);
    assert!(result["personalRatings"]["crowdAverage"].is_null());
    assert_eq!(result["personalRatings"]["higher"], json!([]));
    assert!(result["laterInfo"]["average"].is_null());
    assert!(result["laterInfo"]["suggestion"].is_null());
    assert_eq!(result["laterInfo"]["oldest"]["id"], "a");
}

#[test]
fn personal_rating_correlation_handles_ties_and_small_samples() {
    let values = [1, 2, 2, 4, 5];
    let rows = values
        .iter()
        .map(|&value| json!({"rating":value,"user":value}))
        .collect::<Vec<_>>();
    assert_eq!(
        utc_summary(&rows, 2026, 1)["personalRatings"]["correlation"].as_f64(),
        Some(1.0)
    );
    let inverse = values
        .iter()
        .map(|&value| json!({"rating":value,"user":6-value}))
        .collect::<Vec<_>>();
    assert_eq!(
        utc_summary(&inverse, 2026, 1)["personalRatings"]["correlation"].as_f64(),
        Some(-1.0)
    );
    let no_variance = values
        .iter()
        .map(|&value| json!({"rating":1,"user":value}))
        .collect::<Vec<_>>();
    assert!(utc_summary(&no_variance, 2026, 1)["personalRatings"]["correlation"].is_null());
    assert!(utc_summary(&rows[..4], 2026, 1)["personalRatings"]["correlation"].is_null());
}

#[test]
fn month_and_purchase_year_use_local_boundaries() {
    let midnight = timestamp(2027, Month::January, 1);
    for (offset, at, year, month) in [
        (8, midnight - 4 * 3_600_000, 2027, 1),
        (-8, midnight + 4 * 3_600_000, 2026, 12),
    ] {
        let rows = [json!({"played":true,"marked":at,"last":at,"acq":at})];
        let mut calendar = Calendar::new(|year, month| {
            crate::calendar::utc_month_start(year, month)
                .map(|at| at - f64::from(offset) * 3_600_000.0)
        });
        let result = summary(&rows, year, month, &mut calendar).unwrap();
        assert_eq!(result["month"], 1);
        assert_eq!(result["months"][23]["value"], 1);
        assert_eq!(
            result["purchases"]
                .as_object()
                .unwrap()
                .get(&year.to_string())
                .and_then(Value::as_u64),
            Some(1)
        );
    }
    let rows = [json!({"played":true,"last":midnight})];
    let mut failing = Calendar::new(|_, _| Err("calendar failed".into()));
    assert!(summary(&rows, 2027, 1, &mut failing).is_err());
}
