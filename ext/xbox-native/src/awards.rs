use std::collections::HashSet;

use serde_json::{Value, json};

fn id(row: &Value) -> Option<&str> {
    row.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

fn number(row: &Value, key: &str) -> Option<f64> {
    row.get(key).and_then(Value::as_f64)
}

fn value(row: &Value, key: &str) -> f64 {
    number(row, key).unwrap_or(0.0)
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn nonzero(row: &Value, key: &str) -> bool {
    number(row, key).is_some_and(|number| number != 0.0)
}

fn add_award(
    output: &mut Vec<Value>,
    rows: &[Value],
    key: &str,
    eligible: impl Fn(&Value) -> bool,
    score: impl Fn(&Value) -> (f64, f64),
) {
    let mut best: Option<(&str, (f64, f64))> = None;
    for row in rows {
        let Some(id) = id(row) else { continue };
        if !eligible(row) {
            continue;
        }
        let candidate = score(row);
        if best.is_none_or(|(_, previous)| {
            candidate.0 > previous.0 || (candidate.0 == previous.0 && candidate.1 > previous.1)
        }) {
            best = Some((id, candidate));
        }
    }
    if let Some((id, _)) = best {
        output.push(json!({"key": key, "id": id}));
    }
}

pub(crate) fn awards(rows: &[Value]) -> Value {
    let mut result = Vec::new();
    add_award(
        &mut result,
        rows,
        "stats.lifeConsumer",
        |row| flag(row, "hasMin"),
        |row| (value(row, "hrs"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.guiltyPleasure",
        |row| {
            flag(row, "played")
                && number(row, "user").is_some_and(|user| user < 7.0)
                && value(row, "hrs") >= 5.0
        },
        |row| (value(row, "hrs"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.everyoneLovesBut",
        |row| {
            number(row, "user").is_some_and(|user| user >= 8.3)
                && value(row, "votes") >= 100.0
                && flag(row, "touched")
                && flag(row, "hasMin")
                && value(row, "hrs") < 2.0
        },
        |row| (value(row, "user"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.hiddenGem",
        |row| {
            number(row, "user").is_some()
                && value(row, "votes") >= 15.0
                && value(row, "votes") < 200.0
        },
        |row| (value(row, "user"), -value(row, "votes")),
    );
    add_award(
        &mut result,
        rows,
        "stats.crowdFavourite",
        |row| nonzero(row, "votes"),
        |row| (value(row, "votes"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.mostDivisive",
        |row| {
            number(row, "user").is_some()
                && number(row, "meta").is_some()
                && value(row, "votes") >= 50.0
        },
        |row| ((value(row, "user") * 10.0 - value(row, "meta")).abs(), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.everest",
        |row| nonzero(row, "full"),
        |row| (value(row, "full"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.oneSitting",
        |row| nonzero(row, "plus") && number(row, "user").is_some_and(|user| user >= 7.0),
        |row| (-value(row, "plus"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.grandpa",
        |row| nonzero(row, "year") && !flag(row, "sus"),
        |row| (-value(row, "year"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.newborn",
        |row| nonzero(row, "year"),
        |row| (value(row, "year"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.mostPatient",
        |row| flag(row, "owned") && nonzero(row, "acq") && !flag(row, "touched"),
        |row| (-value(row, "acq"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.bullseye",
        |row| number(row, "prog").is_some_and(|progress| progress >= 100.0),
        |row| {
            (
                if nonzero(row, "full") {
                    value(row, "full")
                } else {
                    value(row, "hrs")
                },
                0.0,
            )
        },
    );
    add_award(
        &mut result,
        rows,
        "stats.overtime",
        |row| {
            flag(row, "hasMin")
                && nonzero(row, "full")
                && value(row, "hrs") > value(row, "full")
                && !flag(row, "sus")
        },
        |row| (value(row, "hrs") / value(row, "full"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.finestTaste",
        |row| flag(row, "played") && number(row, "user").is_some() && value(row, "votes") >= 50.0,
        |row| (value(row, "user"), 0.0),
    );
    add_award(
        &mut result,
        rows,
        "stats.numberOne",
        |row| nonzero(row, "rating"),
        |row| (value(row, "rating"), value(row, "hrs")),
    );
    if result.len() < 4 {
        result.clear();
    }
    Value::Array(result)
}

fn pick_score(row: &Value) -> f64 {
    value(row, "user") + (value(row, "votes").max(1.0).log10() / 4.0).min(1.0)
}

fn top_five<'a>(rows: impl Iterator<Item = &'a Value>) -> Vec<&'a Value> {
    let mut candidates: Vec<_> = rows.collect();
    candidates.sort_by(|left, right| pick_score(right).total_cmp(&pick_score(left)));
    candidates.truncate(5);
    candidates
}

pub(crate) fn picks(rows: &[Value]) -> Value {
    let pool: Vec<_> = rows
        .iter()
        .filter(|row| {
            id(row).is_some()
                && !flag(row, "played")
                && number(row, "user").is_some()
                && !flag(row, "sus")
        })
        .collect();
    if pool.len() < 3 {
        return json!([]);
    }
    let weekend = top_five(pool.iter().copied().filter(|row| {
        nonzero(row, "plus") && value(row, "plus") <= 12.0 && value(row, "votes") >= 30.0
    }));
    let long = top_five(pool.iter().copied().filter(|row| {
        nonzero(row, "plus") && value(row, "plus") >= 35.0 && value(row, "user") >= 7.8
    }));
    let used: HashSet<_> = weekend
        .iter()
        .chain(&long)
        .filter_map(|row| id(row))
        .collect();
    let gems = top_five(
        pool.iter()
            .copied()
            .filter(|row| flag(row, "owned") && id(row).is_some_and(|id| !used.contains(id))),
    );
    let mut result = Vec::new();
    for (key, group) in [
        ("stats.doneWeekend", weekend),
        ("stats.longWinterProject", long),
        ("stats.treasuresShelf", gems),
    ] {
        if !group.is_empty() {
            let ids: Vec<_> = group.into_iter().filter_map(id).collect();
            result.push(json!({"key": key, "ids": ids}));
        }
    }
    Value::Array(result)
}

#[cfg(test)]
#[path = "../tests/unit/awards.rs"]
mod tests;
