use super::*;
use crate::urls::MC_GAME;

#[test]
fn cleans_platforms_and_editions() {
    for (input, expected) in [
        ("Forza Horizon 5 Premium Edition", "Forza Horizon 5"),
        (
            "Halo Infinite (Campaign) - Xbox Series X|S",
            "Halo Infinite (Campaign)",
        ),
        ("Cyberpunk 2077 for Windows 10", "Cyberpunk 2077"),
        ("DOOM Eternal Standard Edition", "DOOM Eternal"),
        ("Mafia: Definitive Edition", "Mafia: Definitive Edition"),
        ("God of War - Ragnarök Edition", "God of War"),
    ] {
        assert_eq!(clean_title(input), expected);
    }
}

#[test]
fn normalizes_and_compares_titles() {
    assert_eq!(
        normalize("The Witcher III: Wild Hunt"),
        "witcher 3 wild hunt"
    );
    assert_eq!(normalize("Assassin’s Creed"), "assassins creed");
    assert_eq!(normalize("X-COM"), "x com");
    assert_eq!(similarity("Hades", "Hades"), 1.0);
    assert!(similarity("Forza Horizon 4", "Forza Horizon 5") < 0.6);
    assert!(
        similarity(
            "Ori and the Will of the Wisps",
            "Ori and the Will of the Wisps (Xbox)"
        ) > 0.8
    );
}

#[test]
fn extracts_slugs() {
    assert_eq!(
        slug_from_input(&format!("{MC_GAME}hades/user-reviews/")).as_deref(),
        Some("hades")
    );
    assert_eq!(
        slug_from_input(&format!("{MC_GAME}xbox-one/halo-5-guardians")).as_deref(),
        Some("halo-5-guardians")
    );
    assert_eq!(
        slug_from_input("forza-horizon-5").as_deref(),
        Some("forza-horizon-5")
    );
    assert_eq!(slug_from_input("not a slug!"), None);
}

#[test]
fn skips_other_media_and_downloadable_content() {
    let candidates = json!([{"title":"Control","slug":"control-movie","typeId":2}, {"title":"Control","slug":"control","typeId":13}]);
    assert_eq!(
        pick_best("Control", "", &candidates).unwrap().0["slug"],
        "control"
    );
    let lengths = json!([{"id":1,"title":"Hades","type":"game","year":2020,"main":22}, {"id":2,"title":"Hades","type":"dlc","year":2020,"main":1}]);
    assert_eq!(
        pick_hltb("Hades", "", &lengths, Some(2020.0)).unwrap().0["id"],
        1
    );
}
