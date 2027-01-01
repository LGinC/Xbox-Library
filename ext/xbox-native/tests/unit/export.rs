use super::*;
use crate::index::GameIndex;
use serde_json::json;

fn labels(lang: &str) -> Value {
    json!({"headers":(0..22).map(|index| format!("column{index}")).collect::<Vec<_>>(), "lang":lang, "yes":"Yes", "no":"No", "devices":{"PC":"PC","Win32":"PC","XboxSeries":"Series X|S"}, "genres":{"Action":"动作"}})
}

fn day_at_offset(ms: f64, hours: i8) -> Result<String, String> {
    let date = OffsetDateTime::from_unix_timestamp_nanos((ms as i128) * 1_000_000)
        .map_err(|error| error.to_string())?;
    Ok(date
        .to_offset(time::UtcOffset::from_hms(hours, 0, 0).unwrap())
        .date()
        .to_string())
}

fn utc_date(ms: f64) -> Result<String, String> {
    day_at_offset(ms, 0)
}

#[test]
fn quotes_localized_values_and_deduplicates_devices() {
    let data = json!({
        "games":[{"id":"g","name":"Game","localized":{"zh-CN":{"name":"游戏"}},"minutes":150,"devices":["PC","Win32","XboxSeries"],"gamePass":true,"owned":false,"acquired":"2024-05-12","lastPlayed":"2025-03-02T23:59:00-02:00","progress":0}],
        "marks":{"g":{"note":"He said \"yes\", twice","rating":9,"later":5}},
        "mc":{"g":{"status":"ok","title":"Game","user":8.25,"userCount":4,"meta":91,"genres":["Action"],"slug":"game"}},
        "hltb":{"g":{"status":"ok","main":12.5,"plus":20,"full":30}}
    });
    let rows = vec![json!({"id":"g","played":true,"year":2024,"prog":0})];
    let index = GameIndex::build(data);
    let result = csv(&index.records, &rows, &[0], &labels("zh-CN"), utc_date).unwrap();
    assert!(result.starts_with('\u{feff}'));
    assert!(result.contains("\"游戏\",\"Game\",\"8.3\",\"4\",\"91\",\"2024\",\"动作\""));
    assert!(result.contains("\"He said \"\"yes\"\", twice\""));
    assert!(result.contains("\"PC, Series X|S\""));
    assert!(result.contains("\"Yes\",\"No\",\"2024-05-12\",\"2025-03-03\",\"Yes\",\"Yes\",\"0\""));
    assert!(result.ends_with(&format!("\"{MC_GAME}game/\"")));
}

#[test]
fn decimal_comma_locales_use_semicolons_and_caller_order() {
    let data = json!({"games":[{"id":"first","name":"First"},{"id":"second","name":"Second"}],"mc":{"first":{"status":"ok","user":8.5},"second":{"status":"ok","user":1.15}}});
    let rows = vec![json!({"id":"first"}), json!({"id":"second"})];
    let index = GameIndex::build(data);
    for lang in ["de", "es", "fr", "it", "pt", "ru", "tr", "vi"] {
        let result = csv(&index.records, &rows, &[1, 0], &labels(lang), utc_date).unwrap();
        let lines = result.split("\r\n").collect::<Vec<_>>();
        assert!(lines[1].starts_with("\"Second\";\"\";\"1,1\""));
        assert!(lines[2].starts_with("\"First\";\"\";\"8,5\""));
    }
}

#[test]
fn prefixes_formulas_and_controls_before_csv_quoting() {
    let data = json!({"games":[{"id":"g","name":" \t=SUM(1,2)"}],"marks":{"g":{"note":"\u{feff}@danger"}}});
    let rows = vec![json!({"id":"g"})];
    let mut labels = labels("en");
    labels["headers"][0] = json!("\tHeader");
    let index = GameIndex::build(data);
    let result = csv(&index.records, &rows, &[0], &labels, utc_date).unwrap();
    assert!(result.contains("\"'\tHeader\""));
    assert!(result.contains("\"' \t=SUM(1,2)\""));
    assert!(result.contains("\"'\u{feff}@danger\""));
}

#[test]
fn missing_statuses_and_invalid_indices_are_safe() {
    let data = json!({"games":[{"id":"g","name":"Game","acquired":"not-a-date"}],"mc":{"g":{"status":"error","title":"Ignored","user":8}},"hltb":{"g":{"status":"notfound","main":10}}});
    let rows = vec![json!({"id":"g"})];
    let records = GameIndex::build(data).records;
    let result = csv(&records, &rows, &[0], &labels("en"), utc_date).unwrap();
    assert!(!result.contains("Ignored"));
    assert!(!result.contains("not-a-date"));
    assert!(csv(&records, &rows, &[0], &labels("unknown"), utc_date).is_err());
    assert!(csv(&records, &rows, &[1], &labels("en"), utc_date).is_err());
    assert!(csv(&records, &[] as &[Value], &[0], &labels("en"), utc_date).is_err());
    assert!(
        csv(
            &records,
            &[json!({"id":"other"})],
            &[0],
            &labels("en"),
            utc_date
        )
        .is_err()
    );
}

#[test]
fn timestamps_use_local_dates_and_plain_dates_do_not_shift() {
    let timestamp = OffsetDateTime::parse("2025-01-01T00:30:00Z", &Rfc3339)
        .unwrap()
        .unix_timestamp()
        * 1_000;
    let data = json!({"games":[
        {"id":"first","name":"First","acquired":"2025-01-01","lastPlayed":"2024-12-31T18:30:00+02:00"},
        {"id":"second","name":"Second","acquired":timestamp,"lastPlayed":"2025-02-30"}
    ]});
    let rows = vec![json!({"id":"first"}), json!({"id":"second"})];
    let index = GameIndex::build(data);
    let mut converted = Vec::new();
    let east = csv(&index.records, &rows, &[0, 1], &labels("en"), |ms| {
        converted.push(ms);
        day_at_offset(ms, 8)
    })
    .unwrap();
    let east = east.split("\r\n").collect::<Vec<_>>();
    assert!(east[1].contains("\"2025-01-01\",\"2025-01-01\""));
    assert!(east[2].contains("\"2025-01-01\",\"\""));
    assert_eq!(converted.len(), 2);

    let west = csv(&index.records, &rows, &[0, 1], &labels("en"), |ms| {
        day_at_offset(ms, -8)
    })
    .unwrap();
    let west = west.split("\r\n").collect::<Vec<_>>();
    assert!(west[1].contains("\"2025-01-01\",\"2024-12-31\""));
    assert!(west[2].contains("\"2024-12-31\",\"\""));

    let error = csv(&index.records, &rows, &[0], &labels("en"), |_| {
        Err("local date failed".into())
    })
    .unwrap_err();
    assert_eq!(error, "local date failed");
}

#[test]
fn decimals_match_javascript_rounding() {
    assert_eq!(decimal(Some(8.25), false), "8.3");
    assert_eq!(decimal(Some(1.15), false), "1.1");
    assert_eq!(decimal(Some(-1.25), true), "-1,3");
    assert_eq!(decimal(Some(-0.01), false), "-0.0");
}

#[test]
fn exports_store_genres_without_a_metacritic_match() {
    let data = json!({"games":[{"id":"g","name":"Game","genres":["Action"]}]});
    let rows = vec![json!({"id":"g","genres":["Action"]})];
    let index = GameIndex::build(data);
    let result = csv(&index.records, &rows, &[0], &labels("zh-CN"), utc_date).unwrap();
    assert!(result.contains("\"动作\""));
}
