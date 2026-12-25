use super::*;

#[test]
fn uses_the_web_client_scope_and_rps_prefix() {
    assert_eq!(LIVE_CLIENT, "1f907974-e22b-4810-a9de-d9647380c97e");
    assert_eq!(LIVE_SCOPE, "XboxLive.signin offline_access");
    assert_eq!(user_body("EwA")["Properties"]["RpsTicket"], "d=EwA");
    let body = xsts_body("user-token", MP);
    assert_eq!(body["RelyingParty"], "http://mp.microsoft.com/");
    assert_eq!(body["Properties"]["UserTokens"][0], "user-token");
    assert_eq!(body["Properties"]["SandboxId"], "RETAIL");
}

#[test]
fn temporary_failures_are_distinct_from_denied_or_expired_grants() {
    for (status, error, reason) in [
        (400, "invalid_grant", "auth.expired"),
        (400, "authorization_declined", "auth.denied"),
        (400, "expired_token", "auth.expired"),
        (429, "invalid_grant", "HTTP 429"),
        (503, "temporarily_unavailable", "HTTP 503"),
    ] {
        assert_eq!(failure(status, &json!({"error":error})), reason);
    }
}
