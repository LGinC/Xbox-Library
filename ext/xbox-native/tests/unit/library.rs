use super::*;

#[test]
fn deduplicates_multilingual_lists_against_existing_games() {
    let games = Library::manual(
        "1. Hades\n• 光环\n- 极限竞速 ５\n光环\n极限竞速 5\n!!!".into(),
        vec!["hades".into()],
    );
    assert_eq!(games.len(), 2);
    assert_eq!(games[0]["id"], "m:光环");
    assert_eq!(games[1]["name"], "极限竞速 ５");
    assert!(Library::manual("!!!".into(), vec![]).is_empty());
}
