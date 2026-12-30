use super::*;
use serde_json::json;

#[test]
fn profile_keeps_partial_results_but_never_another_account_or_an_inactive_title() {
    let settings = json!({"profileUsers":[{"id":"42", "settings":[
        {"id":"Gamerscore", "value":"0"}, {"id":"ModernGamertag", "value":"Racer"},
        {"id":"GameDisplayPicRaw", "value":"https://images.xbox.com.invalid/a"}
    ]}]});
    let partial = profile("42", Ok(settings.clone()), Err(PRIVATE.into())).unwrap();
    assert!(partial.partial);
    assert_eq!(partial.player.score, Some(0));
    assert_eq!(partial.player.gamertag.as_deref(), Some("Racer"));
    assert_eq!(partial.player.avatar, None);
    assert_eq!(partial.player.online, None);
    assert!(profile("43", Ok(settings), Err(PRIVATE.into())).is_err());

    let mut presence = json!({"xuid":"42", "state":"Online", "devices":[{"titles":[
        {"state":"active", "placement":"full", "name":"Race", "activity":{"richPresence":"Lap 3"}},
        {"state":"active", "placement":"snapped", "name":"Chat"},
        {"state":"inactive", "placement":"full", "name":"Yesterday"},
        {"state":"Active", "placement":"Full", "name":"Home", "id":"750323071"}
    ]}]});
    assert_eq!(current_title(&presence).as_deref(), Some("Race · Lap 3"));
    presence["state"] = json!("Offline");
    assert_eq!(current_title(&presence), None);
    assert!(profile("42", Ok(json!({"profileUsers":[]})), Ok(json!({}))).is_err());
}

#[test]
fn friends_use_primary_presence_without_replaying_stale_detail_when_offline() {
    let mut item = json!({"gamertag":"Racer", "presenceState":"Online", "presenceText":"Online", "presenceDetails":[
        {"IsGame":true,"IsPrimary":true,"PresenceText":"Race"},
        {"IsGame":true,"PresenceText":"Other"}
    ]});
    assert_eq!(person(&item).unwrap().activity.as_deref(), Some("Race"));
    item["presenceState"] = json!("Offline");
    item["presenceText"] = json!("Last seen yesterday");
    assert_eq!(
        person(&item).unwrap().activity.as_deref(),
        Some("Last seen yesterday")
    );
}

#[test]
fn capture_links_require_the_owner_title_and_an_unexpired_xbox_https_download() {
    for url in [
        "http://screenshotscontent-d5001.xboxlive.com/a",
        "https://gameclipscontent-d123.xboxlive.com.invalid/a",
        "https://screenshotscontent-d5001.xboxlive.com@invalid.test/a",
        "https://gameclipscontent-d123.xboxlive.com\\@invalid.test/a",
        "https://invalid.test/gameclipscontent-d123.xboxlive.com/a",
        "https://gameclipscontent-d123.xboxlive.com/a\nb",
    ] {
        assert!(!capture_url(url));
    }
    let signed = "https://screenshotscontent-d5001.media.xboxlive.com/a.png?sig=a%2Fb%3D&sv=abc";
    let shot = json!({"xuid":"42", "titleName":"Race", "titleId":14, "screenshotUris":[
        {"uri":"https://screenshotscontent-d123.xboxlive.com/old", "expiration":100},
        {"uri":"https://invalid.test/a"}, {"uri":signed, "expiration":300}
    ]});
    let data = json!({"screenshots": vec![shot; PAGE + 1]});
    let page = captures(&data, "42", Some(14), false, 200).unwrap();
    assert_eq!(page.items.len(), PAGE);
    assert!(page.more);
    assert_eq!(page.items[0].url.as_deref(), Some(signed));
    assert!(captures(&data, "42", Some(15), false, 200).is_err());
    assert!(captures(&data, "43", None, false, 200).is_err());
    assert!(
        captures(&data, "42", None, false, 300).unwrap().items[0]
            .url
            .is_none()
    );
    let clips = json!({"gameClips":[{"xuid":"42", "titleName":"Race", "titleId":"14", "durationInSeconds":23,
        "gameClipUris":[{"uri":"https://gameclipscontent-d3017.xboxlive.com/c.mp4"}]}]});
    let clip_page = captures(&clips, "42", Some(14), true, 200).unwrap();
    assert_eq!(clip_page.items[0].duration, Some(23));
    assert!(!clip_page.more);
    assert_eq!(
        clip_page.items[0].url.as_deref(),
        Some("https://gameclipscontent-d3017.xboxlive.com/c.mp4")
    );
}
