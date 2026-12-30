use super::*;

#[test]
fn saves_corrections_but_never_imports_ownership_or_ambiguous_order() {
    let group = |works: Value| json!([{"name":"Orbit", "story":true, "works":works}]);
    assert!(valid(&json!([])));
    assert!(valid(&group(json!([
        {"title":"Orbit", "date":"1998", "link":"none"},
        {"title":"Orbit", "date":"2024-02-29", "link":"p:9NNX1VVR3KNQ"},
        {"title":"Orbit III", "link":"g:m:orbit3"}, {"title":"Orbit IV"}
    ]))));
    for bad in [
        json!([{"title":"Orbit", "owned":true}]),
        json!([{"title":"Orbit", "date":"2023-02-29"}]),
        json!([{"title":"Orbit", "date":"20例01231"}]),
        json!([{"title":"Orbit", "link":"p:bad"}]),
        json!([{"title":"Orbit", "link":"g:__proto__"}]),
        json!([{"title":"Orbit", "link":"none", "date":null}]),
        json!([{"title":"Orbit"}, {"title":"ORBIT"}]),
        json!([{"title":"Orbit", "link":"g:a"}, {"title":"II", "link":"g:a"}]),
    ] {
        assert!(!valid(&group(bad)));
    }
    assert!(!valid(&json!([
        {"name":"Orbit", "story":true, "works":[]}, {"name":"orbit", "story":false, "works":[]}
    ])));
}

#[test]
fn remap_keeps_deliberate_edition_links_and_does_not_delete_a_story_chapter() {
    let mut series = json!([{"name":"Orbit", "story":true, "works":[
        {"title":"I", "link":"g:t:1"}, {"title":"II", "link":"p:9NNX1VVR3KNQ"},
        {"title":"III", "link":"g:t:3"}, {"title":"IV", "link":"none"}
    ]}]);
    remap(
        &mut series,
        &HashMap::from([
            ("t:1", "p:9NNX1VVR3KNQ"),
            ("t:3", "p:9P1HX37NMJLT"),
            ("p:9NNX1VVR3KNQ", "p:9P1HX37NMJLT"),
        ]),
    );
    assert!(valid(&series));
    assert_eq!(
        series[0]["works"],
        json!([
            {"title":"I", "link":"none"}, {"title":"II", "link":"p:9NNX1VVR3KNQ"},
            {"title":"III", "link":"p:9P1HX37NMJLT"}, {"title":"IV", "link":"none"}
        ])
    );
}

#[test]
fn remap_reserves_local_ids_without_treating_legacy_keys_as_store_products() {
    let mut series = json!([{"name":"Orbit", "story":true, "works":[
        {"title":"I", "link":"g:t:1"}, {"title":"II", "link":"g:p:legacy"},
        {"title":"III", "link":"g:t:3"}, {"title":"IV", "link":"g:t:4"},
        {"title":"V", "link":"g:p:9nnx1vvr3knq"}
    ]}]);
    remap(
        &mut series,
        &HashMap::from([
            ("t:1", "p:legacy"),
            ("t:3", "bad "),
            ("t:4", "p:9NNX1VVR3KNQ"),
        ]),
    );
    assert!(valid(&series));
    let works = &series[0]["works"];
    assert_eq!(works[0]["link"], "none");
    assert_eq!(works[1]["link"], "g:p:legacy");
    assert_eq!(works[2]["link"], "none");
    assert_eq!(works[3]["link"], "none");
    assert_eq!(works[4]["link"], "g:p:9nnx1vvr3knq");
}

#[test]
fn collection_requires_one_exact_result_and_excludes_addons_and_editions() {
    let row = json!({"name":"Orbit", "games":[
        {"name":"Later", "game_type":0},
        {"name":"Orbit", "game_type":0, "first_release_date":946684800},
        {"name":"Orbit", "game_type":0, "first_release_date":946684801},
        {"name":"Season pass", "game_type":1},
        {"name":"Deluxe", "game_type":0, "version_parent":77},
        {"name":"Not classified"}
    ]});
    let games = members(&json!([row]), "orbit").unwrap();
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].title, "Orbit");
    assert_eq!(games[0].date.as_deref(), Some("2000-01-01"));
    assert!(games[1].date.is_none());
    assert!(members(&json!([row]), "Orb").unwrap().is_empty());
    assert!(members(&json!([row, row]), "Orbit").unwrap().is_empty());
    assert!(members(&json!({"error":true}), "Orbit").is_err());
}
