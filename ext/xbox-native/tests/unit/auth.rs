use super::*;
use serde_json::{Value, json};

fn capture(mp: bool) -> String {
    json!({
        "xbl": {"token": "live-token", "userHash": "live"},
        "mp": mp.then_some(json!({"token": "store-token", "userHash": "store"})),
        "xuid": "2533274791381930",
        "gamertag": "Player",
        "expiration": "2099-01-01T00:00:00Z",
    })
    .to_string()
}

#[test]
fn stores_both_xbox_live_and_microsoft_store_tickets() {
    let capture = parse(&capture(true), 60).unwrap();
    assert_eq!(capture.session.xbl, "XBL3.0 x=live;live-token");
    assert_eq!(
        capture.session.mp.as_deref(),
        Ok("XBL3.0 x=store;store-token")
    );
    assert_eq!(capture.session.xuid, "2533274791381930");
    assert_eq!(capture.session.gamertag.as_deref(), Some("Player"));
    let stored: Value = serde_json::from_str(&capture.stored).unwrap();
    assert_eq!(stored["mp"]["token"], "store-token");
}

#[test]
fn live_history_can_sync_when_the_store_ticket_is_missing() {
    let capture = parse(&capture(false), 60).unwrap();
    assert_eq!(capture.session.xbl, "XBL3.0 x=live;live-token");
    assert_eq!(capture.session.mp, Err("auth.access".into()));
    let stored: Value = serde_json::from_str(&capture.stored).unwrap();
    assert!(stored["mp"].is_null());
}

#[test]
fn rejects_expired_or_incomplete_tickets() {
    assert_eq!(parse("{}", 60).err().as_deref(), Some("auth.failed"));
    let mut expired: Value = serde_json::from_str(&capture(true)).unwrap();
    expired["expiration"] = json!("2020-01-01T00:00:00Z");
    assert_eq!(
        parse(&expired.to_string(), 60).err().as_deref(),
        Some("auth.expired")
    );
    let mut missing: Value = serde_json::from_str(&capture(true)).unwrap();
    missing["xuid"] = json!("");
    assert_eq!(
        parse(&missing.to_string(), 60).err().as_deref(),
        Some("auth.profile")
    );
}

#[test]
fn keeps_a_microsoft_refresh_grant_with_the_tickets() {
    let mut payload: Value = serde_json::from_str(&capture(true)).unwrap();
    payload["msa"] = json!({"refresh": "M.R3"});
    let capture = parse(&payload.to_string(), 60).unwrap();
    let stored: Value = serde_json::from_str(&capture.stored).unwrap();
    assert_eq!(stored["msa"]["refresh"], "M.R3");
    assert_eq!(refresh_token(&capture.stored).as_deref(), Some("M.R3"));
}

#[test]
fn reads_msa_tokens_and_xsts_display_claims() {
    assert_eq!(msa("{}").err().as_deref(), Some("auth.failed"));
    assert_eq!(
        msa(r#"{"error":"access_denied"}"#).err().as_deref(),
        Some("auth.denied")
    );
    let grant = msa(r#"{"access_token":"a","refresh_token":"r"}"#).unwrap();
    assert_eq!(grant.access, "a");
    assert_eq!(grant.refresh, "r");

    let xbl = json!({
        "Token": "live-token",
        "NotAfter": "2099-01-01T00:00:00.0082007Z",
        "DisplayClaims": {"xui": [{"uhs": "live", "xid": "2533274791381930", "gtg": "Player"}]},
    });
    let mp = json!({
        "Token": "store-token",
        "NotAfter": "2098-01-01T00:00:00Z",
        "DisplayClaims": {"xui": [{"uhs": "store"}]},
    });
    let capture = from_tokens(&xbl, Some(&mp), "M.R3").unwrap();
    assert_eq!(capture.session.xbl, "XBL3.0 x=live;live-token");
    assert_eq!(
        capture.session.mp.as_deref(),
        Ok("XBL3.0 x=store;store-token")
    );
    let stored: Value = serde_json::from_str(&capture.stored).unwrap();
    assert_eq!(stored["expiration"], "2098-01-01T00:00:00Z");
    assert_eq!(stored["msa"]["refresh"], "M.R3");
}
