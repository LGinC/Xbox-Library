use std::time::Duration;

use futures_util::future::{Either, select};
use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::{
    auth::{self, Msa, text},
    http,
    urls::{DEVICE_CODE, LIVE_CLIENT, LIVE_SCOPE, LIVE_TOKEN, MP, USER_AUTH, XBL, XSTS},
};

async fn post_form(url: &str, fields: &[(&str, &str)]) -> Result<(u16, Value), String> {
    let body = std::iter::once(("client_id", LIVE_CLIENT))
        .chain(fields.iter().copied())
        .map(|(key, value)| format!("{key}={}", http::encode(value)))
        .collect::<Vec<_>>()
        .join("&");
    let request = HttpRequest::post(url, body.into_bytes())
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json");
    http::send(request).await.map_err(|_| "auth.offline".into())
}

fn failure(status: u16, data: &Value) -> String {
    if status == 429 || status >= 500 {
        return format!("HTTP {status}");
    }
    match data["error"].as_str() {
        Some("authorization_declined" | "access_denied") => "auth.denied",
        Some(
            "expired_token" | "invalid_grant" | "interaction_required" | "bad_verification_code",
        ) => "auth.expired",
        Some("invalid_client" | "invalid_scope" | "unauthorized_client") => "auth.client",
        _ => "auth.failed",
    }
    .into()
}

pub(crate) async fn refresh(token: &str) -> Result<Msa, String> {
    let (status, data) = post_form(
        LIVE_TOKEN,
        &[
            ("grant_type", "refresh_token"),
            ("scope", LIVE_SCOPE),
            ("refresh_token", token),
        ],
    )
    .await?;
    if status != 200 {
        return Err(failure(status, &data));
    }
    auth::msa(&data)
}

async fn poll(code: &str, mut interval: u64) -> Result<Msa, String> {
    loop {
        timer(Duration::from_secs(interval)).await;
        let (status, data) = post_form(
            LIVE_TOKEN,
            &[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("device_code", code),
            ],
        )
        .await?;
        match (status, data["error"].as_str()) {
            (200, _) => return auth::msa(&data),
            (400, Some("authorization_pending")) => continue,
            (400, Some("slow_down")) => interval += 5,
            _ => return Err(failure(status, &data)),
        }
    }
}

pub(crate) async fn interactive(show: &Callback<String>) -> Result<Msa, String> {
    let (status, data) = post_form(DEVICE_CODE, &[("scope", LIVE_SCOPE)]).await?;
    if status != 200 {
        return Err(failure(status, &data));
    }
    let user_code = text(&data["user_code"])
        .filter(|s| s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .ok_or("auth.failed")?;
    let code = text(&data["device_code"]).ok_or("auth.failed")?;
    let expires = data["expires_in"]
        .as_u64()
        .filter(|s| (1..=86400).contains(s))
        .ok_or("auth.failed")?;
    let interval = data["interval"].as_u64().unwrap_or(5).clamp(1, expires);
    show.post(user_code.to_owned());
    let timeout = std::pin::pin!(timer(Duration::from_secs(expires)));
    let request = std::pin::pin!(poll(code, interval));
    match select(timeout, request).await {
        Either::Left(_) => Err("auth.expired".into()),
        Either::Right((result, _)) => result,
    }
}

fn user_body(access: &str) -> Value {
    json!({
        "RelyingParty": "http://auth.xboxlive.com",
        "TokenType": "JWT",
        "Properties": {
            "AuthMethod": "RPS",
            "SiteName": "user.auth.xboxlive.com",
            "RpsTicket": format!("d={access}"),
        },
    })
}

fn xsts_body(user: &str, relying_party: &str) -> Value {
    json!({
        "RelyingParty": relying_party,
        "TokenType": "JWT",
        "Properties": {
            "UserTokens": [user],
            "SandboxId": "RETAIL",
        },
    })
}

async fn xbox_auth(url: &str, body: Value) -> Result<Value, String> {
    let request = HttpRequest::post(url, body.to_string().into_bytes())
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("x-xbl-contract-version", "1");
    match http::send(request).await {
        Ok((200, data)) => Ok(data),
        Ok((401, _)) => Err("auth.xbox".into()),
        Ok((status, _)) => Err(format!("HTTP {status}")),
        Err(_) => Err("auth.offline".into()),
    }
}

pub(crate) async fn exchange(access: &str) -> Result<auth::Session, String> {
    let user = xbox_auth(USER_AUTH, user_body(access)).await?;
    let token = text(&user["Token"]).ok_or("auth.xbox")?;
    let xbl = xbox_auth(XSTS, xsts_body(token, XBL)).await?;
    let mp = xbox_auth(XSTS, xsts_body(token, MP)).await?;
    auth::from_tokens(&xbl, &mp)
}

#[cfg(test)]
#[path = "../tests/unit/oauth.rs"]
mod tests;
