use serde_json::{Value, json};

pub(crate) fn valid_time(value: &Value) -> bool {
    value.as_u64().is_some_and(|ms| ms <= 8_640_000_000_000_000)
}

pub(crate) fn valid(data: &Value) -> bool {
    data.as_object().is_some_and(|o| o.is_empty())
        || (valid_time(&data["since"])
            && data["log"].as_array().is_some_and(|log| {
                log.iter().all(|entry| {
                    valid_time(&entry["at"])
                        && entry["changes"].as_array().is_some_and(|changes| {
                            changes.iter().all(|c| {
                                c["id"].as_str().is_some_and(crate::backup::safe_key)
                                    && c["name"].is_string()
                                    && c["added"].is_boolean()
                                    && ["minutes", "achievements", "points"]
                                        .iter()
                                        .all(|key| c[*key].is_u64())
                            })
                        })
                })
            }))
}

pub(crate) fn change(
    game: &Value,
    previous: Option<&Value>,
    time_unavailable: bool,
) -> Option<Value> {
    let old = previous.unwrap_or(&Value::Null);
    // Xbox omits play counters on untouched purchases. Missing counters on played games are unknown.
    let untouched = old["owned"] == true
        && old["played"] != true
        && old["lastPlayed"].is_null()
        && old["minutes"].is_null()
        && old["ach"].is_null()
        && game["played"] == true;
    let delta = |new: &Value, old: &Value| match (new.as_f64(), old.as_f64()) {
        (Some(a), Some(b)) => (a.round() as u64).saturating_sub(b.round() as u64),
        (Some(a), None) if untouched => a.round() as u64,
        _ => 0,
    };
    let minutes = if time_unavailable {
        0
    } else {
        delta(&game["minutes"], &old["minutes"])
    };
    let achievements = delta(&game["ach"]["cur"], &old["ach"]["cur"]);
    let points = delta(&game["ach"]["gs"], &old["ach"]["gs"]);
    if previous.is_some() && minutes == 0 && achievements == 0 && points == 0 {
        return None;
    }
    Some(
        json!({"id":game["id"], "name":game["name"], "added":previous.is_none(),
        "minutes":minutes, "achievements":achievements,"points":points}),
    )
}

pub(crate) fn record(snapshot: &Value, now: i64, changes: Vec<Value>) -> Value {
    let mut history = snapshot["activity"].clone();
    if history["log"].is_null() {
        history = json!({"since":snapshot["sync"]["libAt"].as_i64().unwrap_or(now), "log":[]});
    }
    let log = history["log"].as_array_mut().unwrap();
    log.push(json!({"at":now,"changes":changes}));
    history
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_observed_increases_count_towards_recaps() {
        let old = json!({"id":"p:A","name":"A","minutes":120,"ach":{"cur":3,"gs":45}});
        let game = json!({"id":"p:A","name":"A","minutes":144.0,"ach":{"cur":4,"gs":60}});
        let first = change(&game, None, false).unwrap();
        let started = json!({"played":true,"name":"A","id":"p:A","minutes":24.0,"ach":{"cur":1}});
        let fresh = change(&started, Some(&json!({"owned":true})), false).unwrap();
        assert_eq!(fresh["minutes"], 24);
        assert_eq!(fresh["achievements"], 1);
        assert_eq!(first["minutes"], 0);
        assert_eq!(first["added"], true);
        let diff = change(&game, Some(&old), false).unwrap();
        assert_eq!(diff["minutes"], 24);
        assert_eq!(diff["achievements"], 1);
        assert_eq!(diff["points"], 15);
        assert_eq!(change(&game, Some(&old), true).unwrap()["minutes"], 0);
        assert!(change(&old, Some(&game), false).is_none());
        let history = record(&json!({"sync":{"libAt":100}}), 200, vec![diff]);
        assert!(valid(&history));
        assert_eq!(history["since"], 100);
        assert!(!valid(
            &json!({"since":1,"log":[{"at":u64::MAX,"changes":[]}]})
        ));
        assert!(!valid(&json!({"since":1,"log":[{"at":2,"changes":[{}]}]})));
    }
}
