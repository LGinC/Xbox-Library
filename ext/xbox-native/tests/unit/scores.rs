use super::*;

#[test]
fn refreshes_missing_genres_and_skips_manual_lengths_and_non_games() {
    let now = 80 * DAY;
    let mut data = json!({
        "games":[{"id":"a","name":"Ori"},{"id":"b","name":"App","type":"App"}],
        "mc":{"a":{"status":"ok","ts":now}},
        "hltb":{"a":{"status":"ok","ts":now}}
    });
    let jobs = plan(&GameIndex::build(data.clone()), false, None, now);
    assert_eq!(jobs.len(), 1);
    assert!(jobs[0].scores && !jobs[0].lengths);
    data["mc"]["a"]["genres"] = json!([]);
    assert!(plan(&GameIndex::build(data.clone()), false, None, now).is_empty());
    let jobs = plan(&GameIndex::build(data.clone()), false, None, now + 15 * DAY);
    assert!(jobs[0].scores && !jobs[0].lengths);
    assert!(plan(&GameIndex::build(data.clone()), false, None, now + 31 * DAY)[0].lengths);
    data["hltb"]["a"]["manual"] = json!(true);
    assert!(!plan(&GameIndex::build(data.clone()), true, None, now)[0].lengths);
    assert!(plan(&GameIndex::build(data.clone()), true, Some("b"), now).is_empty());
}

#[test]
fn transient_errors_preserve_a_previous_good_match() {
    let mut entry = json!({"status":"ok","user":8.2,"ts":10});
    update(&mut entry, Err("HTTP 403".into()));
    assert_eq!(entry["ts"], 10);
    assert_eq!(entry["user"], 8.2);
}
