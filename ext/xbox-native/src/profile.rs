use crate::truthy;
use serde_json::{Value, json};
use std::collections::HashSet;

fn number(row: &Value, key: &str) -> Option<f64> {
    row.get(key)
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str()?.parse::<f64>().ok())
        })
        .filter(|value| value.is_finite())
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).is_some_and(truthy)
}

fn average(values: &[f64], minimum: usize) -> Option<f64> {
    (values.len() >= minimum).then(|| values.iter().sum::<f64>() / values.len() as f64)
}

fn share(rows: &[&Value], minimum: usize, predicate: impl Fn(&Value) -> bool) -> Option<f64> {
    (rows.len() >= minimum)
        .then(|| rows.iter().filter(|row| predicate(row)).count() as f64 / rows.len() as f64)
}

fn score(value: Option<f64>, offset: f64, range: f64) -> f64 {
    value
        .map(|value| ((value - offset) / range).clamp(0.0, 1.0))
        .unwrap_or(0.0)
}

fn grade(value: f64, thresholds: [f64; 4]) -> u8 {
    thresholds
        .iter()
        .position(|threshold| value >= *threshold)
        .map(|index| 5 - index as u8)
        .unwrap_or(1)
}

pub(crate) fn profile(rows: &[Value], year: i32) -> Value {
    let all: Vec<&Value> = rows.iter().collect();
    let played: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|row| flag(row, "played"))
        .collect();
    let touched: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|row| flag(row, "touched"))
        .collect();
    let owned: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|row| row.get("owned") != Some(&Value::Bool(false)))
        .collect();
    let timed: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|row| flag(row, "hasMin"))
        .collect();
    let later: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|row| flag(row, "later"))
        .collect();
    let progress: Vec<f64> = touched
        .iter()
        .filter_map(|row| number(row, "prog"))
        .collect();
    let total_hours = all
        .iter()
        .map(|row| number(row, "hrs").unwrap_or(0.0))
        .sum::<f64>();

    let backlog = share(&owned, 8, |row| !flag(row, "played"));
    let average_progress = average(&progress, 5);
    let mut hours: Vec<f64> = timed
        .iter()
        .map(|row| number(row, "hrs").unwrap_or(0.0))
        .collect();
    hours.sort_by(|left, right| right.total_cmp(left));
    let top_three = (hours.len() >= 6 && total_hours != 0.0)
        .then(|| hours.iter().take(3).sum::<f64>() / total_hours);
    let with_lengths: Vec<&Value> = played
        .iter()
        .copied()
        .filter(|row| number(row, "plus").is_some())
        .collect();
    let long = share(&with_lengths, 6, |row| {
        number(row, "plus").is_some_and(|value| value >= 40.0)
    });
    let short = share(&with_lengths, 6, |row| {
        number(row, "plus").is_some_and(|value| value <= 10.0)
    });
    let scored_played: Vec<&Value> = played
        .iter()
        .copied()
        .filter(|row| number(row, "user").is_some())
        .collect();
    let taste = average(
        &scored_played
            .iter()
            .filter_map(|row| number(row, "user"))
            .collect::<Vec<_>>(),
        5,
    );
    let library_average = average(
        &all.iter()
            .filter_map(|row| number(row, "user"))
            .collect::<Vec<_>>(),
        5,
    );
    let dated: Vec<&Value> = played
        .iter()
        .copied()
        .filter(|row| number(row, "year").is_some_and(|value| value != 0.0))
        .collect();
    let old = share(&dated, 6, |row| {
        number(row, "year").is_some_and(|value| value <= 2012.0)
    });
    let new = share(&dated, 6, |row| {
        number(row, "year").is_some_and(|value| value >= f64::from(year) - 2.0)
    });
    let game_pass = share(&touched, 6, |row| {
        row.get("owned") == Some(&Value::Bool(false))
    });
    let touched_timed: Vec<&Value> = touched
        .iter()
        .copied()
        .filter(|row| flag(row, "hasMin"))
        .collect();
    let tasting = share(&touched_timed, 6, |row| {
        number(row, "hrs").unwrap_or(0.0) < 2.0
    });
    let cult = share(&scored_played, 6, |row| {
        number(row, "votes").unwrap_or(0.0) < 150.0
            && number(row, "user").is_some_and(|value| value >= 7.5)
    });
    let both: Vec<&Value> = played
        .iter()
        .copied()
        .filter(|row| number(row, "user").is_some() && number(row, "meta").is_some())
        .collect();
    let rebel = (both.len() >= 6).then(|| {
        let weight = |row: &Value| number(row, "hrs").unwrap_or(0.0).max(1.0);
        both.iter()
            .map(|row| {
                (number(row, "user").unwrap() * 10.0 - number(row, "meta").unwrap()) * weight(row)
            })
            .sum::<f64>()
            / both.iter().map(|row| weight(row)).sum::<f64>()
    });

    let gourmet = score(taste, 7.2, 1.0)
        * if taste
            .zip(library_average)
            .is_some_and(|(taste, library)| taste > library)
        {
            1.0
        } else {
            0.6
        };
    let mut types = vec![
        ("stats.hoardingDragon", score(backlog, 0.3, 0.4)),
        ("stats.completionist", score(average_progress, 25.0, 45.0)),
        ("stats.devotedOne", score(top_three, 0.3, 0.4)),
        ("stats.marathoner", score(long, 0.2, 0.4)),
        ("stats.snacker", score(short, 0.3, 0.4)),
        ("stats.gourmet", gourmet),
        ("stats.nostalgiaHunter", score(old, 0.15, 0.35)),
        ("stats.hypeChaser", score(new, 0.15, 0.35)),
        ("stats.gamePassExplorer", score(game_pass, 0.3, 0.4)),
        ("stats.taster", score(tasting, 0.3, 0.4)),
        ("stats.cultHunter", score(cult, 0.08, 0.22)),
        ("stats.voicePeople", score(rebel, 2.0, 8.0)),
        (
            "stats.criticsFriend",
            score(rebel.map(|value| -value), 2.0, 8.0),
        ),
    ];
    types.sort_by(|left, right| right.1.total_cmp(&left.1));
    let kind = types
        .first()
        .filter(|item| item.1 > 0.15)
        .map(|item| item.0)
        .unwrap_or("stats.balancedPlayer");
    let traits: Vec<&str> = types
        .iter()
        .filter(|item| item.0 != kind && item.1 >= 0.25)
        .take(3)
        .map(|item| item.0)
        .collect();

    let gamerscore = all
        .iter()
        .filter_map(|row| row.get("ach"))
        .map(|ach| number(ach, "gs").unwrap_or(0.0))
        .sum::<f64>();
    let completion_count = all
        .iter()
        .filter(|row| number(row, "prog").is_some_and(|value| value >= 100.0))
        .count();
    let rated_count = all.iter().filter(|row| flag(row, "rating")).count();
    let achievement_xp = if gamerscore != 0.0 {
        gamerscore / 5.0
    } else {
        progress.iter().sum::<f64>() * 2.0
    };
    let xp = (total_hours * 10.0
        + played.len() as f64 * 40.0
        + achievement_xp
        + completion_count as f64 * 150.0
        + rated_count as f64 * 20.0)
        .max(0.0)
        .round() as u64;
    let level = ((xp as f64 / 50.0).sqrt().floor() as u64).saturating_add(1);

    let mut grades = Vec::new();
    let mut add_grade = |key: &str, value: Option<f64>, thresholds| {
        if let Some(value) = value {
            grades.push(json!({"key": key, "grade": grade(value, thresholds)}));
        }
    };
    add_grade("stats.taste", taste, [8.2, 7.6, 7.0, 6.3]);
    add_grade(
        "stats.finishing",
        average_progress,
        [60.0, 40.0, 25.0, 12.0],
    );
    add_grade(
        "stats.backlogDiscipline",
        backlog.map(|value| 1.0 - value),
        [0.85, 0.7, 0.55, 0.4],
    );
    let genres: HashSet<&str> = played
        .iter()
        .filter_map(|row| row.get("genres").and_then(Value::as_array))
        .flatten()
        .filter_map(Value::as_str)
        .filter(|genre| !genre.is_empty())
        .collect();
    add_grade(
        "stats.variety",
        (!genres.is_empty()).then_some(genres.len() as f64),
        [14.0, 9.0, 6.0, 3.0],
    );
    let mut played_hours: Vec<f64> = played
        .iter()
        .filter(|row| flag(row, "hasMin"))
        .map(|row| number(row, "hrs").unwrap_or(0.0))
        .collect();
    played_hours.sort_by(f64::total_cmp);
    let median = if played_hours.is_empty() {
        None
    } else {
        let middle = played_hours.len() / 2;
        Some(if played_hours.len().is_multiple_of(2) {
            (played_hours[middle - 1] + played_hours[middle]) / 2.0
        } else {
            played_hours[middle]
        })
    };
    add_grade("stats.patience", median, [15.0, 8.0, 4.0, 2.0]);
    add_grade(
        "stats.keepingPromises",
        share(&later, 1, |row| flag(row, "touched")),
        [0.6, 0.45, 0.3, 0.15],
    );
    json!({"kind": kind, "traits": traits, "xp": xp, "level": level, "progress": (xp as f64 / 50.0 - ((level-1) as f64).powi(2)) / (2.0 * level as f64 - 1.0), "grades": grades})
}

#[cfg(test)]
#[path = "../tests/unit/profile.rs"]
mod tests;
