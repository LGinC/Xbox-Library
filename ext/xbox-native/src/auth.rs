use nsh_core::prelude::HttpRequest;
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::http::send;

const USER_ENDPOINT: &str = "https://user.auth.xboxlive.com/user/authenticate";
const XSTS_ENDPOINT: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
const PROFILE_ENDPOINT: &str =
    "https://profile.xboxlive.com/users/me/profile/settings?settings=Gamertag";

pub(crate) struct Session {
    pub(crate) xuid: String,
    pub(crate) gamertag: Option<String>,
    pub(crate) xbl: String,
    pub(crate) mp: Option<String>,
    pub(crate) expires_at: i64,
}

struct Credential {
    header: String,
    user_hash: String,
    xuid: Option<String>,
    gamertag: Option<String>,
    expires_at: i64,
}

fn check_cancel(cancelled: &impl Fn() -> bool) -> Result<(), String> {
    if cancelled() {
        Err("auth.cancelled".into())
    } else {
        Ok(())
    }
}

async fn request(
    request: HttpRequest,
    cancelled: &impl Fn() -> bool,
) -> Result<(u16, Value), String> {
    check_cancel(cancelled)?;
    let response = send(request).await.map_err(|_| "auth.offline".to_string());
    check_cancel(cancelled)?;
    response
}

fn json_request(url: &str, body: Value) -> HttpRequest {
    HttpRequest::post(url, body.to_string())
        .header("Content-Type", "application/json")
        .header("x-xbl-contract-version", "1")
        .header("Accept", "application/json")
}

fn number_id(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn credential(data: &Value, now: i64) -> Option<Credential> {
    let token = data
        .get("Token")?
        .as_str()
        .filter(|value| !value.is_empty())?;
    let claim = data.pointer("/DisplayClaims/xui/0")?;
    let user_hash = claim
        .get("uhs")?
        .as_str()
        .filter(|value| !value.is_empty())?;
    let expires_at = OffsetDateTime::parse(data.get("NotAfter")?.as_str()?, &Rfc3339)
        .ok()?
        .unix_timestamp();
    if expires_at <= now {
        return None;
    }
    Some(Credential {
        header: format!("XBL3.0 x={user_hash};{token}"),
        user_hash: user_hash.to_string(),
        xuid: claim
            .get("xid")
            .and_then(Value::as_str)
            .filter(|value| number_id(value))
            .map(str::to_string),
        gamertag: claim
            .get("gtg")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        expires_at,
    })
}

async fn xsts(
    user_token: &str,
    relying_party: &str,
    cancelled: &impl Fn() -> bool,
) -> Result<Option<Credential>, String> {
    let (status, data) = request(
        json_request(
            XSTS_ENDPOINT,
            json!({
                "Properties": { "SandboxId": "RETAIL", "UserTokens": [user_token] },
                "RelyingParty": relying_party, "TokenType": "JWT"
            }),
        ),
        cancelled,
    )
    .await?;
    Ok(if (200..300).contains(&status) {
        credential(&data, OffsetDateTime::now_utc().unix_timestamp())
    } else {
        None
    })
}

pub(crate) async fn exchange(
    access_token: &str,
    cancelled: impl Fn() -> bool,
) -> Result<Session, String> {
    let (status, user) = request(json_request(USER_ENDPOINT, json!({
        "RelyingParty": "http://auth.xboxlive.com", "TokenType": "JWT",
        "Properties": { "AuthMethod": "RPS", "SiteName": "user.auth.xboxlive.com", "RpsTicket": format!("d={access_token}") }
    })), &cancelled).await?;
    if !(200..300).contains(&status) {
        return Err("auth.xbox".into());
    }
    let user_token = user
        .get("Token")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or("auth.xbox")?;
    let xbox = xsts(user_token, "http://xboxlive.com", &cancelled)
        .await?
        .ok_or("auth.access")?;

    let (xuid, gamertag) = if let Some(xuid) = &xbox.xuid {
        (xuid.clone(), xbox.gamertag.clone())
    } else {
        let profile = HttpRequest::get(PROFILE_ENDPOINT)
            .header("Authorization", xbox.header.clone())
            .header("x-xbl-contract-version", "2")
            .header("Accept", "application/json");
        let (status, data) = request(profile, &cancelled).await?;
        if !(200..300).contains(&status) {
            return Err("auth.profile".into());
        }
        let account = data.pointer("/profileUsers/0").ok_or("auth.profile")?;
        let xuid = account
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| number_id(value))
            .ok_or("auth.profile")?
            .to_string();
        let gamertag = account
            .get("settings")
            .and_then(Value::as_array)
            .and_then(|settings| settings.iter().find(|setting| setting["id"] == "Gamertag"))
            .and_then(|setting| setting.get("value"))
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or(xbox.gamertag.clone());
        (xuid, gamertag)
    };

    let store = match xsts(user_token, "http://licensing.xboxlive.com", &cancelled).await {
        Ok(Some(store)) if store.user_hash == xbox.user_hash => Some(store),
        Err(error) if error == "auth.cancelled" => return Err(error),
        _ => None,
    };
    check_cancel(&cancelled)?;
    let expires_at = store.as_ref().map_or(xbox.expires_at, |store| {
        xbox.expires_at.min(store.expires_at)
    });
    Ok(Session {
        xuid,
        gamertag,
        xbl: xbox.header,
        mp: store.map(|store| store.header),
        expires_at,
    })
}

#[cfg(test)]
#[path = "../tests/unit/auth.rs"]
mod tests;
