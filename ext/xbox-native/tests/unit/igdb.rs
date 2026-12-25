use super::*;

#[test]
fn dlc_requires_a_unique_match_under_its_actual_parent() {
    let game = json!({"name":"Forza Horizon 5","expansions":[{"id":42,"name":"Forza Horizon 5: Rally Adventure"}]});
    let games = [game];
    assert_eq!(
        match_dlc("Forza Horizon 5", "Rally Adventure", &games),
        Some(42)
    );
    assert_eq!(
        match_dlc("Forza Horizon 4", "Rally Adventure", &games),
        None
    );
    assert_eq!(match_dlc("Forza Horizon 5", "100 Credits", &games), None);
    let ambiguous =
        [json!({"name":"Example", "dlcs":[{"id":1,"name":"Map"},{"id":2,"name":"Map"}]})];
    assert_eq!(match_dlc("Example", "Map", &ambiguous), None);
    let game = [json!({"name":"Island","dlcs":[{"id":9,"name":"Island: North"}]})];
    assert_eq!(match_dlc("Island", "Island™ North", &game), Some(9));
    assert_eq!(match_dlc("Island", "North Gold", &game), None);
}
