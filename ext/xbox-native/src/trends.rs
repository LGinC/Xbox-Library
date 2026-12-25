use std::collections::HashMap;
use std::sync::OnceLock;

use regex::{Captures, Regex};
use serde_json::{Value, json};

use crate::matching::clean_title;

fn rank(values: &[f64]) -> Vec<f64> {
    let mut indices: Vec<_> = (0..values.len()).collect();
    indices.sort_by(|&left, &right| values[left].total_cmp(&values[right]));
    let mut result = vec![0.0; values.len()];
    let mut start = 0;
    while start < indices.len() {
        let mut end = start;
        while end + 1 < indices.len() && values[indices[end + 1]] == values[indices[start]] {
            end += 1;
        }
        let average = (start + end) as f64 / 2.0 + 1.0;
        for index in &indices[start..=end] {
            result[*index] = average;
        }
        start = end + 1;
    }
    result
}

pub(crate) fn spearman(x: &[f64], y: &[f64]) -> Option<f64> {
    if x.len() < 3 || x.len() != y.len() {
        return None;
    }
    let x = rank(x);
    let y = rank(y);
    let mean_x = x.iter().sum::<f64>() / x.len() as f64;
    let mean_y = y.iter().sum::<f64>() / y.len() as f64;
    let (mut covariance, mut variance_x, mut variance_y) = (0.0, 0.0, 0.0);
    for (x, y) in x.iter().zip(y.iter()) {
        let (x, y) = (x - mean_x, y - mean_y);
        covariance += x * y;
        variance_x += x * x;
        variance_y += y * y;
    }
    (variance_x > 0.0 && variance_y > 0.0)
        .then(|| (covariance / (variance_x * variance_y).sqrt()).clamp(-1.0, 1.0))
}

pub(crate) fn correlations(rows: &[Value]) -> Value {
    let definitions = [
        ("stats.userScoreHours", "user", "hrs", true, false),
        ("stats.metascoreHours", "meta", "hrs", true, false),
        ("stats.gameLengthHours", "plus", "hrs", true, true),
        ("stats.releaseYearHours", "year", "hrs", true, true),
        ("stats.achievementsHours", "prog", "hrs", true, false),
        ("stats.criticsPlayersLibrary", "meta", "user", false, false),
        ("stats.gameLengthScoreLibrary", "plus", "user", false, true),
        ("stats.releaseYearScoreLibrary", "year", "user", false, true),
        (
            "stats.popularityScoreLibrary",
            "votes",
            "user",
            false,
            false,
        ),
    ];
    let mut result = Vec::new();
    for (key, x_key, y_key, played, nonzero_x) in definitions {
        let mut x = Vec::new();
        let mut y = Vec::new();
        for row in rows {
            if played
                && !(row["played"].as_bool().unwrap_or(false)
                    && row["hasMin"].as_bool().unwrap_or(false))
            {
                continue;
            }
            let (Some(x_value), Some(y_value)) = (row[x_key].as_f64(), row[y_key].as_f64()) else {
                continue;
            };
            if (nonzero_x && x_value == 0.0)
                || (key == "stats.popularityScoreLibrary" && x_value < 5.0)
            {
                continue;
            }
            x.push(if key == "stats.popularityScoreLibrary" {
                x_value.ln()
            } else {
                x_value
            });
            y.push(y_value);
        }
        if x.len() >= 8
            && let Some(r) = spearman(&x, &y)
        {
            result.push(json!({"key": key, "r": r, "count": x.len()}));
        }
    }
    Value::Array(result)
}

struct Title {
    words: Vec<String>,
    hours: f64,
}

fn groups(items: &[Title], indices: &[usize], count: usize) -> Vec<Vec<usize>> {
    let mut groups = Vec::<Vec<usize>>::new();
    let mut keys = HashMap::new();
    for &index in indices {
        if items[index].words.len() < count {
            continue;
        }
        let key = items[index].words[..count].join(" ").to_lowercase();
        let group = *keys.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[group].push(index);
    }
    groups
}

fn title_words(name: &str) -> Vec<String> {
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    static CLEAN: OnceLock<Regex> = OnceLock::new();
    let split = SPLIT.get_or_init(|| Regex::new(r"[\s:–—-]+").unwrap());
    let clean = CLEAN.get_or_init(|| Regex::new(r"[^\p{L}\p{N}']+").unwrap());
    split
        .split(&clean_title(name))
        .map(|word| clean.replace_all(word, "").into_owned())
        .filter(|word| !word.is_empty())
        .collect()
}

fn label(items: &[Title], indices: &[usize]) -> String {
    let mut count = 1;
    while count < 3
        && indices.iter().all(|&index| {
            items[index].words.get(count).is_some_and(|word| {
                word.to_lowercase() == items[indices[0]].words[count].to_lowercase()
            })
        })
    {
        count += 1;
    }
    let candidates: Vec<_> = indices
        .iter()
        .map(|&index| items[index].words[..count].join(" "))
        .collect();
    if let Some(candidate) = candidates
        .iter()
        .find(|candidate| {
            **candidate != candidate.to_lowercase() && **candidate != candidate.to_uppercase()
        })
        .or_else(|| {
            candidates
                .iter()
                .find(|candidate| **candidate != candidate.to_lowercase())
        })
    {
        return candidate.clone();
    }
    static LETTERS: OnceLock<Regex> = OnceLock::new();
    LETTERS
        .get_or_init(|| Regex::new(r"\p{L}+").unwrap())
        .replace_all(&candidates[0], |captures: &Captures<'_>| {
            let mut letters = captures[0].chars();
            let first = letters.next().unwrap();
            first.to_uppercase().collect::<String>() + letters.as_str()
        })
        .into_owned()
}

pub(crate) fn franchises(rows: &[Value]) -> Value {
    const STOP: &[&str] = &[
        "the", "dead", "dark", "super", "red", "new", "final", "total", "age", "world", "black",
        "grand", "just", "mass", "rise", "shadow", "god", "little", "lost", "night", "sea",
        "state", "death", "far", "star", "call", "need", "tom", "middle", "sid", "lego", "disney",
        "marvel", "dragon", "sniper", "monster", "a", "battle", "kingdom", "crash", "sonic",
        "crimson", "ark", "my", "two", "one", "street", "space", "hello", "into",
    ];
    const LINK: &[&str] = &["of", "the", "and", "de", "for", "a", "to", "in"];
    let items: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let words = title_words(row["name"].as_str()?);
            (!words.is_empty()).then(|| Title {
                words,
                hours: row["hrs"].as_f64().unwrap_or(0.0),
            })
        })
        .collect();
    let mut candidates = Vec::new();
    for group in groups(&items, &(0..items.len()).collect::<Vec<_>>(), 1) {
        if group.len() < 2 {
            continue;
        }
        let first = items[group[0]].words[0].to_lowercase();
        if STOP.contains(&first.as_str())
            || first.chars().count() < 3
            || first.bytes().all(|byte| byte.is_ascii_digit())
        {
            for subgroup in groups(&items, &group, 2) {
                if subgroup.len() < 2 {
                    continue;
                }
                let second = items[subgroup[0]].words[1].to_lowercase();
                if LINK.contains(&second.as_str()) {
                    candidates.extend(
                        groups(&items, &subgroup, 3)
                            .into_iter()
                            .filter(|group| group.len() >= 2),
                    );
                } else {
                    candidates.push(subgroup);
                }
            }
        } else {
            candidates.push(group);
        }
    }
    let mut result = Vec::new();
    for group in candidates {
        let name = label(&items, &group);
        if name.chars().count() < 3 {
            continue;
        }
        let hours = group.iter().map(|&index| items[index].hours).sum::<f64>();
        result.push((name, group.len(), hours));
    }
    result.sort_by(|left, right| {
        right
            .1
            .cmp(&left.1)
            .then_with(|| right.2.total_cmp(&left.2))
    });
    Value::Array(
        result
            .into_iter()
            .take(8)
            .map(|(name, count, hours)| json!({"name": name, "count": count, "hours": hours}))
            .collect(),
    )
}

#[cfg(test)]
#[path = "../tests/unit/trends.rs"]
mod tests;
