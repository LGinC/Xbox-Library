use crate::{index::Record, truthy, urls::MC_GAME};
use serde_json::Value;
use std::{collections::HashSet, sync::Arc};
use time::{Date, Month, OffsetDateTime, format_description::well_known::Rfc3339};

fn text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => match value.as_f64() {
            Some(0.0) => "0".into(),
            Some(number) if number.fract() == 0.0 && number.abs() < 1e21 => format!("{number:.0}"),
            _ => value.to_string(),
        },
        _ => String::new(),
    }
}

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|value: &f64| value.is_finite())
}

fn decimal(number: Option<f64>, comma: bool) -> String {
    let Some(number) = number.filter(|value| value.is_finite()) else {
        return String::new();
    };
    if number.abs() >= 1e21 {
        return number.to_string();
    }
    let bits = number.abs().to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    let mantissa = bits & ((1_u64 << 52) - 1);
    let significand = if exponent == 0 {
        mantissa
    } else {
        mantissa | (1_u64 << 52)
    };
    let exponent = if exponent == 0 {
        -1074
    } else {
        exponent - 1023 - 52
    };
    let scaled = u128::from(significand) * 10;
    let rounded = if exponent >= 0 {
        scaled << exponent as u32
    } else {
        let shift = (-exponent) as u32;
        if shift >= 128 {
            0
        } else {
            let quotient = scaled >> shift;
            let remainder = scaled & ((1_u128 << shift) - 1);
            quotient + u128::from(remainder >= (1_u128 << (shift - 1)))
        }
    };
    format!(
        "{}{}{}{}",
        if number < 0.0 { "-" } else { "" },
        rounded / 10,
        if comma { ',' } else { '.' },
        rounded % 10
    )
}

fn quoted(value: &str) -> String {
    let unsafe_start = matches!(value.chars().next(), Some('\t' | '\r' | '\n'))
        || value
            .trim_start_matches(|character: char| {
                character.is_whitespace() || character == '\u{feff}'
            })
            .starts_with(['=', '+', '-', '@']);
    format!(
        "\"{}{}\"",
        if unsafe_start { "'" } else { "" },
        value.replace('"', "\"\"")
    )
}

fn iso_date(
    value: &Value,
    local_date: &mut impl FnMut(f64) -> Result<String, String>,
) -> Result<String, String> {
    if !truthy(value) {
        return Ok(String::new());
    }
    let timestamp = if let Some(value) = value.as_str() {
        if value.len() == 10 {
            let parts = value.split('-').collect::<Vec<_>>();
            if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2
            {
                return Ok(String::new());
            }
            let date = parts[0]
                .parse::<i32>()
                .ok()
                .zip(parts[1].parse::<u8>().ok())
                .zip(parts[2].parse::<u8>().ok())
                .and_then(|((year, month), day)| {
                    Date::from_calendar_date(year, Month::try_from(month).ok()?, day).ok()
                });
            return Ok(date
                .map(|date| {
                    format!(
                        "{:04}-{:02}-{:02}",
                        date.year(),
                        u8::from(date.month()),
                        date.day()
                    )
                })
                .unwrap_or_default());
        } else {
            OffsetDateTime::parse(value, &Rfc3339)
                .ok()
                .map(|date| date.unix_timestamp_nanos() as f64 / 1_000_000.0)
        }
    } else {
        number(value).filter(|value| {
            OffsetDateTime::from_unix_timestamp_nanos(i128::from(*value as i64) * 1_000_000).is_ok()
        })
    };
    match timestamp {
        Some(timestamp) => local_date(timestamp),
        None => Ok(String::new()),
    }
}

pub(crate) fn csv(
    records: &[Arc<Record>],
    rows: &[impl std::borrow::Borrow<Value>],
    indices: &[u32],
    labels: &Value,
    mut local_date: impl FnMut(f64) -> Result<String, String>,
) -> Result<String, String> {
    if rows.len() != records.len() {
        return Err("Game index is out of date".into());
    }
    let headers = labels
        .get("headers")
        .and_then(Value::as_array)
        .filter(|headers| headers.len() == 22 && headers.iter().all(Value::is_string))
        .ok_or("Expected 22 CSV column labels")?;
    let lang = labels
        .get("lang")
        .and_then(Value::as_str)
        .filter(|lang| crate::localize::region(lang).is_ok())
        .ok_or("Invalid CSV language")?;
    let yes = labels
        .get("yes")
        .and_then(Value::as_str)
        .ok_or("Missing yes label")?;
    let no = labels
        .get("no")
        .and_then(Value::as_str)
        .ok_or("Missing no label")?;
    let devices = labels
        .get("devices")
        .and_then(Value::as_object)
        .ok_or("Missing device labels")?;
    let genres = labels
        .get("genres")
        .and_then(Value::as_object)
        .ok_or("Missing genre labels")?;
    let decimal_comma = matches!(lang, "de" | "es" | "fr" | "it" | "pt" | "ru" | "tr" | "vi");
    let separator = if decimal_comma { ";" } else { "," };
    let mut lines = vec![
        headers
            .iter()
            .map(|header| quoted(header.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(separator),
    ];

    for &position in indices {
        let position = position as usize;
        let record = records.get(position).ok_or("Invalid CSV game index")?;
        let game = &record.game;
        let row = rows[position].borrow();
        let id = game
            .get("id")
            .and_then(Value::as_str)
            .ok_or("Game has no ID")?;
        if row.get("id").and_then(Value::as_str) != Some(id) {
            return Err("Game index is out of date".into());
        }
        let mark = &record.fields["marks"];
        let mc = &record.fields["mc"];
        let hltb = &record.fields["hltb"];
        let scored = mc["status"] == "ok";
        let timed = hltb["status"] == "ok";
        let name = crate::localize::display_name(game, lang);
        let game_genres = row["genres"]
            .as_array()
            .or_else(|| scored.then(|| mc["genres"].as_array()).flatten())
            .or_else(|| game["genres"].as_array())
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|genre| {
                genres
                    .get(genre)
                    .and_then(Value::as_str)
                    .filter(|label| !label.is_empty())
                    .unwrap_or(genre)
            })
            .collect::<Vec<_>>()
            .join(", ");
        let mut seen = HashSet::new();
        let game_devices = game["devices"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter_map(|device| devices.get(device).and_then(Value::as_str))
            .filter(|device| !device.is_empty() && seen.insert(*device))
            .collect::<Vec<_>>()
            .join(", ");
        let link = if scored && truthy(&mc["slug"]) {
            format!("{MC_GAME}{}/", text(&mc["slug"]))
        } else {
            String::new()
        };
        let owned = if game["owned"].is_null() {
            ""
        } else if truthy(&game["owned"]) {
            yes
        } else {
            no
        };
        let fields = [
            name.to_owned(),
            if scored {
                text(&mc["title"])
            } else {
                String::new()
            },
            if scored {
                decimal(number(&mc["user"]), decimal_comma)
            } else {
                String::new()
            },
            if scored && truthy(&mc["userCount"]) {
                text(&mc["userCount"])
            } else {
                String::new()
            },
            if scored {
                text(&mc["meta"])
            } else {
                String::new()
            },
            if truthy(&row["year"]) {
                text(&row["year"])
            } else {
                String::new()
            },
            game_genres,
            if timed {
                decimal(number(&hltb["main"]), decimal_comma)
            } else {
                String::new()
            },
            if timed {
                decimal(number(&hltb["plus"]), decimal_comma)
            } else {
                String::new()
            },
            if timed {
                decimal(number(&hltb["full"]), decimal_comma)
            } else {
                String::new()
            },
            if truthy(&game["minutes"]) {
                decimal(
                    number(&game["minutes"]).map(|minutes| minutes / 60.0),
                    decimal_comma,
                )
            } else {
                String::new()
            },
            if truthy(&mark["rating"]) {
                text(&mark["rating"])
            } else {
                String::new()
            },
            if truthy(&mark["note"]) {
                text(&mark["note"])
            } else {
                String::new()
            },
            game_devices,
            if truthy(&game["gamePass"]) { yes } else { "" }.to_owned(),
            owned.to_owned(),
            iso_date(&game["acquired"], &mut local_date)?,
            iso_date(&game["lastPlayed"], &mut local_date)?,
            if truthy(&row["played"]) { yes } else { "" }.to_owned(),
            if truthy(&mark["later"]) { yes } else { "" }.to_owned(),
            text(&row["prog"]),
            link,
        ];
        lines.push(
            fields
                .iter()
                .map(|field| quoted(field))
                .collect::<Vec<_>>()
                .join(separator),
        );
    }
    Ok(format!("\u{feff}{}", lines.join("\r\n")))
}

#[cfg(test)]
#[path = "../tests/unit/export.rs"]
mod tests;
