use crate::{
    activity,
    index::{GameIndex, Record, timestamp},
};
use nsh_core::prelude::*;
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};
use time::{Month, OffsetDateTime};

#[derive(JsObject)]
pub struct RecapReport {
    since: Option<f64>,
    observed: bool,
    achievements: f64,
    points: f64,
    added: usize,
    played: usize,
    finished: usize,
    favorite: Option<String>,
    library: Option<RecapLibrary>,
}

#[derive(JsObject)]
pub struct RecapLibrary {
    by_month: Vec<usize>,
    has_achievements: bool,
}

fn game_dates(record: &Record, row: &Value) -> [Option<i64>; 2] {
    // The index also uses a manual played mark as a sorting date. It is not a last play.
    let mut last = row["last"].as_i64();
    if last.is_some() && last == record.fields["marks"]["played"].as_i64() {
        last = timestamp(&record.game["lastPlayed"]);
    }
    // A numeric zero means absent; an explicit epoch date string is valid.
    [
        last.filter(|&at| at != 0 || record.game["lastPlayed"].is_string()),
        row["acq"]
            .as_i64()
            .filter(|&at| at != 0 || record.game["acquired"].is_string()),
    ]
}

fn utc(at: i64) -> Option<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp(at.div_euclid(1000)).ok()
}

pub(crate) fn years(
    index: &GameIndex,
    current: i32,
    mut local_year: impl FnMut(f64) -> Result<i32, String>,
) -> Result<Vec<i32>, String> {
    let mut years = BTreeSet::from([current]);
    let history = activity::log(index)
        .iter()
        .filter_map(|entry| entry["at"].as_i64());
    let games = index
        .records
        .iter()
        .zip(index.rows.iter())
        .flat_map(|(record, row)| {
            let [last, acquired] = game_dates(record, row);
            [
                record.fields["marks"]["statusAt"]
                    .as_i64()
                    .filter(|&at| at != 0),
                last,
                acquired,
            ]
            .into_iter()
            .flatten()
        });
    for at in history.chain(games) {
        // Only timestamps adjacent to New Year need the runtime's local time zone.
        let year = match utc(at) {
            Some(date)
                if !matches!(
                    (date.month(), date.day()),
                    (Month::January, 1) | (Month::December, 31)
                ) =>
            {
                date.year()
            }
            _ => local_year(at as f64)?,
        };
        years.insert(year);
    }
    for order in index.orders.iter() {
        if let Some(date) = order["orderDate"]
            .as_i64()
            .filter(|&at| at != 0)
            .and_then(utc)
        {
            years.insert(date.year());
        }
    }
    Ok(years.into_iter().collect())
}

// Two local midnights select a month. Thirteen keep all annual buckets DST-aware.
pub(crate) fn report(index: &GameIndex, bounds: &[f64]) -> Result<RecapReport, String> {
    if !matches!(bounds.len(), 2 | 13)
        || !bounds.iter().all(|n| n.is_finite())
        || bounds.windows(2).any(|w| w[0] >= w[1])
    {
        return Err("Invalid recap period".into());
    }
    let period = bounds[0]..bounds[bounds.len() - 1];
    let since = index.rest["activity"]["since"].as_f64();
    let owned = index.meta["statsPrefs"]["scope"] == "owned";
    let mut observed = false;
    let mut added = HashSet::new();
    let mut played = HashSet::new();
    let mut achievements = 0.0;
    let mut points = 0.0;
    for entry in activity::log(index) {
        let Some(at) = entry["at"].as_f64().filter(|at| period.contains(at)) else {
            continue;
        };
        let changes = activity::deltas(entry);
        // The initial snapshot is not an observation, but a later empty sync is.
        observed |= Some(at) != since || !changes.is_empty();
        for change in changes {
            let Some(id) = change["id"].as_str() else {
                continue;
            };
            if owned
                && index
                    .get(id)
                    .is_none_or(|(_, record)| record.game["owned"] == false)
            {
                continue;
            }
            if change["added"] == true {
                added.insert(id);
            }
            let earned = change["achievements"].as_f64().unwrap_or_default();
            let score = change["points"].as_f64().unwrap_or_default();
            if earned != 0.0
                || score != 0.0
                || change["minutes"].as_f64().unwrap_or_default() != 0.0
            {
                played.insert(id);
            }
            achievements += earned;
            points += score;
        }
    }
    let fallback = bounds.len() == 13 && !observed;
    let mut by_month = [0; 12];
    let mut has_achievements = false;
    let mut finished = 0;
    let mut favorite = None;
    let mut best = 0.0;
    for (i, row) in index.rows.iter().enumerate() {
        if owned && row["owned"] == false {
            continue;
        }
        let id = row["id"].as_str().unwrap_or_default();
        let record = &index.records[i];
        if fallback {
            let [last, acquired] = game_dates(record, row);
            if acquired.is_some_and(|at| period.contains(&(at as f64))) {
                added.insert(id);
            }
            if let Some(at) = last.map(|at| at as f64).filter(|at| period.contains(at)) {
                played.insert(id);
                by_month[bounds[1..].partition_point(|&end| end <= at)] += 1;
                if let Some(cur) = row["ach"]["cur"].as_f64() {
                    has_achievements = true;
                    achievements += cur;
                    points += row["ach"]["gs"].as_f64().unwrap_or_default();
                }
            }
        }
        if row["status"] == "finished"
            && record.fields["marks"]["statusAt"]
                .as_f64()
                .is_some_and(|at| period.contains(&at))
        {
            played.insert(id);
            finished += 1;
        }
        let rating = row["rating"].as_f64().unwrap_or_default();
        if rating > best && played.contains(id) {
            best = rating;
            favorite = Some(i);
        }
    }
    let library =
        (fallback && (!added.is_empty() || by_month.iter().any(|&n| n != 0))).then(|| {
            RecapLibrary {
                by_month: by_month.to_vec(),
                has_achievements,
            }
        });
    Ok(RecapReport {
        since,
        observed,
        achievements,
        points,
        added: added.len(),
        played: played.len(),
        finished,
        favorite: favorite.map(|i| index.display(i).to_owned()),
        library,
    })
}

#[cfg(test)]
#[path = "../tests/unit/recap.rs"]
mod tests;
