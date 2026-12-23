use super::*;

#[test]
fn rejects_expired_or_incomplete_tickets() {
    let ticket = json!({
        "Token": "token", "NotAfter": "2030-01-01T00:00:00Z",
        "DisplayClaims": {"xui": [{"uhs": "hash", "xid": "2533274791381930"}]}
    });
    let result = credential(&ticket, 0).unwrap();
    assert_eq!(result.header, "XBL3.0 x=hash;token");
    assert_eq!(result.xuid.as_deref(), Some("2533274791381930"));
    assert!(credential(&ticket, result.expires_at).is_none());
    assert!(credential(&json!({"Token": "token"}), 0).is_none());
}

#[test]
fn cancellation_is_not_reported_as_a_network_failure() {
    assert_eq!(check_cancel(&|| true), Err("auth.cancelled".to_string()));
    assert_eq!(check_cancel(&|| false), Ok(()));
}
