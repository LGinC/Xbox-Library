use super::*;
use serde_json::json;

#[test]
fn guide_requires_one_distinct_achievement_in_matching_game_rows() {
    let row = |game: &str, path: &str, name: &str| {
        format!(
            r#"<tr><td><a href="/game/test/achievements">{game}</a></td><td><a href="{path}">{name}</a></td></tr>"#
        )
    };
    let first = row(
        "Race™",
        "/a123/first-lap-achievement",
        "<span>First &amp; Last</span>",
    );
    let other = row("Race 2", "/a456/first-lap-achievement", "First &amp; Last");
    let lookup = |html: &str| guide_link(html, "Race", "First & Last");
    let direct = format!("{TRUE_ACHIEVEMENTS}/a123/first-lap-achievement");
    assert_eq!(lookup(&format!("{other}{first}")), Some(direct.clone()));
    assert_eq!(guide_link(&first, "Race", "First"), None);
    let duplicate = row(
        "R&#97;ce",
        &format!("{direct}?foo#top"),
        "FIRST&nbsp;&#x26; Last",
    );
    assert_eq!(lookup(&duplicate).as_ref(), Some(&direct));
    assert_eq!(lookup(&format!("{first}{duplicate}")), Some(direct));
    let ambiguous = row("Race", "/a789/another-achievement", "First &amp; Last");
    assert_eq!(lookup(&format!("{first}{ambiguous}")), None);
    let external = row(
        "Race",
        "https://example.org/a123/other-achievement",
        "Other",
    );
    assert_eq!(guide_link(&external, "Race", "Other"), None);
    assert_eq!(
        game_link(" A’s ™ /赛车!"),
        format!("{TRUE_ACHIEVEMENTS}/game/As-%E8%B5%9B%E8%BD%A6/achievements")
    );
}

#[test]
fn selects_the_first_trusted_icon_and_upgrades_legacy_links() {
    let item = json!({
        "name": "Lap",
        "mediaAssets": [
            {"type": "Art", "url": "https://images.xbox.com/art.jpg"},
            {"type": "Icon", "url": null},
            {"type": "Icon", "url": "https://images.xbox.com.example.org/icon.png"},
            {"type": "Icon", "url": "http://images-eds.xboxlive.com/image?url=abc%2Bdef"},
            {"type": "Icon", "url": "https://images.xbox.com/other.png"}
        ]
    });
    assert_eq!(
        achievement(&item).unwrap().icon.as_deref(),
        Some("https://images-eds.xboxlive.com/image?url=abc%2Bdef")
    );
    assert!(achievement(&json!({"name": "Lap"})).unwrap().icon.is_none());
}

#[test]
fn secret_icons_are_only_exposed_while_unlocked() {
    let url = "https://images-eds-ssl.xboxlive.com/image?url=hidden";
    let mut item = json!({
        "name": "Secret", "isSecret": true, "progressState": "NotStarted",
        "mediaAssets": [{"type": "Icon", "url": url}]
    });
    let hidden = achievement(&item).unwrap();
    assert!(hidden.secret && hidden.name.is_none() && hidden.icon.is_none());
    assert_eq!(hidden.secret_icon.as_deref(), Some(url));
    assert_eq!(hidden.secret_name.as_deref(), Some("Secret"));
    item["progressState"] = json!("Achieved");
    assert_eq!(achievement(&item).unwrap().icon.as_deref(), Some(url));
    item["isRevoked"] = json!(true);
    assert!(achievement(&item).unwrap().icon.is_none());
}

#[test]
fn only_explicit_achievement_metadata_is_reported() {
    let mut record = json!({"id":7, "name":"Lap", "isRevoked":true,
        "rarity":{"currentPercentage":"0.25"}, "isObtainable":false,
        "progressState":"Achieved", "progression":{"timeUnlocked":"2026-01-01T01:00:00Z"}});
    let item = achievement(&record).unwrap();
    assert_eq!(item.id.as_deref(), Some("7"));
    assert_eq!(item.rarity, Some(0.25));
    assert!(item.unobtainable && !item.unlocked && item.unlocked_at.is_none());
    record["isRevoked"] = json!(false);
    assert!(achievement(&record).unwrap().unlocked_at.is_some());
    for invalid in [0, -1, 8_640_000_000_000_001_i64] {
        record["progression"]["timeUnlocked"] = json!(invalid);
        assert!(achievement(&record).unwrap().unlocked_at.is_none());
    }
    record["isObtainable"] = json!(null);
    record["rarity"]["currentPercentage"] = json!(0);
    assert_eq!(achievement(&record).unwrap().rarity, Some(0.0));
    for bad in [json!(101), json!(-1), json!("NaN"), json!(null)] {
        record["rarity"]["currentPercentage"] = bad;
        let item = achievement(&record).unwrap();
        assert!(item.rarity.is_none() && !item.unobtainable && item.points.is_none());
    }
}
