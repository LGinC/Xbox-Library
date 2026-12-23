use super::*;
use serde_json::json;

fn challenge() -> Challenge {
    Challenge {
        state: "nonce".into(),
        verifier: nonce().unwrap(),
    }
}

#[test]
fn uses_pkce_and_offline_access_without_exposing_the_verifier() {
    let proof = challenge();
    assert_ne!(proof.verifier, challenge().verifier);
    let url = proof.url("zh-CN");
    assert!(url.starts_with(AUTHORIZE));
    assert!(!url.contains(&proof.verifier));
    let url = url::Url::parse(&url).unwrap();
    let args = url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(args["redirect_uri"], REDIRECT);
    assert_eq!(args["ui_locales"], "zh-CN");
    assert_eq!(args["scope"], "XboxLive.signin offline_access");
    #[cfg(target_os = "android")]
    assert_eq!(args["prompt"], "login");
    #[cfg(not(target_os = "android"))]
    assert_eq!(args["prompt"], "select_account");
    assert_eq!(args["code_challenge_method"], "S256");
    assert_eq!(
        args["code_challenge"],
        URL_SAFE_NO_PAD.encode(Sha256::digest(proof.verifier.as_bytes()))
    );
}

#[test]
fn only_an_exact_desktop_callback_with_one_matching_state_is_accepted() {
    let proof = challenge();
    for url in [
        "https://login.microsoftonline.com.evil.invalid/common/oauth2/nativeclient?code=x",
        "http://login.microsoftonline.com/common/oauth2/nativeclient?code=x",
        "https://login.microsoftonline.com/common/oauth2/nativeclient/other?code=x",
    ] {
        assert!(callback_query(url).is_none());
    }
    for query in [
        "code=x",
        "state=wrong&code=x",
        "state=nonce&state=nonce&code=x",
        "state=nonce&code=x&code=y",
        "state=nonce&code=",
        "state=nonce&error=wrong&code=x",
    ] {
        assert!(proof.code(query).is_err());
    }
    let url = format!("{REDIRECT}?code=a%2Bb&state=nonce#_");
    assert_eq!(proof.code(callback_query(&url).unwrap()).unwrap(), "a+b");
    assert_eq!(
        proof.code("state=nonce&error=access_denied").unwrap_err(),
        "auth.denied"
    );
}

#[test]
fn rotate_refresh_tokens_and_reauthenticate_only_after_revocation() {
    let success = json!({"access_token":"access", "refresh_token":"next"});
    assert_eq!(
        parse_tokens(200, &success, Some("old")).unwrap().refresh,
        "next"
    );
    let access_only = json!({"access_token":"access"});
    assert_eq!(
        parse_tokens(200, &access_only, Some("old"))
            .unwrap()
            .refresh,
        "old"
    );
    assert!(parse_tokens(200, &access_only, None).is_err());
    for (status, code, expected) in [
        (400, "invalid_grant", "auth.expired"),
        (400, "interaction_required", "auth.expired"),
        (503, "server_error", "auth.offline"),
        (400, "invalid_client", "auth.client"),
    ] {
        assert_eq!(
            parse_tokens(status, &json!({"error":code}), Some("old"))
                .err()
                .unwrap(),
            expected
        );
    }
}
