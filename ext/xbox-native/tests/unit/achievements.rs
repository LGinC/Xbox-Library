use super::*;
use serde_json::json;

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
    assert!(achievement(&item).unwrap().icon.is_none());
    item["progressState"] = json!("Achieved");
    assert_eq!(achievement(&item).unwrap().icon.as_deref(), Some(url));
    item["isRevoked"] = json!(true);
    assert!(achievement(&item).unwrap().icon.is_none());
}
