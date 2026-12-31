use std::borrow::Borrow;
use std::cmp::Ordering;
use std::collections::HashSet;

use nsh_core::prelude::JsObject;
use serde_json::Value;

use crate::matching::normalize;

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|value| value.trim().parse().ok()))
        .filter(|value| value.is_finite())
}

fn later(row: &Value) -> bool {
    crate::truthy(&row["later"])
}

fn flag(value: &Value) -> bool {
    value.as_bool().unwrap_or(false)
}

fn game(row: &Value) -> bool {
    row["type"]
        .as_str()
        .is_none_or(|kind| kind.is_empty() || kind == "Game")
}

fn contains(row: &Value, field: &str, wanted: &str) -> bool {
    row[field]
        .as_array()
        .is_some_and(|values| values.iter().any(|value| value.as_str() == Some(wanted)))
}

fn collection(row: &Value, name: &str, now: i64) -> bool {
    const DAY: i64 = 86_400_000;
    let last = row["last"].as_i64();
    match name {
        "picks" => {
            !flag(&row["played"])
                && game(row)
                && number(&row["meta"])
                    .or_else(|| number(&row["user"]).map(|score| score * 10.0))
                    .is_some_and(|score| score >= 80.0)
        }
        "weekend" => {
            !flag(&row["played"])
                && chinese(row)
                && number(&row["plus"]).is_some_and(|h| h > 0.0 && h <= 10.0)
        }
        "gems" => {
            !flag(&row["played"])
                && flag(&row["owned"])
                && number(&row["user"]).is_some_and(|s| s >= 8.5)
        }
        "almost" => number(&row["prog"]).is_some_and(|p| (90.0..100.0).contains(&p)),
        "dust" => {
            flag(&row["owned"])
                && !flag(&row["touched"])
                && !flag(&row["played"])
                && row["acq"].as_i64().is_some_and(|t| t <= now - 365 * DAY)
        }
        "replay" => {
            number(&row["rating"]).is_some_and(|n| n >= 9.0)
                && last.is_some_and(|t| t <= now - 180 * DAY)
        }
        "recent" => last.is_some_and(|t| (now - 30 * DAY..=now).contains(&t)),
        _ => true,
    }
}

fn chinese(row: &Value) -> bool {
    contains(row, "languages", "hans") || contains(row, "languages", "hant")
}

pub(crate) fn filter(
    rows: &[impl Borrow<Value>],
    view: &str,
    filters: &Value,
    query: &str,
) -> Vec<u32> {
    matching(
        rows.iter().enumerate().map(|(i, r)| (i, r.borrow())),
        view,
        filters,
        query,
    )
}

pub(crate) fn matching<'a>(
    rows: impl Iterator<Item = (usize, &'a Value)>,
    view: &str,
    filters: &Value,
    query: &str,
) -> Vec<u32> {
    let query = normalize(query);
    let now = time::OffsetDateTime::now_utc().unix_timestamp() * 1000;
    let min_user = number(&filters["minUser"]).unwrap_or(0.0);
    let min_hours = number(&filters["minHours"]).unwrap_or(0.0);
    let max_hours = number(&filters["maxHours"]).unwrap_or(0.0);
    rows.filter_map(|(index, row)| {
        let played = flag(&row["played"]);
        if (view == "later" && !later(row))
            || (view == "played" && !played)
            || (view == "unplayed" && played)
        {
            return None;
        }
        let owned = row["owned"].as_bool();
        let language = filters["language"].as_str().unwrap_or_default();
        let status = filters["status"].as_str().unwrap_or_default();
        let issues = filters["issues"].as_str().unwrap_or_default();
        let tag = filters["tag"].as_str().unwrap_or_default();
        if !collection(row, filters["collection"].as_str().unwrap_or_default(), now)
            || (!tag.is_empty() && !contains(row, "tags", tag))
            || !match language {
                "" => true,
                "unknown" => row["languages"].as_array().is_none_or(Vec::is_empty),
                "zh" => chinese(row),
                _ => contains(row, "languages", language),
            }
            || !match status {
                "" => true,
                "new" => !played,
                "perfect" => flag(&row["completed"]),
                _ => row["status"] == status,
            }
            || !match issues {
                "" => true,
                "all" => flag(&row["sus"]) || flag(&row["unmatched"]) || flag(&row["error"]),
                "suspect" => flag(&row["sus"]),
                _ => flag(&row[issues]),
            }
        {
            return None;
        }
        match filters["ownership"].as_str() {
            Some("owned") if owned != Some(true) => return None,
            Some("notowned") if owned != Some(false) => return None,
            _ => {}
        }
        if (flag(&filters["gpOnly"]) && !flag(&row["gamePass"]))
            || (flag(&filters["hideApps"]) && !game(row))
        {
            return None;
        }
        if let Some(device) = filters["device"]
            .as_str()
            .filter(|device| !device.is_empty())
        {
            let matches = row["devices"].as_array().is_some_and(|devices| {
                devices.iter().any(|value| {
                    let value = value.as_str().unwrap_or("");
                    (if value == "Win32" { "PC" } else { value }) == device
                })
            });
            if !matches {
                return None;
            }
        }
        if let Some(genre) = filters["genre"].as_str().filter(|genre| !genre.is_empty())
            && !contains(row, "genres", genre)
        {
            return None;
        }
        if (flag(&filters["hideNoScore"]) || min_user != 0.0)
            && !number(&row["user"]).is_some_and(|score| score >= min_user)
        {
            return None;
        }
        if flag(&filters["min100"]) && !number(&row["votes"]).is_some_and(|votes| votes >= 100.0) {
            return None;
        }
        let hours = number(&row["plus"]);
        if (min_hours != 0.0 && !hours.is_some_and(|hours| hours >= min_hours))
            || (max_hours != 0.0 && !hours.is_some_and(|hours| hours <= max_hours))
        {
            return None;
        }
        if !query.is_empty()
            && !row["search"]
                .as_str()
                .is_some_and(|search| search.contains(&query))
        {
            return None;
        }
        u32::try_from(index).ok()
    })
    .collect()
}

fn sort_value(row: &Value, key: &str) -> Option<f64> {
    let field = match key {
        "hltb" => "plus",
        "mine" => "minutes",
        "mine_rating" => "rating",
        "lastPlayed" => "last",
        "acquired" => "acq",
        "userCount" => "votes",
        _ => key,
    };
    number(&row[field])
}

pub(crate) fn compare(left: &Value, right: &Value, key: &str, descending: bool) -> Ordering {
    match (sort_value(left, key), sort_value(right, key)) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(left), Some(right)) => {
            if descending {
                right.total_cmp(&left)
            } else {
                left.total_cmp(&right)
            }
        }
    }
}

pub(crate) fn pick(
    rows: &[impl Borrow<Value>],
    indices: &[u32],
    scope: &str,
    mood: &str,
) -> Vec<u32> {
    indices
        .iter()
        .copied()
        .filter(|index| {
            let Some(row) = rows.get(*index as usize).map(Borrow::borrow) else {
                return false;
            };
            if if scope == "later" {
                !later(row)
            } else {
                flag(&row["played"])
            } {
                return false;
            }
            let hours = number(&row["plus"]);
            match mood {
                "short" => hours.is_some_and(|hours| hours <= 10.0),
                "long" => hours.is_some_and(|hours| hours >= 40.0),
                "gem" => {
                    number(&row["votes"]).is_some_and(|votes| votes < 300.0)
                        && number(&row["user"]).is_some_and(|user| user >= 7.5)
                }
                "classic" => number(&row["year"]).is_some_and(|year| year != 0.0 && year <= 2012.0),
                _ => true,
            }
        })
        .collect()
}

pub(crate) fn draw(rows: &[impl Borrow<Value>], indices: &[u32], random: f64) -> Option<u32> {
    let weights: Vec<_> = indices
        .iter()
        .filter_map(|index| {
            let row = rows.get(*index as usize)?.borrow();
            let weight = (number(&row["user"]).unwrap_or(6.0) - 4.0).max(0.5).powi(3)
                * if number(&row["votes"]).is_some_and(|votes| votes >= 100.0) {
                    1.0
                } else {
                    0.4
                }
                * if later(row) { 1.5 } else { 1.0 }
                * if flag(&row["sus"]) { 0.3 } else { 1.0 };
            Some((*index, weight))
        })
        .collect();
    let mut cursor = random * weights.iter().map(|(_, weight)| weight).sum::<f64>();
    weights.into_iter().find_map(|(index, weight)| {
        cursor -= weight;
        (cursor <= 0.0).then_some(index)
    })
}

pub(crate) fn similar(rows: &[impl Borrow<Value>], id: &str) -> Vec<u32> {
    let Some(source) = rows
        .iter()
        .map(Borrow::borrow)
        .find(|row| row["id"].as_str() == Some(id))
    else {
        return Vec::new();
    };
    let genres: HashSet<_> = source["genres"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if genres.is_empty() {
        return Vec::new();
    }
    let mut candidates: Vec<_> = rows
        .iter()
        .map(Borrow::borrow)
        .enumerate()
        .filter_map(|(index, row)| {
            if row["id"].as_str() == Some(id) || !game(row) {
                return None;
            }
            let user = number(&row["user"])?;
            let overlap = row["genres"]
                .as_array()?
                .iter()
                .filter(|genre| genre.as_str().is_some_and(|genre| genres.contains(genre)))
                .count();
            if overlap == 0 {
                return None;
            }
            Some((
                u32::try_from(index).ok()?,
                flag(&row["played"]),
                overlap,
                user,
            ))
        })
        .collect();
    candidates.sort_by(|left, right| {
        left.1
            .cmp(&right.1)
            .then_with(|| right.2.cmp(&left.2))
            .then_with(|| right.3.total_cmp(&left.3))
    });
    candidates
        .into_iter()
        .take(5)
        .map(|candidate| candidate.0)
        .collect()
}

#[derive(Default, JsObject)]
pub struct Company {
    count: usize,
    played: usize,
    minutes: f64,
    first: Option<i64>,
    last: Option<i64>,
    genres: Vec<String>,
    others: Vec<usize>,
}

pub(crate) fn company(
    index: &crate::index::GameIndex,
    id: &str,
    role: &str,
    collate: impl Fn(&str, &str) -> Ordering,
) -> Company {
    let mut result = Company::default();
    let Some((selected, record)) = index.get(id) else {
        return result;
    };
    if !matches!(role, "developer" | "publisher") {
        return result;
    }
    let Some(name) = crate::auth::text(&record.game[role]) else {
        return result;
    };
    let name = name.trim().to_lowercase();
    let mut genres = std::collections::HashMap::new();
    for (i, record) in index.records.iter().enumerate() {
        let row = &index.rows[i];
        if !game(row)
            || record.game[role]
                .as_str()
                .is_none_or(|s| s.trim().to_lowercase() != name)
        {
            continue;
        }
        result.count += 1;
        result.played += usize::from(flag(&row["played"]));
        result.minutes += number(&row["minutes"]).unwrap_or_default();
        if let Some(year) = row["year"].as_i64() {
            result.first = Some(result.first.unwrap_or(year).min(year));
            result.last = Some(result.last.unwrap_or(year).max(year));
        }
        for genre in row["genres"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let n = genres.entry(genre).or_insert(0usize);
            if *n == 0 {
                result.genres.push(genre.to_owned());
            }
            *n += 1;
        }
        if i != selected {
            result.others.push(i);
        }
    }
    result
        .genres
        .sort_by_key(|g| std::cmp::Reverse(genres[g.as_str()]));
    result.genres.truncate(3);
    result.others.sort_by(|&a, &b| {
        index.rows[b]["year"]
            .as_i64()
            .cmp(&index.rows[a]["year"].as_i64())
            .then_with(|| collate(index.display(a), index.display(b)))
    });
    result
}

#[cfg(test)]
#[path = "../tests/unit/browse.rs"]
mod tests;
