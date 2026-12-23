#[cfg(windows)]
use super::windows::{open, seal};

#[cfg(windows)]
#[test]
fn protects_and_recovers_a_token_for_the_current_user() {
    let token = "test-refresh-token-秘密";
    let protected = seal(token).unwrap();
    assert!(!protected.contains(token));
    assert_eq!(open(&protected).unwrap(), token);
}

#[cfg(windows)]
#[test]
fn rejects_invalid_or_modified_protected_data() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    assert_eq!(open("not-base64!").unwrap_err(), "auth.storage");
    let mut data = STANDARD.decode(seal("example").unwrap()).unwrap();
    let index = data.len() / 2;
    data[index] ^= 1;
    assert_eq!(open(&STANDARD.encode(data)).unwrap_err(), "auth.storage");
}

#[cfg(not(windows))]
#[test]
fn credentials_are_scoped_to_the_application() {
    let options = super::keyring::options().platform;
    let app =
        serde_json::from_str::<serde_json::Value>(include_str!("../../../../nsh.json")).unwrap();
    assert_eq!(options.linux.account_name, app["id"]);
    assert_eq!(options.macos.apple.account_name, app["id"]);
    assert!(!options.macos.apple.synchronizable);
    assert_eq!(options.ios.apple.account_name, app["id"]);
    assert_eq!(options.android.storage_namespace.unwrap(), app["id"]);
}
