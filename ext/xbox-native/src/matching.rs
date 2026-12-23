use crate::truthy;
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

fn clean_rules() -> &'static [Regex] {
    static RULES: OnceLock<Vec<Regex>> = OnceLock::new();
    RULES.get_or_init(|| {
        [
            r"(?i)\s*[\(\[][^\)\]]*(xbox|windows|pc|edition|series|game preview|beta|win10|win 10|console)[^\)\]]*[\)\]]",
            r"(?i)\s*[-:–]?\s*(for\s+)?windows\s*(10|11)?(\s+edition)?$",
            r"(?i)\s*[-:–]?\s*xbox\s*(one|series\s*x\s*\|?\s*s|series\s*x|series\s*s|series|360)?(\s+edition)?$",
            r"(?i)\s*[-:–]?\s*(pc|console)(\s+edition)?$",
            r"(?i)\s*[-:–]?\s*(game\s+preview|early\s+access|beta)$",
            r"(?i)\s*[-:–]?\s*(standard|deluxe|ultimate|gold|premium|digital deluxe|complete|game of the year|goty|enhanced|anniversary|launch|special|collector'?s|day one|cross-gen|bundle|super deluxe|digital)(\s+edition)?$",
            r"\s*[-:–]\s*$",
            r"(?i)\s+[-–]\s+([^-–:]{1,30}?)\s+edition$",
            r"(?i)\s*[-:–]?\s*xbox\s*(one|series\s*x\s*\|?\s*s|series)?$",
        ]
        .iter()
        .map(|pattern| Regex::new(pattern).expect("valid game-title pattern"))
        .collect()
    })
}

pub(crate) fn clean_title(input: &str) -> String {
    let prepared = input
        .chars()
        .filter(|character| !"™®©".contains(*character))
        .map(|character| {
            if "–—".contains(character) {
                '-'
            } else {
                character
            }
        })
        .collect::<String>();
    let mut text = prepared.split_whitespace().collect::<Vec<_>>().join(" ");
    let rules = clean_rules();
    text = rules[0].replace_all(&text, "").into_owned();
    for rule in &rules[1..5] {
        text = rule.replace(&text, "").into_owned();
    }
    for _ in 0..3 {
        text = rules[5].replace(&text, "").into_owned();
        text = rules[6].replace(&text, "").trim().to_owned();
    }
    if let Some(captures) = rules[7].captures(&text) {
        let edition = captures[1].to_lowercase();
        if !["definitive", "remaster", "director"]
            .iter()
            .any(|word| edition.contains(word))
        {
            text = text[..captures.get(0).unwrap().start()].trim().to_owned();
        }
    }
    text = rules[8].replace(&text, "").trim().to_owned();
    text = text
        .trim_end_matches(|character: char| character.is_whitespace() || "-:–|".contains(character))
        .trim()
        .to_owned();
    if text.is_empty() {
        input.trim().to_owned()
    } else {
        text
    }
}

pub(crate) fn normalize(input: &str) -> String {
    static NOT_WORD: OnceLock<Regex> = OnceLock::new();
    let mut text = String::new();
    let lower = input.to_lowercase();
    for character in lower.nfkd() {
        match character {
            '\u{0300}'..='\u{036f}' | '\'' | '’' | '`' => {}
            '&' => text.push_str(" and "),
            character => text.push(character),
        }
    }
    let cleaned = NOT_WORD
        .get_or_init(|| Regex::new(r"[^\p{L}\p{N} ]+").unwrap())
        .replace_all(&text, " ");
    cleaned
        .split_whitespace()
        .filter_map(|word| {
            Some(match word {
                "the" => return None,
                "i" => "1",
                "ii" => "2",
                "iii" => "3",
                "iv" => "4",
                "v" => "5",
                "vi" => "6",
                "vii" => "7",
                "viii" => "8",
                "ix" => "9",
                "xi" => "11",
                "xii" => "12",
                "xiii" => "13",
                "xiv" => "14",
                "xv" => "15",
                "xvi" => "16",
                _ => word,
            })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn similarity(first: &str, second: &str) -> f64 {
    static NUMBERS: OnceLock<Regex> = OnceLock::new();
    let first = normalize(first);
    let second = normalize(second);
    if first.is_empty() || second.is_empty() {
        return 0.0;
    }
    if first == second {
        return 1.0;
    }
    let first_bigrams = first
        .encode_utf16()
        .filter(|character| *character != 32)
        .collect::<Vec<_>>();
    let second_bigrams = second
        .encode_utf16()
        .filter(|character| *character != 32)
        .collect::<Vec<_>>();
    if first_bigrams.len() < 2 || second_bigrams.len() < 2 {
        return 0.0;
    }
    let mut counts = HashMap::<[u16; 2], usize>::new();
    for pair in first_bigrams.windows(2) {
        *counts.entry([pair[0], pair[1]]).or_default() += 1;
    }
    let mut intersection = 0;
    for pair in second_bigrams.windows(2) {
        if let Some(count) = counts.get_mut(&[pair[0], pair[1]])
            && *count > 0
        {
            *count -= 1;
            intersection += 1;
        }
    }
    let dice = 2.0 * intersection as f64 / (first_bigrams.len() + second_bigrams.len() - 2) as f64;
    let first_words = first.split(' ').collect::<HashSet<_>>();
    let second_words = second.split(' ').collect::<HashSet<_>>();
    let common = first_words.intersection(&second_words).count();
    let jaccard = common as f64 / (first_words.len() + second_words.len() - common) as f64;
    let mut result = 0.55 * dice + 0.45 * jaccard;
    let numbers = NUMBERS.get_or_init(|| Regex::new(r"(?-u:\b[0-9]+\b)").unwrap());
    if !numbers
        .find_iter(&first)
        .map(|m| m.as_str())
        .eq(numbers.find_iter(&second).map(|m| m.as_str()))
    {
        result *= 0.5;
    }
    if format!(" {second} ").contains(format!(" {first} ").as_str())
        || format!(" {first} ").contains(format!(" {second} ").as_str())
    {
        result = (result + 0.1).min(1.0);
    }
    result
}

pub(crate) fn slug_from_input(input: &str) -> Option<String> {
    static URL: OnceLock<Regex> = OnceLock::new();
    static PLATFORM: OnceLock<Regex> = OnceLock::new();
    let input = input.trim();
    let clean = input.split(['?', '#']).next().unwrap_or("");
    if let Some(captures) = URL
        .get_or_init(|| Regex::new(r"(?i)metacritic\.com/game/([^ ]+)").unwrap())
        .captures(clean)
    {
        let parts = captures[1]
            .split('/')
            .filter(|part| !part.is_empty())
            .map(str::to_lowercase)
            .collect::<Vec<_>>();
        let platform = PLATFORM.get_or_init(|| Regex::new(r"^(pc|xbox|xbox-one|xbox-360|xbox-series-x|playstation(-\d)?|switch|wii(-u)?|3ds|ds|psp|ps-vita|stadia|ios|android)$").unwrap());
        return if parts.len() > 1 && platform.is_match(&parts[0]) {
            Some(parts[1].clone())
        } else {
            parts.first().cloned()
        };
    }
    if !input.is_empty()
        && input
            .bytes()
            .all(|character| character.is_ascii_alphanumeric() || character == b'-')
    {
        Some(input.to_ascii_lowercase())
    } else {
        None
    }
}

fn pick_best<'a>(query: &str, alternate: &str, results: &'a Value) -> Option<(&'a Value, f64)> {
    let mut best = None;
    for item in results.as_array().into_iter().flatten() {
        if !item["typeId"].is_null() && item["typeId"].as_f64() != Some(13.0) {
            continue;
        }
        if !truthy(&item["slug"]) {
            continue;
        }
        let title = item["title"].as_str().unwrap_or("");
        let score = similarity(query, title).max(similarity(alternate, title));
        if best.is_none_or(|(_, current)| score > current) {
            best = Some((item, score));
        }
    }
    best.filter(|(_, score)| *score >= 0.55)
}

fn pick_hltb<'a>(
    query: &str,
    alternate: &str,
    results: &'a Value,
    year: Option<f64>,
) -> Option<(&'a Value, f64)> {
    let mut best = None;
    for item in results.as_array().into_iter().flatten() {
        if item["type"].as_str().is_some_and(|kind| {
            ["dlc", "mod", "hack"]
                .iter()
                .any(|excluded| kind.eq_ignore_ascii_case(excluded))
        }) {
            continue;
        }
        let title = item["title"].as_str().unwrap_or("");
        let mut score = similarity(query, title).max(similarity(alternate, title));
        if let (Some(year), Some(result_year)) = (
            year.filter(|year| *year != 0.0),
            item["year"].as_f64().filter(|year| *year != 0.0),
        ) {
            let difference = (year - result_year).abs();
            if difference == 0.0 {
                score += 0.05;
            } else if difference > 2.0 {
                score -= 0.15;
            }
        }
        if !truthy(&item["main"]) && !truthy(&item["plus"]) && !truthy(&item["full"]) {
            score -= 0.05;
        }
        if best.is_none_or(|(_, current)| score > current) {
            best = Some((item, score));
        }
    }
    best.filter(|(_, score)| *score >= 0.6)
}

fn timestamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

pub(crate) async fn lookup(name: &str, override_slug: Option<String>) -> Result<Value, String> {
    let override_slug = override_slug.filter(|slug| !slug.is_empty());
    let manual = override_slug.is_some();
    let mut best = None;
    let slug = if let Some(slug) = override_slug {
        slug
    } else {
        let query = clean_title(name);
        let mut results = crate::ratings::search(&query).await?;
        let mut found =
            pick_best(&query, name, &results).map(|(item, score)| (item.clone(), score));
        if found.is_none() && query != name {
            results = crate::ratings::search(name).await?;
            found = pick_best(&query, name, &results).map(|(item, score)| (item.clone(), score));
        }
        let Some((item, score)) = found else {
            return Ok(json!({"status": "notfound", "ts": timestamp()}));
        };
        let slug = item["slug"].as_str().unwrap_or("").to_owned();
        best = Some((item, score));
        slug
    };
    let details = crate::ratings::detail(&slug).await?;
    if details.is_null() {
        return Ok(
            json!({"status": "notfound", "ts": timestamp(), "manual": manual, "slug": slug}),
        );
    }
    let candidate = best.as_ref().map(|(item, _)| item).unwrap_or(&Value::Null);
    let detail_slug = details
        .get("slug")
        .filter(|value| truthy(value))
        .cloned()
        .unwrap_or_else(|| json!(slug));
    let title = details
        .get("title")
        .filter(|value| truthy(value))
        .or_else(|| candidate.get("title").filter(|value| truthy(value)))
        .cloned()
        .unwrap_or_else(|| json!(slug));
    Ok(json!({
        "status": "ok", "slug": detail_slug, "title": title, "image": details["image"],
        "user": details["user"], "userCount": details["userCount"],
        "meta": details.get("meta").filter(|value| !value.is_null()).unwrap_or(&candidate["metascore"]),
        "metaCount": details.get("metaCount").filter(|value| truthy(value)).unwrap_or(&json!(0)),
        "year": details.get("year").filter(|value| !value.is_null()).unwrap_or(&candidate["year"]),
        "releaseDate": details.get("releaseDate").filter(|value| truthy(value)),
        "genres": details.get("genres").filter(|value| truthy(value)).cloned().unwrap_or(json!([])),
        "matchScore": best.as_ref().map(|(_, score)| *score).unwrap_or(1.0), "manual": manual, "ts": timestamp(),
    }))
}

pub(crate) async fn hltb_lookup(name: &str, mc: &Value) -> Result<Value, String> {
    let clean = clean_title(name);
    let query = mc
        .get("title")
        .and_then(Value::as_str)
        .filter(|title| !title.is_empty() && mc["status"] == "ok")
        .unwrap_or(&clean);
    let year = mc.get("year").and_then(Value::as_f64);
    let mut results = crate::lengths::search(query).await?;
    let mut best =
        pick_hltb(query, &clean, &results, year).map(|(item, score)| (item.clone(), score));
    if best.is_none() && clean != query {
        results = crate::lengths::search(&clean).await?;
        best = pick_hltb(&clean, query, &results, year).map(|(item, score)| (item.clone(), score));
    }
    let Some((item, score)) = best else {
        return Ok(json!({"status": "notfound", "ts": timestamp()}));
    };
    Ok(json!({
        "status": "ok", "id": item["id"], "title": item["title"], "year": item["year"],
        "main": item["main"], "plus": item["plus"], "full": item["full"], "count": item["count"],
        "matchScore": score, "ts": timestamp(),
    }))
}

#[cfg(test)]
#[path = "../tests/unit/matching.rs"]
mod tests;
