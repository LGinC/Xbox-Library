use super::*;
use serde_json::json;

#[test]
fn both_unexpired_tickets_and_a_numeric_account_are_required() {
    let mut live = json!({
        "Token": "live-token", "NotAfter": "2099-01-01T00:00:00.0082007Z",
        "DisplayClaims": {"xui":[{"uhs":"live","xid":"2533274791381930","gtg":"Player"}]}
    });
    let mut store = json!({
        "Token":"store-token","NotAfter":"2099-01-01T00:00:00Z",
        "DisplayClaims":{"xui":[{"uhs":"store"}]}
    });
    let session = from_tokens(&live, &store).unwrap();
    assert_eq!(session.xbl, "XBL3.0 x=live;live-token");
    assert_eq!(session.mp, "XBL3.0 x=store;store-token");
    assert_eq!(session.xuid, "2533274791381930");
    assert_eq!(session.gamertag.as_deref(), Some("Player"));
    assert!(from_tokens(&live, &Value::Null).is_err());
    store["NotAfter"] = json!("2020-01-01T00:00:00Z");
    assert!(from_tokens(&live, &store).is_err());
    live["DisplayClaims"]["xui"][0]["xid"] = json!("not-numeric");
    assert_eq!(
        from_tokens(&live, &store).err().as_deref(),
        Some("auth.profile")
    );
}

#[test]
fn incomplete_grants_cannot_replace_a_saved_refresh_token() {
    assert!(msa(&json!({"access_token":"access"})).is_err());
    assert!(msa(&json!({"access_token":"","refresh_token":"new"})).is_err());
    let grant = msa(&json!({"access_token":"access","refresh_token":"new"})).unwrap();
    assert_eq!(grant.refresh, "new");
}
