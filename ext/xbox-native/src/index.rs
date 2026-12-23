use nsh_core::prelude::*;
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::{awards, browse, matching::normalize, profile, summary, trends, truthy};

fn timestamp(value: &Value) -> Option<i64> {
    if let Some(ms) = value.as_i64() {
        return Some(ms);
    }
    let date = value.as_str()?;
    let full = if date.len() == 10 {
        format!("{date}T00:00:00Z")
    } else {
        date.to_owned()
    };
    OffsetDateTime::parse(&full, &Rfc3339)
        .ok()
        .map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
}

fn above(value: f64, minimum: &Value, scale: f64) -> bool {
    let threshold = minimum
        .as_f64()
        .or_else(|| minimum.as_str()?.parse().ok())
        .unwrap_or_default();
    if threshold > 0.0 {
        value >= threshold * scale
    } else {
        value > 0.0
    }
}

fn row(g: &Value, data: &Value) -> Value {
    let id = g["id"].as_str().unwrap_or_default();
    let settings = &data["settings"];
    let mark = &data["marks"][id];
    let mc = &data["mc"][id];
    let h = &data["hltb"][id];
    let mc = if mc["status"] == "ok" {
        mc
    } else {
        &Value::Null
    };
    let h = if h["status"] == "ok" { h } else { &Value::Null };
    let minutes = g["minutes"].as_f64().unwrap_or_default();
    let progress = g["progress"].as_f64().unwrap_or_default();
    let touched =
        truthy(&g["played"]) || truthy(&g["lastPlayed"]) || minutes > 0.0 || progress > 0.0;
    let auto = if settings["rule"] == false {
        touched
    } else {
        above(minutes, &settings["minHours"], 60.0) || above(progress, &settings["minPct"], 1.0)
    };
    let played = truthy(&mark["played"]) || (!truthy(&mark["unplayed"]) && auto);
    let year = mc["year"].as_i64().or_else(|| h["year"].as_i64());
    let plus = ["plus", "main", "full"]
        .iter()
        .find_map(|key| h[*key].as_f64());
    let legacy = g["devices"]
        .as_array()
        .is_some_and(|devices| devices.iter().any(|d| d == "Xbox" || d == "Xbox360"));
    let suspicious = !truthy(&mc["manual"])
        && mc["year"].as_i64().is_some_and(|year| year < 2005)
        && !legacy
        && g["owned"] != false;
    let translations = g["localized"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(|item| item["name"].as_str());
    let search = [g["name"].as_str(), mc["title"].as_str()]
        .into_iter()
        .flatten()
        .chain(translations)
        .map(normalize)
        .collect::<Vec<_>>()
        .join("\n");
    let last = timestamp(&g["lastPlayed"]);
    json!({
        "id":id,"name":g["name"],"search":search,"type":g["type"],"devices":g["devices"],
        "gamePass":g["gamePass"],"owned":g["owned"],"played":played,"touched":touched,
        "later":mark["later"],"marked":mark["played"],"rating":mark["rating"],
        "genres":mc["genres"],"user":mc["user"],"meta":mc["meta"],"votes":mc["userCount"],
        "year":year,"sus":suspicious,"plus":plus,"main":h["main"],"full":h["full"].as_f64().or(plus),
        "minutes":g["minutes"],"hrs":minutes/60.0,"hasMin":minutes>0.0,"prog":g["progress"],
        "ach":g["ach"],"acq":timestamp(&g["acquired"]),"last":last.or_else(||mark["played"].as_i64()),
    })
}

/// A read-only revision of the library, including its precomputed search keys.
#[class(interface)]
pub struct GameIndex {
    pub(crate) data: Value,
    rows: Vec<Value>,
    seen: std::collections::HashSet<u32>,
}

impl GameIndex {
    pub(crate) fn build(data: Value) -> Self {
        let rows = data["games"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|g| row(g, &data))
            .collect();
        Self {
            data,
            rows,
            seen: Default::default(),
        }
    }

    fn text(&self, key: &str) -> &str {
        self.data[key].as_str().unwrap_or_default()
    }

    fn display(&self, i: usize) -> &str {
        let game = &self.data["games"][i];
        game["localized"][self.text("lang")]["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| game["name"].as_str())
            .unwrap_or_default()
    }

    fn scope(&self, report: bool) -> std::borrow::Cow<'_, [Value]> {
        if report && self.data["statsPrefs"]["scope"] == "owned" {
            std::borrow::Cow::Owned(
                self.rows
                    .iter()
                    .filter(|row| row["owned"] != false)
                    .cloned()
                    .collect(),
            )
        } else {
            std::borrow::Cow::Borrowed(&self.rows)
        }
    }
}

#[class]
impl GameIndex {
    /// Only the visible games and the preferences needed by controls.
    pub fn view(&self) -> Value {
        let data = &self.data;
        let lang = self.text("lang");
        let mut genres = std::collections::BTreeSet::new();
        let games = self.rows.iter().enumerate().map(|(i, r)| {
            let g = &data["games"][i];
            let id = r["id"].as_str().unwrap_or_default();
            let mc = &data["mc"][id];
            let image = [&g["localized"][lang]["img"], &g["img"], &mc["image"]].into_iter()
                .filter_map(Value::as_str).find(|url|url.starts_with("https://"));
            genres.extend(r["genres"].as_array().into_iter().flatten().filter_map(Value::as_str));
            json!({
                "id":id, "name":g["name"], "title":self.display(i), "image":image,
                "devices":g["devices"], "gamePass":g["gamePass"], "minutes":g["minutes"],
                "progress":g["progress"], "ach":g["ach"], "acquired":g["acquired"], "lastPlayed":g["lastPlayed"],
                "productId":g["productId"], "played":r["played"], "sus":r["sus"], "year":r["year"], "hours":r["plus"],
                "mark":data["marks"][id], "score":mc, "length":data["hltb"][id], "slug":data["overrides"][id]
            })
        }).collect::<Vec<_>>();
        json!({
            "games":games, "genres":genres, "lang":lang, "gamertag":data["account"]["gamertag"],
            "hiddenCount":data["hidden"].as_object().map_or(0, |map|map.len()),
            "layout":data["layout"], "view":data["view"], "libraryView":data["libraryView"],
            "settings":data["settings"], "sort":data["sort"], "filters":data["filters"],
            "statsScope":data["statsPrefs"]["scope"], "pickScope":data["pickScope"], "pickMood":data["pickMood"]
        })
    }

    /// Count matches for uncommitted filter controls.
    pub fn count(&self, filters: Value, query: String) -> u32 {
        browse::filter(&self.rows, self.text("libraryView"), &filters, &query).len() as u32
    }

    /// The runtime supplies locale-aware string collation. Rust controls filtering and ordering.
    pub fn list(
        &self,
        query: String,
        #[args(left, right)] collate: Callback<(String, String), i32>,
    ) -> Vec<u32> {
        let mut indices = browse::filter(
            &self.rows,
            self.text("libraryView"),
            &self.data["filters"],
            &query,
        );
        let descending = self.data["sort"]["dir"] == "desc";
        let key = self.data["sort"]["key"].as_str().unwrap_or_default();
        if key == "name" {
            indices.sort_by(|a, b| {
                let a = self.display(*a as usize);
                let b = self.display(*b as usize);
                let order = collate
                    .call((a.to_owned(), b.to_owned()))
                    .map(|n| n.cmp(&0))
                    .unwrap_or_else(|_| a.cmp(b));
                if descending { order.reverse() } else { order }
            });
        } else {
            browse::sort(&self.rows, &mut indices, key, descending);
        }
        indices
    }

    /// Draw without replacement until the current pool is exhausted.
    pub fn pick(&mut self, query: String, random: f64, restart: bool) -> Option<u32> {
        let candidates = browse::filter(&self.rows, "all", &self.data["filters"], &query);
        let pool = browse::pick(
            &self.rows,
            &candidates,
            self.text("pickScope"),
            self.text("pickMood"),
        );
        if restart || pool.iter().all(|i| self.seen.contains(i)) {
            self.seen.clear();
        }
        let fresh: Vec<_> = pool
            .into_iter()
            .filter(|i| !self.seen.contains(i))
            .collect();
        let i = browse::draw(&self.rows, &fresh, random)?;
        self.seen.insert(i);
        Some(i)
    }

    /// Choose the daily suggestion or reshuffle it with a fresh draw.
    pub fn today(&self, random: Option<f64>) -> Option<u32> {
        let all: Vec<_> = (0..self.rows.len() as u32).collect();
        let pool = browse::pick(&self.rows, &all, "all", "any");
        let seed = random.unwrap_or_else(|| {
            (OffsetDateTime::now_utc().unix_timestamp().div_euclid(86400) as f64 * 0.618034).fract()
        });
        browse::draw(&self.rows, if pool.is_empty() { &all } else { &pool }, seed)
    }

    /// Find up to five related titles.
    pub fn similar(&self, id: String) -> Vec<u32> {
        browse::similar(&self.rows, &id)
    }

    /// Calculate chart data for the library or the selected report scope.
    pub fn summary(&self, report: bool) -> Value {
        let now = OffsetDateTime::now_utc();
        let rows = self.scope(report);
        let mut stats = summary::summary(&rows, now.year(), u8::from(now.month()) as u32);
        let daily = self.data["settings"]["daily"].as_f64().unwrap_or(2.0);
        stats["days"] = json!((stats["hours"].as_f64().unwrap_or_default() / daily).ceil());
        stats["anniversary"] = json!(rows.iter().find_map(|r| {
            let d = OffsetDateTime::from_unix_timestamp(r["acq"].as_i64()? / 1000).ok()?;
            (d.year() < now.year() && d.month() == now.month() && d.day() == now.day())
                .then_some(&r["id"])
        }));
        stats
    }

    /// Calculate personal reports for the current scope.
    pub fn analyze(&self) -> Value {
        let mut rows = self.scope(true).into_owned();
        for row in &mut rows {
            if row["owned"].is_null() {
                row["owned"] = json!(true);
            }
        }
        json!({
            "profile":profile::profile(&rows, OffsetDateTime::now_utc().year()), "awards":awards::awards(&rows),
            "picks":awards::picks(&rows), "relations":trends::correlations(&rows), "series":trends::franchises(&rows)
        })
    }

    /// Export displayed positions using translated column and category labels.
    pub fn csv(&self, indices: Vec<u32>, labels: Value) -> Result<String, String> {
        crate::export::csv(&self.data, &self.rows, &indices, &labels)
    }
}

#[cfg(test)]
#[path = "../tests/unit/index.rs"]
mod tests;
