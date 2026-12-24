use super::*;

#[test]
fn ignores_invalid_session_payloads_when_no_sign_in_is_waiting() {
    assert!(!submit(""));
    assert!(!submit("{"));
    assert!(!submit("{}"));
    assert!(!submit(
        r#"{"xbl":{"token":"t","userHash":"h"},"xuid":"1","expiration":"2020-01-01T00:00:00Z"}"#
    ));
}

#[test]
fn builds_user_and_xsts_bodies_for_the_xbox_live_client() {
    assert_eq!(user_body("EwA")["Properties"]["RpsTicket"], "t=EwA");
    assert_eq!(user_body("t=EwA")["Properties"]["RpsTicket"], "t=EwA");
    let body = xsts_body("user-token", crate::urls::MP);
    assert_eq!(body["RelyingParty"], crate::urls::MP);
    assert_eq!(body["Properties"]["UserTokens"][0], "user-token");
    assert_eq!(body["Properties"]["SandboxId"], "RETAIL");
}
