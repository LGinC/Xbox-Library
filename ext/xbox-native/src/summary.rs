use crate::calendar::Calendar;
use crate::truthy;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|number: &f64| number.is_finite())
}

fn field(row: &Value, key: &str) -> Option<f64> {
    row.get(key).and_then(number)
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).is_some_and(truthy)
}

fn date(
    value: Option<&Value>,
    calendar: &mut Calendar<impl FnMut(i32, u32) -> Result<f64, String>>,
) -> Result<Option<(i32, u32)>, String> {
    match value.and_then(number) {
        Some(millis) => calendar.period(millis as i64),
        None => Ok(None),
    }
}

#[derive(Default)]
struct BacklogList {
    count: u64,
    known: u64,
    hours: f64,
}

impl BacklogList {
    fn add(&mut self, length: Option<f64>) {
        self.count += 1;
        if let Some(length) = length {
            self.known += 1;
            self.hours += length;
        }
    }

    fn value(&self) -> Value {
        json!({"count": self.count, "known": self.known, "hours": self.hours})
    }
}

fn extended(rows: &[impl std::borrow::Borrow<Value>]) -> Value {
    let mut lists = [
        BacklogList::default(),
        BacklogList::default(),
        BacklogList::default(),
        BacklogList::default(),
    ];
    let mut distribution = [0_u64; 10];
    let mut personal_count = 0_u64;
    let mut personal_total = 0.0;
    let mut crowd_total = 0.0;
    let mut personal_scores = Vec::<f64>::new();
    let mut crowd_scores = Vec::<f64>::new();
    let mut higher = Vec::<(Value, f64)>::new();
    let mut lower = Vec::<(Value, f64)>::new();
    let (mut later_count, mut later_open, mut later_known, mut short, mut long) =
        (0_u64, 0_u64, 0_u64, 0_u64, 0_u64);
    let (mut later_hours, mut later_score_total, mut later_score_count) = (0.0, 0.0, 0_u64);
    let (mut library_score_total, mut library_score_count) = (0.0, 0_u64);
    let mut oldest: Option<(Value, f64)> = None;
    let mut suggestion: Option<(Value, f64)> = None;

    for row in rows {
        let row = row.borrow();
        let played = flag(row, "played");
        let later = flag(row, "later");
        let owned = row.get("owned") != Some(&Value::Bool(false));
        let length = field(row, "plus").filter(|length| *length > 0.0);
        let user = field(row, "user");
        if let Some(user) = user {
            library_score_total += user;
            library_score_count += 1;
        }
        if !played {
            if owned {
                lists[0].add(length);
            }
            if later {
                lists[1].add(length);
            }
            if user.is_some_and(|score| score >= 8.0) {
                lists[2].add(length);
            }
            lists[3].add(length);
        }

        if let Some(rating) = field(row, "rating")
            .filter(|rating| *rating >= 1.0 && *rating <= 10.0 && rating.fract() == 0.0)
        {
            personal_count += 1;
            personal_total += rating;
            distribution[rating as usize - 1] += 1;
            if let Some(user) = user {
                crowd_total += user;
                personal_scores.push(rating);
                crowd_scores.push(user);
                let gap = rating - user;
                let item = json!({"id": row.get("id"), "mine": rating, "user": user, "gap": gap});
                if gap >= 1.0 {
                    higher.push((item, gap));
                } else if gap <= -1.0 {
                    lower.push((item, gap));
                }
            }
        }

        if later {
            later_count += 1;
            if !played {
                later_open += 1;
                if let Some(length) = length {
                    later_known += 1;
                    later_hours += length;
                    if length <= 15.0 {
                        short += 1;
                    }
                    if length > 40.0 {
                        long += 1;
                    }
                }
                if let Some(user) = user {
                    later_score_total += user;
                    later_score_count += 1;
                    if let Some(length) = length.filter(|_| user >= 7.0) {
                        let weight = (user - 6.0).powi(2) / length.sqrt();
                        if suggestion.as_ref().is_none_or(|(_, best)| weight > *best) {
                            suggestion = Some((
                                json!({"id": row.get("id"), "user": user, "hours": length}),
                                weight,
                            ));
                        }
                    }
                }
                if let Some(timestamp) = field(row, "later").filter(|value| *value > 0.0)
                    && oldest
                        .as_ref()
                        .is_none_or(|(_, previous)| timestamp < *previous)
                {
                    oldest = Some((json!({"id": row.get("id"), "at": timestamp}), timestamp));
                }
            }
        }
    }
    higher.sort_by(|a, b| b.1.total_cmp(&a.1));
    lower.sort_by(|a, b| a.1.total_cmp(&b.1));
    let average = |total: f64, count: u64| (count > 0).then(|| total / count as f64);
    let paired_count = personal_scores.len() as u64;
    let correlation = if paired_count >= 5 {
        crate::trends::spearman(&personal_scores, &crowd_scores)
    } else {
        None
    };
    json!({
        "backlogs": {"backlog": lists[0].value(), "later": lists[1].value(), "good": lists[2].value(), "all": lists[3].value()},
        "personalRatings": {
            "count": personal_count, "average": average(personal_total, personal_count),
            "crowdAverage": average(crowd_total, paired_count), "distribution": distribution,
            "correlation": correlation, "higher": higher.into_iter().take(4).map(|(item, _)| item).collect::<Vec<_>>(),
            "lower": lower.into_iter().take(4).map(|(item, _)| item).collect::<Vec<_>>()
        },
        "laterInfo": {
            "count": later_count, "open": later_open, "known": later_known, "hours": later_hours,
            "average": average(later_score_total, later_score_count), "libraryAverage": average(library_score_total, library_score_count),
            "short": short, "long": long, "oldest": oldest.map(|(item, _)| item), "suggestion": suggestion.map(|(item, _)| item)
        }
    })
}

pub(crate) fn summary(
    rows: &[impl std::borrow::Borrow<Value>],
    year: i32,
    month: u32,
    calendar: &mut Calendar<impl FnMut(i32, u32) -> Result<f64, String>>,
) -> Result<Value, String> {
    let month = month.clamp(1, 12);
    let current = i64::from(year) * 12 + i64::from(month) - 1;
    let mut months = (0..24).map(|index| {
        let date = current - 23 + index;
        json!({"label": format!("{}/{:02}", date.div_euclid(12), date.rem_euclid(12) + 1), "value": 0})
    }).collect::<Vec<_>>();
    let mut genres = BTreeMap::<String, u64>::new();
    let mut genre_order = Vec::<String>::new();
    let mut purchases = BTreeMap::<String, u64>::new();
    let mut devices = BTreeMap::<String, u64>::new();
    let mut eras = BTreeMap::<String, u64>::new();
    let mut time = [0_u64; 4];
    let mut scores = [0_u64; 5];
    let mut lengths = [0_u64; 4];
    let mut ratings = Vec::new();
    let mut top = Vec::<(Value, f64)>::new();
    let mut gaps = Vec::<(Value, f64)>::new();
    let (mut owned, mut touched) = (0_u64, 0_u64);
    let (mut paired_user, mut paired_meta, mut paired_count) = (0.0, 0.0, 0_u64);
    let (mut mine_total, mut mine_count) = (0.0, 0_u64);
    let (mut played_user, mut played_count, mut unplayed_user, mut unplayed_count) =
        (0.0, 0_u64, 0.0, 0_u64);
    let (mut played, mut later, mut in_month, mut backlog, mut known) =
        (0_u64, 0_u64, 0_u64, 0_u64, 0_u64);
    let (mut hours, mut minutes, mut unlocked, mut achievements) = (0.0, 0.0, 0.0, 0.0);
    let mut totals_known = true;
    let (mut gs, mut possible, mut half, mut completed) = (0.0, 0.0, 0_u64, 0_u64);
    let mut play_counts = [0usize; crate::model::PLAY_STATUSES.len()];

    for row in rows {
        let row = row.borrow();
        let is_played = flag(row, "played");
        let is_owned = row.get("owned") != Some(&Value::Bool(false));
        let row_minutes = field(row, "minutes").unwrap_or(0.0);
        let row_hours = field(row, "hrs").unwrap_or(0.0);
        let progress = field(row, "prog").unwrap_or(0.0);
        if is_owned {
            owned += 1;
        }
        if flag(row, "touched") {
            touched += 1;
        }
        if row_minutes != 0.0 {
            top.push((row.get("id").cloned().unwrap_or(Value::Null), row_minutes));
        }
        if let Some(rating) = row
            .get("rating")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
        {
            mine_total += rating;
            mine_count += 1;
        }
        if is_played {
            played += 1;
            let marked = row.get("marked").filter(|value| truthy(value));
            if date(marked.or_else(|| row.get("last")), calendar)? == Some((year, month)) {
                in_month += 1;
            }
        }
        if flag(row, "later") {
            later += 1;
        }
        if !is_played && is_owned {
            backlog += 1;
            if let Some(length) = field(row, "plus") {
                known += 1;
                hours += length;
            }
        }
        minutes += row_minutes;
        if let Some(ach) = row.get("ach") {
            let earned = field(ach, "cur").unwrap_or(0.0);
            let total = field(ach, "total").unwrap_or(0.0);
            totals_known &=
                total >= earned && (total > 0.0 || field(ach, "gsTotal").unwrap_or(0.0) == 0.0);
            unlocked += earned;
            achievements += total;
            gs += field(ach, "gs").unwrap_or(0.0);
            possible += field(ach, "gsTotal").unwrap_or(0.0);
        }
        if progress >= 50.0 {
            half += 1;
        }
        if flag(row, "completed") {
            completed += 1;
        }
        if let Some(status) = row.get("status").and_then(Value::as_str)
            && let Some(i) = crate::model::PLAY_STATUSES
                .iter()
                .position(|&s| s == status)
        {
            play_counts[i] += 1;
        }
        if let Some(items) = row.get("genres").and_then(Value::as_array) {
            for name in items.iter().filter_map(Value::as_str) {
                if !genres.contains_key(name) {
                    genre_order.push(name.to_owned());
                }
                *genres.entry(name.to_owned()).or_default() += 1;
            }
        }
        if let Some((year, _)) = date(row.get("acq").filter(|value| truthy(value)), calendar)? {
            *purchases.entry(year.to_string()).or_default() += 1;
        }
        if row_minutes > 0.0 {
            let bucket = if row_minutes < 120.0 {
                0
            } else if row_minutes < 600.0 {
                1
            } else if row_minutes < 2400.0 {
                2
            } else {
                3
            };
            time[bucket] += 1;
        }
        if let (Some(user), Some(meta)) = (field(row, "user"), field(row, "meta")) {
            ratings.push(json!({"id": row.get("id"), "user": user, "meta": meta / 10.0, "mine": row.get("rating")}));
            paired_user += user;
            paired_meta += meta / 10.0;
            paired_count += 1;
            let gap = (user - meta / 10.0).abs();
            gaps.push((
                json!({"id": row.get("id"), "user": user, "meta": meta / 10.0, "gap": gap}),
                gap,
            ));
        }

        if let Some(items) = row.get("devices").and_then(Value::as_array) {
            let names = items
                .iter()
                .filter_map(Value::as_str)
                .map(|name| if name == "Win32" { "PC" } else { name })
                .collect::<HashSet<_>>();
            for name in names {
                *devices.entry(name.to_owned()).or_default() += 1;
            }
        }
        if let Some(release) =
            field(row, "year").filter(|release| *release != 0.0 && !flag(row, "sus"))
        {
            let decade = (release / 10.0).floor() * 10.0;
            *eras.entry(format!("{decade:.0}")).or_default() += 1;
        }
        if let Some((year, month)) = date(row.get("last").filter(|value| truthy(value)), calendar)?
        {
            let date_month = i64::from(year) * 12 + i64::from(month) - 1;
            let delta = current - date_month;
            if (0..24).contains(&delta) {
                let value = months[(23 - delta) as usize]["value"].as_u64().unwrap_or(0) + 1;
                months[(23 - delta) as usize]["value"] = json!(value);
            }
        }
        if let Some(user) = field(row, "user") {
            if is_played {
                played_user += user;
                played_count += 1;
            } else {
                unplayed_user += user;
                unplayed_count += 1;
            }
            let bucket = if user < 6.0 {
                0
            } else {
                ((user.floor() as usize).saturating_sub(5)).min(4)
            };
            scores[bucket] += 1;
        }
        if let Some(main) = field(row, "main")
            .filter(|main| *main != 0.0 && row_minutes != 0.0 && !flag(row, "sus"))
        {
            let ratio = row_hours / main;
            let bucket = if ratio < 0.5 {
                0
            } else if ratio < 1.0 {
                1
            } else if ratio < 2.0 {
                2
            } else {
                3
            };
            lengths[bucket] += 1;
        }
    }

    top.sort_by(|left, right| right.1.total_cmp(&left.1));
    let top = top
        .into_iter()
        .take(5)
        .map(|(id, minutes)| json!({"id": id, "minutes": minutes}))
        .collect::<Vec<_>>();
    gaps.sort_by(|left, right| right.1.total_cmp(&left.1));
    let gaps = gaps
        .into_iter()
        .take(5)
        .map(|(item, _)| item)
        .collect::<Vec<_>>();
    let mut top_genres = genre_order
        .into_iter()
        .map(|label| {
            let value = genres[&label];
            (label, value)
        })
        .collect::<Vec<_>>();
    top_genres.sort_by_key(|item| std::cmp::Reverse(item.1));
    let top_genres = top_genres
        .into_iter()
        .take(6)
        .map(|(label, value)| json!({"label": label, "value": value}))
        .collect::<Vec<_>>();
    let average = |total: f64, count: u64| (count > 0).then(|| total / count as f64);

    let extended = extended(rows);
    Ok(json!({
        "backlogs": extended["backlogs"], "personalRatings": extended["personalRatings"], "laterInfo": extended["laterInfo"],
        "count": rows.len(), "owned": owned, "touched": touched, "top": top, "gaps": gaps, "topGenres": top_genres,
        "averages": [average(paired_user, paired_count), average(paired_meta, paired_count), average(mine_total, mine_count)],
        "playedAvg": average(played_user, played_count), "unplayedAvg": average(unplayed_user, unplayed_count),
        "played": played, "later": later, "month": in_month, "backlog": backlog, "known": known, "hours": hours,
        "minutes": minutes, "unlocked": unlocked, "achievements": totals_known.then_some(achievements),
        "genres": genres, "purchases": purchases, "time": time, "ratings": ratings,
        "devices": devices, "eras": eras, "months": months, "scores": scores, "lengths": lengths,
        "gs": gs, "possible": possible, "half": half, "completed": completed, "playCounts": play_counts,
    }))
}

#[cfg(test)]
#[path = "../tests/unit/summary.rs"]
mod tests;
