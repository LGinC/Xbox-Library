use std::{
    cmp::{Ordering, Reverse},
    collections::HashSet,
    sync::LazyLock,
};

use nsh_core::prelude::*;
use regex::Regex;
use serde_json::Value;
use time::OffsetDateTime;

use crate::{index::GameIndex, truthy};

const DAY: f64 = 86_400_000.0;

#[derive(JsObject)]
pub struct Anniversary {
    index: usize,
    years: i32,
}

#[derive(Default, JsObject)]
pub struct HomeFacts {
    played: usize,
    achievements: f64,
    hours: f64,
    full_hours: f64,
    sequel_percent: f64,
    letter: String,
    letter_count: usize,
    longest: Option<usize>,
    longest_length: usize,
    votes: f64,
    shortest: Option<usize>,
    most: Option<usize>,
    gem: Option<usize>,
    finish: Option<f64>,
    complete: usize,
}

#[derive(Default, JsObject)]
pub struct HomeData {
    picks: Vec<u32>,
    replay: bool,
    fallback: bool,
    anniversaries: Vec<Anniversary>,
    month: String,
    new_base: Option<Vec<String>>,
    done: usize,
    recent: Vec<u32>,
    period: String,
    message: String,
    count: i32,
    facts: HomeFacts,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Pool {
    All,
    Unplayed,
    Replay,
    Daily,
}

struct Candidate<'a> {
    index: u32,
    id: &'a str,
    weight: f64,
    rank: f64,
}

impl Candidate<'_> {
    fn rank(&self, epoch: i32) -> f64 {
        // Match the JS draw's UTF-16 code units and 32-bit Math.imul arithmetic.
        let mut hash = epoch as u32;
        for unit in self.id.encode_utf16() {
            hash = (hash ^ u32::from(unit)).wrapping_mul(16777619);
        }
        hash = (hash ^ (hash >> 16)).wrapping_mul(0x7feb352d);
        hash = (hash ^ (hash >> 15)).wrapping_mul(0x846ca68b);
        hash ^= hash >> 16;
        -((f64::from(hash) + 1.0) / 4294967297.0).ln() / self.weight
    }
}

fn rotate(pool: &mut [Candidate], day: i32, collate: impl Fn(&str, &str) -> Ordering) {
    let period = pool.len().min(7) as i32;
    if period < 2 {
        return;
    }
    let tie = |a: &Candidate, b: &Candidate| collate(a.id, b.id).then(a.index.cmp(&b.index));
    if period == 2 {
        pool.sort_unstable_by(tie);
    } else {
        let epoch = day.div_euclid(period);
        for candidate in pool.iter_mut() {
            candidate.rank = candidate.rank(epoch);
        }
        pool.sort_unstable_by(|a, b| a.rank.total_cmp(&b.rank).then_with(|| tie(a, b)));
        // Only the first choice can repeat across epochs. Count its previous
        // position instead of sorting the entire previous period as well.
        let first = &pool[0];
        let prior = first.rank(epoch - 1);
        let before = pool[1..]
            .iter()
            .filter(|c| {
                c.rank(epoch - 1)
                    .total_cmp(&prior)
                    .then_with(|| tie(c, first))
                    .is_lt()
            })
            .take(period as usize)
            .count();
        if before == period as usize - 1 {
            pool.swap(0, 1);
        }
    }
    pool.rotate_left(day.rem_euclid(period) as usize);
}

fn initial(name: &str) -> Option<usize> {
    let name = if name.get(..3).is_some_and(|s| s.eq_ignore_ascii_case("the"))
        && name[3..].starts_with(char::is_whitespace)
    {
        &name[3..]
    } else {
        name
    };
    let mut uppercase = name.trim_start().chars().next()?.to_uppercase();
    let letter = uppercase.next()?;
    (letter.is_ascii_uppercase() && uppercase.next().is_none())
        .then(|| (letter as u8 - b'A') as usize)
}

fn add_anniversary(
    entries: &mut Vec<Anniversary>,
    index: usize,
    ms: f64,
    today: OffsetDateTime,
    local_day: &impl Fn(f64) -> Option<i32>,
) {
    // Only UTC dates within one day can match. Use the historical offset at
    // purchase, not today's offset, even if the local year is different.
    let Ok(utc) = OffsetDateTime::from_unix_timestamp((ms / 1000.0).floor() as i64) else {
        return;
    };
    let date = utc.date();
    if ![Some(date), date.previous_day(), date.next_day()]
        .into_iter()
        .flatten()
        .any(|d| d.month() == today.month() && d.day() == today.day() && d.year() < today.year())
    {
        return;
    }
    let Some(local) = local_day(ms) else { return };
    let years = today.year() - local / 10000;
    if years > 0
        && local % 10000 == i32::from(u8::from(today.month())) * 100 + i32::from(today.day())
    {
        let at = entries.partition_point(|item| item.years >= years);
        if at < 3 {
            entries.insert(at, Anniversary { index, years });
            entries.truncate(3);
        }
    }
}

pub(crate) fn home(
    index: &GameIndex,
    now: f64,
    day: i32,
    hour: u32,
    parse: Callback<String, f64>,
    local_day: Callback<f64, i32>,
    collate: Callback<(String, String), i32>,
) -> HomeData {
    collect(
        index,
        now,
        day,
        hour,
        |text| parse.call(text.to_owned()).ok().filter(|ms| ms.is_finite()),
        |ms| local_day.call(ms).ok(),
        |a, b| {
            collate
                .call((a.to_owned(), b.to_owned()))
                .map(|n| n.cmp(&0))
                .unwrap_or_else(|_| a.cmp(b))
        },
    )
}

fn collect(
    index: &GameIndex,
    now: f64,
    day: i32,
    hour: u32,
    parse: impl Fn(&str) -> Option<f64>,
    local_day: impl Fn(f64) -> Option<i32>,
    collate: impl Fn(&str, &str) -> Ordering,
) -> HomeData {
    static SEQUEL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)(^|\s)([2-8]|ii|iii|iv|v|vi)(\s|:|$)").unwrap());
    // `day` is the caller's calendar date expressed as a UTC day number, not
    // elapsed 24-hour periods since local midnight (which shift across DST).
    let Ok(today) = OffsetDateTime::from_unix_timestamp(i64::from(day) * 86400) else {
        return HomeData::default();
    };
    let month = u8::from(today.month());
    let key = today.year() * 10000 + i32::from(month) * 100 + i32::from(today.day());
    let challenge = &index.meta["home"]["challenge"];
    let mut data = HomeData {
        month: format!("{}-{month:02}", today.year()),
        period: match hour {
            5..12 => "morning",
            12..17 => "afternoon",
            17..22 => "evening",
            _ => "night",
        }
        .to_owned(),
        ..HomeData::default()
    };
    let base: HashSet<_> = if challenge["month"] == data.month {
        challenge["base"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect()
    } else {
        data.new_base = Some(Vec::new());
        HashSet::new()
    };
    let facts = &mut data.facts;
    let mut pool = Vec::new();
    let mut kind = Pool::All;
    let mut last_play = 0.0_f64;
    let mut backlog = 0;
    let mut backlog_hours = 0.0;
    let mut known = 0;
    let mut full_count = 0;
    let mut sequels = 0;
    let mut letters = [(0, 0); 26];
    let mut shortest = f64::INFINITY;
    let mut most = 0.0;
    let mut gem = 0.0;
    let size = index.rows.len();
    for (i, (r, record)) in index.rows.iter().zip(index.records.iter()).enumerate() {
        let id = r["id"].as_str().unwrap_or_default();
        let game = &record.game;
        let played = r["played"] == true;
        let owned = r["owned"] != false;
        let user = r["user"].as_f64().unwrap_or_default();
        let votes = r["votes"].as_f64().unwrap_or_default();
        let rating = r["rating"].as_f64().unwrap_or_default();
        let hours = r["plus"].as_f64().unwrap_or_default();
        let minutes = r["minutes"].as_f64().unwrap_or_default();
        // The browse row falls back to mark.played, but replay and greetings
        // use actual sessions only. Zone-less legacy dates need the JS clock.
        let has_last = truthy(&game["lastPlayed"]);
        let last = if !has_last {
            None
        } else if r["last"] == record.fields["marks"]["played"] {
            game["lastPlayed"]
                .as_f64()
                .or_else(|| game["lastPlayed"].as_str().and_then(&parse))
        } else {
            r["last"].as_f64()
        };
        if let Some(ms) = last {
            last_play = last_play.max(ms);
        }
        let candidate = if !played && user >= 7.5 {
            Pool::Daily
        } else if !played {
            Pool::Unplayed
        } else if (rating >= 8.0 || user >= 8.3)
            && (!has_last || last.is_some_and(|ms| now - ms > 120.0 * DAY))
        {
            Pool::Replay
        } else {
            Pool::All
        };
        if candidate > kind {
            pool.clear();
            kind = candidate;
        }
        if candidate == kind {
            let score = r["rating"]
                .as_f64()
                .filter(|n| *n != 0.0)
                .or_else(|| record.fields["mc"]["user"].as_f64().filter(|n| *n != 0.0))
                .unwrap_or(7.0);
            let weight = (score - 6.5).max(0.5).powi(2)
                * if owned { 1.6 } else { 1.0 }
                * if truthy(&r["later"]) { 1.5 } else { 1.0 }
                * if r["sus"] == true { 0.3 } else { 1.0 };
            pool.push(Candidate {
                index: i as u32,
                id,
                weight,
                rank: 0.0,
            });
        }
        if let Some(ms) = r["acq"]
            .as_f64()
            .or_else(|| game["acquired"].as_str().and_then(&parse))
        {
            add_anniversary(&mut data.anniversaries, i, ms, today, &local_day);
        }
        if played {
            facts.played += 1;
            if let Some(ids) = &mut data.new_base {
                ids.push(id.to_owned());
            } else if !base.contains(id) {
                data.done += 1;
                if data.recent.len() < 4 {
                    data.recent.push(i as u32);
                }
            }
        } else if owned {
            backlog += 1;
            if hours > 0.0 {
                known += 1;
                backlog_hours += hours;
            }
            if user >= 7.5 && votes >= 30.0 && user > gem {
                facts.gem = Some(i);
                gem = user;
            }
        }
        facts.achievements += r["ach"]["cur"].as_f64().unwrap_or_default();
        if r["completed"] == true {
            facts.complete += 1;
        }
        facts.votes += votes;
        facts.hours += minutes;
        if minutes > most {
            facts.most = Some(i);
            most = minutes;
        }
        if hours > 0.0 && hours < shortest {
            facts.shortest = Some(i);
            shortest = hours;
        }
        let length = &record.fields["hltb"];
        if length["status"] == "ok"
            && let Some(full) = length["full"].as_f64().filter(|n| *n > 0.0)
        {
            full_count += 1;
            facts.full_hours += full;
        }
        let name = r["name"].as_str().unwrap_or_default();
        if size >= 10 && SEQUEL.is_match(name) {
            sequels += 1;
        }
        if size >= 15
            && let Some(letter) = initial(name)
        {
            if letters[letter].0 == 0 {
                letters[letter].1 = i;
            }
            letters[letter].0 += 1;
        }
        if name.len() > facts.longest_length.max(30) {
            let len = name.encode_utf16().count();
            if len > facts.longest_length.max(30) {
                facts.longest = Some(i);
                facts.longest_length = len;
            }
        }
    }
    facts.hours /= 60.0;
    if full_count < 5 {
        facts.full_hours = 0.0;
    }
    if sequels > 0 {
        facts.sequel_percent = f64::from(sequels) / size as f64 * 100.0;
    }
    if let Some((i, (count, _))) = letters
        .into_iter()
        .enumerate()
        .filter(|(_, (n, _))| *n > 0)
        .max_by_key(|(_, (n, first))| (*n, Reverse(*first)))
    {
        facts.letter = char::from(b'A' + i as u8).to_string();
        facts.letter_count = count;
    }
    if known >= 5 {
        let daily = index.meta["settings"]["daily"]
            .as_f64()
            .unwrap_or(2.0)
            .max(0.5);
        facts.finish = Some(now + backlog_hours / daily * DAY);
    }
    let days = ((now - last_play) / DAY).floor() as i32;
    let messages = [
        (last_play > 0.0 && days >= 7, "away", days),
        (last_play > 0.0 && days <= 1, "streak", 0),
        (backlog > 0, "backlog", backlog),
        (data.period == "night", "night", 0),
    ];
    let mut active = messages.into_iter().filter(|m| m.0);
    let count = active.clone().count();
    if count != 0
        && let Some((_, message, n)) = active.nth(key.rem_euclid(count as i32) as usize)
    {
        data.message = message.to_owned();
        data.count = n;
    }
    rotate(&mut pool, day, collate);
    data.replay = kind == Pool::Replay;
    data.fallback = matches!(kind, Pool::All | Pool::Unplayed);
    data.picks = pool.into_iter().map(|c| c.index).collect();
    data
}

#[cfg(test)]
#[path = "../tests/unit/home.rs"]
mod tests;
