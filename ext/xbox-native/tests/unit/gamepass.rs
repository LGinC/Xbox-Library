use super::*;
use serde_json::json;

const FIRST: &str = "9NBFGKQLMV33";
const SECOND: &str = "9NFZHXPSB473";
const THIRD: &str = "9NQPJ4M6SMDF";
const FOURTH: &str = "9P54Q8W3TF4W";
const PUBLIC: &str = "9N5NPMGBPCCR";
const START: &str = "2027-01-07T17:00:00Z";
const LATER: &str = "2027-01-14T00:00:00Z";

fn date(text: &str) -> i64 {
    products::utc_date(&json!(text)).unwrap()
}
fn now() -> i64 {
    date("2026-12-29T00:00:00Z")
}

fn arrivals(ids: &[&str], items: &[Value]) -> ArrivalCatalog {
    let mut data = ArrivalCatalog {
        games: Vec::new(),
        checked_at: now(),
        partial: false,
        expires_at: 0,
    };
    data.batch(
        &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        items,
    );
    data
}

#[test]
fn sigl_metadata_and_ids_are_checked_before_products_are_requested() {
    let ids = |body: Value| catalog_ids(body.to_string().as_bytes(), CONSOLE_LEAVING);
    assert_eq!(
        ids(json!([{"siglId":CONSOLE_LEAVING}, {"id":FIRST.to_lowercase()}])).unwrap(),
        [FIRST]
    );
    for body in [
        json!([]),
        json!([{"siglId":PC_LEAVING}]),
        json!([{"siglId":CONSOLE_LEAVING},{"id":"bad"}]),
    ] {
        assert!(ids(body).is_none());
    }
    let mut items = vec![json!({"id":FIRST}); 5001];
    items[0] = json!({"siglId":CONSOLE_LEAVING});
    assert!(ids(Value::Array(items)).is_none());
}

#[test]
fn arrival_dates_follow_each_platform_and_only_requested_games() {
    let data = arrivals(
        &[FIRST, THIRD],
        &[
            json!({"productId":FIRST, "title":" Cross Platform ", "availableOn":["XboxOne", "XboxSeriesX", "PC"],
            "releaseDate":"2027-01-06T00:00:00Z", "passMetadataByPassProductId":{
                "CFQ7TTC0K6L8":{"entryDateUTC":START}, "CFQ7TTC0KHS0":{"entryDateUTC":START},
                "CFQ7TTC0KGQ8":{"entryDateUTC":START}, "CFQ7TTC0P85B":{"entryDateUTC":LATER}
            }}),
            json!({"productId":THIRD, "title":"Already Added", "availableOn":["XboxSeriesX"],
            "passMetadataByPassProductId":{"CFQ7TTC0KHS0":{"entryDateUTC":"2026-12-01T00:00:00Z"}}}),
            json!({"productId":PUBLIC, "title":"Not in Feed", "availableOn":["PC"]}),
        ],
    );
    assert!(data.valid());
    assert_eq!(data.games.len(), 1);
    let game = &data.games[0];
    assert_eq!(game.id, FIRST);
    assert_eq!(game.title, "Cross Platform");
    assert_eq!(game.entries[0].platforms, ["Xbox One", "Xbox Series X|S"]);
    assert_eq!(game.entries[0].date, Some(date(START)));
    assert_eq!(game.entries[0].plans, ["Game Pass Ultimate"]);
    assert_eq!(game.entries[1].platforms, ["PC"]);
    assert_eq!(game.entries[1].date, Some(date(START)));
    assert_eq!(game.entries[1].plans, ["PC Game Pass"]);
    assert_eq!(game.entries[2].date, Some(date(LATER)));
    assert_eq!(game.entries[2].platforms, ["Xbox One", "Xbox Series X|S"]);
    assert_eq!(game.entries[2].plans, ["Game Pass Premium"]);
    assert!(
        game.entries
            .iter()
            .all(|entry| !entry.plans.iter().any(|p| p == "Game Pass for Console"))
    );
    assert_eq!(data.expiry(), now() + 5 * DAY);
}

#[test]
fn pending_and_retired_passes_do_not_imply_platform_support() {
    let data = arrivals(
        &[FIRST, SECOND],
        &[
            json!({"productId":FIRST,"title":"Console Only","availableOn":["XboxSeriesX"],"passMetadataByPassProductId":{
                "CFQ7TTC0K6L8":{"entryDateUTC":START}, "CFQ7TTC0KGQ8":{"entryDateUTC":START}
            }}),
            json!({"productId":SECOND,"title":"Pending","availableOn":["PC"],"passMetadataByPassProductId":{
                "CFQ7TTC0KGQ8":{"entryDateUTC":"9998-12-30T00:00:00Z"}, "CFQ7TTC10QFD":{"entryDateUTC":"9999-12-31T00:00:00Z"}
            }}),
        ],
    );
    assert_eq!(
        data.games.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        [FIRST, SECOND]
    );
    assert_eq!(
        data.games[0].entries,
        [ArrivalEntry {
            platforms: vec!["Xbox Series X|S".into()],
            date: Some(date(START)),
            plans: vec![]
        }]
    );
    assert_eq!(
        data.games[1].entries,
        [ArrivalEntry {
            platforms: vec!["PC".into()],
            date: None,
            plans: vec!["PC Game Pass".into(), "Game Pass (Starter Edition)".into()]
        }]
    );
}

#[test]
fn invalid_expired_and_duplicate_products_are_excluded_but_unknown_dates_are_pending() {
    let data = arrivals(
        &[FIRST, SECOND, THIRD, PUBLIC, "bad"],
        &[
            json!({"productId":FIRST,"title":"Existing Game","releaseDate":"2024-05-01T00:00:00Z","availableOn":["PC"],
            "passMetadataByPassProductId":{"CFQ7TTC0KGQ8":{"entryDateUTC":START}}}),
            json!({"productId":FIRST,"title":"Duplicate"}),
            json!({"productId":SECOND,"title":"Unknown Date","availableOn":["PC"]}),
            json!({"productId":THIRD,"title":"Expired","availableOn":["XboxSeriesX"],
            "passMetadataByPassProductId":{"CFQ7TTC0KHS0":{"entryDateUTC":START,"exitDateUTC":"2026-12-20T00:00:00Z"}}}),
            json!({"productId":PUBLIC,"title":"   ","availableOn":["PC"]}),
            json!({"productId":"bad","title":"Invalid ID"}),
        ],
    );
    assert!(data.partial && !data.valid());
    assert_eq!(
        data.games.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        [FIRST, SECOND]
    );
    assert_eq!(data.games[0].entries[0].date, Some(date(START)));
    assert_eq!(
        data.games[1].entries,
        [ArrivalEntry {
            platforms: vec!["PC".into()],
            date: None,
            plans: vec![]
        }]
    );
}

#[test]
fn pc_does_not_inherit_the_earlier_ultimate_date_and_matching_cloud_dates_merge() {
    let console = "2027-03-04T00:00:00Z";
    let pc = "2027-03-04T05:00:00Z";
    let entries = arrival_entries(
        &json!({"availableOn":["XboxSeriesX","PC","XCloud"], "passMetadataByPassProductId":{
            "CFQ7TTC0KHS0":{"entryDateUTC":console}, "CFQ7TTC0KGQ8":{"entryDateUTC":pc}
        }}),
        now(),
    );
    assert_eq!(entries.len(), 2);
    assert_eq!(
        entries[0].platforms,
        ["Xbox Series X|S", "Xbox Cloud Gaming"]
    );
    assert_eq!(entries[0].date, Some(date(console)));
    assert_eq!(entries[1].platforms, ["PC"]);
    assert_eq!(entries[1].date, Some(date(pc)));
    assert_eq!(entries[1].plans, ["PC Game Pass"]);
}

#[test]
fn essential_is_preferred_but_pc_and_starter_stay_independent() {
    let entries = arrival_entries(
        &json!({"availableOn":["XboxSeriesX","PC"],"passMetadataByPassProductId":{
            "CFQ7TTC0K5DJ":{"entryDateUTC":START}, "CFQ7TTC0P85B":{"entryDateUTC":START},
            "CFQ7TTC0KHS0":{"entryDateUTC":START}, "CFQ7TTC0KGQ8":{"entryDateUTC":START},
            "CFQ7TTC10QFD":{"entryDateUTC":START}
        }}),
        now(),
    );
    assert_eq!(
        entries[0].plans,
        ["Game Pass Essential", "Game Pass (Starter Edition)"]
    );
    assert_eq!(
        entries[1].plans,
        [
            "Game Pass Essential",
            "PC Game Pass",
            "Game Pass (Starter Edition)"
        ]
    );
}

#[test]
fn leaving_catalog_keeps_unique_products_and_the_earliest_plausible_exit() {
    let mut data: LeavingData = serde_json::from_value(json!({
        "console":[FIRST,THIRD,FOURTH,PUBLIC],"pc":[FIRST, SECOND,FIRST],"exitDates":{},"plans":{},"titles":{},
        "detailsFailed":false,"checkedAt":now()
    })).unwrap();
    let ids = data.platforms.ids();
    assert_eq!(ids, [FIRST, THIRD, FOURTH, PUBLIC, SECOND]);
    data.batch(
        &ids,
        &[
            json!({"productId":FIRST, "title":"Catalog Title", "passMetadataByPassProductId":{
                "CFQ7TTC0KHS0":{"exitDateUTC":"2027-01-01T10:00:00Z"},
                "CFQ7TTC0P85B":{"exitDateUTC":"9999-12-31T00:00:00Z"},
                "unknown":{"exitDateUTC":"2027-01-02T10:00:00Z"}
            }}),
            json!({"productId":SECOND,"title":"Base Title","passMetadataByPassProductId":{}}),
            json!({"productId":THIRD,"title":"Third"}),
            json!({"productId":FOURTH,"title":"Fourth"}),
            json!({"productId":PUBLIC,"title":"Public Game"}),
        ],
        now(),
    );
    assert!(data.valid());
    assert_eq!(
        data.exit_dates,
        HashMap::from([(FIRST.to_owned(), date("2027-01-01T10:00:00Z"))])
    );
    let games = data.view(now() + DAY).games;
    assert_eq!(games.len(), 5);
    assert!(games[0].console && games[0].pc);
    assert_eq!(games[0].day, Some(date("2026-12-31T00:00:00Z")));
    assert!(!games[4].console && games[4].pc);
    assert_eq!(games[3].title, "Public Game");
}

#[test]
fn exact_library_match_beats_a_single_base_and_ambiguous_games_are_not_linked() {
    let data = crate::model::open(json!({"games":[
        {"id":"fallback","name":"Fallback","baseProductIds":[FIRST]},
        {"id":"owned","name":"Owned","productId":FIRST.to_lowercase(),"owned":true},
        {"id":"finished","name":"Finished","baseProductIds":[SECOND]},
        {"id":"unplayed","name":"Unplayed","productId":THIRD,"played":false},
        {"id":"notpass","name":"Not Pass","productId":FOURTH,"gamePass":false},
        {"id":"ambiguous","name":"Ambiguous","baseProductIds":[PUBLIC,SECOND]},
        {"id":"one","name":"One","baseProductIds":["9ABCDEF00001"]},
        {"id":"two","name":"Two","baseProductIds":["9ABCDEF00001"]}
    ],"marks":{"finished":{"status":"finished"}}}))
    .unwrap();
    let index = GameIndex::build(data);
    let matches = leaving_matches(
        &index,
        [FIRST, SECOND, THIRD, FOURTH, PUBLIC, "9ABCDEF00001"]
            .map(str::to_owned)
            .into(),
    );
    assert_eq!(
        matches
            .iter()
            .map(|m| m.game_id.as_deref())
            .collect::<Vec<_>>(),
        [
            Some("owned"),
            Some("finished"),
            Some("unplayed"),
            Some("notpass"),
            None,
            None
        ]
    );
    assert!(!matches[0].base && matches[1].base);
    assert_eq!(matches[1].remaining, Some(0.0));
}

#[test]
fn completion_requires_known_playtime_and_valid_main_story_unless_finished() {
    for (minutes, expected) in [(150, 7.5), (0, 10.0), (900, 0.0)] {
        assert_eq!(
            remaining(&json!({"minutes":minutes,"main":10})),
            Some(expected)
        );
    }
    assert_eq!(remaining(&json!({"status":"finished"})), Some(0.0));
    for row in [
        Value::Null,
        json!({"main":10}),
        json!({"minutes":-1,"main":10}),
        json!({"minutes":0,"main":0}),
        json!({"minutes":0,"main":null}),
        json!({"minutes":null,"main":10}),
    ] {
        assert_eq!(remaining(&row), None);
    }
    let index = GameIndex::build(
        crate::model::open(
            json!({"games":[{"id":"game","name":"Game","minutes":0,"productId":FIRST}],
        "hltb":{"game":{"status":"error","main":10}}}),
        )
        .unwrap(),
    );
    assert_eq!(
        leaving_matches(&index, vec![FIRST.into()])[0].remaining,
        None
    );
}
