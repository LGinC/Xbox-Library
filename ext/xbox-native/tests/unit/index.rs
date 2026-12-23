use super::*;

#[test]
fn manual_play_state_precedes_thresholds_and_history() {
    let game = json!({"id":"1","name":"Halo","played":true,"minutes":119});
    let mut data = json!({"settings":{"rule":true,"minHours":2,"minPct":1},"marks":{}});
    assert_eq!(row(&game, &data)["played"], false);
    data["marks"]["1"] = json!({"played":123});
    assert_eq!(row(&game, &data)["played"], true);
    data["settings"]["rule"] = json!(false);
    data["marks"]["1"] = json!({"unplayed":124});
    assert_eq!(row(&game, &data)["played"], false);
}

#[test]
fn reads_release_date_and_midnight_utc() {
    assert_eq!(timestamp(&json!("2020-01-01")), Some(1577836800000));
    assert_eq!(
        timestamp(&json!("2020-01-01T08:00:00+08:00")),
        Some(1577836800000)
    );
    assert_eq!(timestamp(&json!("not a date")), None);
}
