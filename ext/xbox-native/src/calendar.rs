use std::collections::BTreeMap;
use time::OffsetDateTime;

pub(crate) struct Calendar<F> {
    month_start: F,
    starts: BTreeMap<i32, i64>,
}

impl<F: FnMut(i32, u32) -> Result<f64, String>> Calendar<F> {
    pub(crate) fn new(month_start: F) -> Self {
        Self {
            month_start,
            starts: BTreeMap::new(),
        }
    }

    fn start(&mut self, period: i32) -> Result<i64, String> {
        if let Some(&at) = self.starts.get(&period) {
            return Ok(at);
        }
        let at = (self.month_start)(period.div_euclid(12), period.rem_euclid(12) as u32 + 1)?;
        if !at.is_finite() || at.fract() != 0.0 || at.abs() > 8.64e15 {
            return Err("Invalid local month boundary".into());
        }
        self.starts.insert(period, at as i64);
        Ok(at as i64)
    }

    pub(crate) fn period(&mut self, at: i64) -> Result<Option<(i32, u32)>, String> {
        let Ok(utc) = OffsetDateTime::from_unix_timestamp(at.div_euclid(1000)) else {
            return Ok(None);
        };
        let mut period = utc.year() * 12 + i32::from(u8::from(utc.month())) - 1;
        let start = self.start(period)?;
        let end = self.start(period + 1)?;
        if end <= start {
            return Err("Invalid local month range".into());
        }
        // Local midnight can fall on either side of the UTC month boundary, including DST.
        if at < start {
            period -= 1;
        } else if at >= end {
            period += 1;
        }
        Ok(Some((
            period.div_euclid(12),
            period.rem_euclid(12) as u32 + 1,
        )))
    }
}

#[cfg(test)]
pub(crate) fn utc_month_start(year: i32, month: u32) -> Result<f64, String> {
    time::Date::from_calendar_date(
        year,
        (month as u8).try_into().map_err(|_| "Invalid month")?,
        1,
    )
    .map(|day| (day.midnight().assume_utc().unix_timestamp() * 1000) as f64)
    .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "../tests/unit/calendar.rs"]
mod tests;
