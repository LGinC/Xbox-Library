use super::*;

#[test]
fn chinese_titles_remain_distinct() {
    let games = merge_library(
        &[
            json!({"name":"光环","productId":"P1"}),
            json!({"name":"极限竞速","productId":"P2"}),
        ],
        &[],
    );
    assert_eq!(games.len(), 2);
    assert_eq!(games[0]["name"], "光环");
    assert_eq!(games[1]["name"], "极限竞速");
}

#[test]
fn owned_and_history_merge_and_extras_are_skipped() {
    let owned = [
        json!({"productId":"9P1","name":"Hades","titleId":"123","acquired":"2021-01-02T00:00:00Z"}),
        json!({"productId":"9P2","name":"Hades Soundtrack","titleId":"999"}),
    ];
    let played = [
        json!({"id":"123","name":"Hades","type":"Game","devices":["PC"],"progress":30,"ach":{"cur":1,"total":2,"gs":5,"gsTotal":10}}),
        json!({"id":"456","name":"Halo Infinite","type":"Game","devices":["XboxSeries"],"gamePass":true}),
    ];
    let games = merge_library(&owned, &played);
    assert_eq!(games.len(), 2);
    assert_eq!(games[0]["owned"], true);
    assert_eq!(games[0]["played"], true);
    assert_eq!(games[0]["progress"], 30);
    assert_eq!(games[0]["ach"]["gs"], 5);
    assert_eq!(games[1]["owned"], false);
}

#[test]
fn history_matches_owned_by_cleaned_title_and_remembers_its_id() {
    let owned = [json!({"productId":"9P1","name":"Forza Horizon 5 Premium Edition"})];
    let played = [
        json!({"id":"42","name":"Forza Horizon 5","devices":["PC"]}),
        json!({"id":"42","name":"Different localization"}),
    ];
    let games = merge_library(&owned, &played);
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["id"], "p:9P1");
    assert_eq!(games[0]["titleId"], "42");
    assert_eq!(games[0]["played"], true);
    assert_eq!(games[0]["name"], "Forza Horizon 5 Premium Edition");
}
