use std::{cell::Cell, time::Duration};

use futures_channel::oneshot;
use futures_util::future::{Either, select};
use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::{
    auth, http,
    urls::{LIVE_CLIENT, LIVE_SCOPE, LIVE_TOKEN, MP, SIGN_IN, USER_AUTH, XBL, XSTS},
    vault,
};

pub(crate) async fn saved(generation: u64) -> Result<Option<auth::Session>, String> {
    let Some(text) = vault::read(generation).await? else {
        return Ok(None);
    };
    match auth::parse(&text, 60) {
        Ok(capture) => Ok(Some(capture.session)),
        Err(reason) if reason == "auth.expired" => restore(&text, generation).await,
        Err(_) => {
            vault::delete(generation).await?;
            Ok(None)
        }
    }
}

pub(crate) async fn renew(generation: u64) -> Result<auth::Session, String> {
    let text = vault::read(generation).await?.ok_or("auth.expired")?;
    let capture = refresh_tickets(&text).await?;
    vault::write(&capture.stored, generation).await?;
    Ok(capture.session)
}

async fn restore(text: &str, generation: u64) -> Result<Option<auth::Session>, String> {
    match refresh_tickets(text).await {
        Ok(capture) => {
            vault::write(&capture.stored, generation).await?;
            Ok(Some(capture.session))
        }
        Err(reason) if retain_grant(&reason) => Err(reason),
        Err(_) => {
            vault::delete(generation).await?;
            Ok(None)
        }
    }
}

pub(crate) fn retain_grant(reason: &str) -> bool {
    matches!(
        reason,
        "auth.cancelled" | "auth.offline" | "auth.storage" | "HTTP 429"
    ) || reason.starts_with("HTTP 5")
}

async fn refresh_tickets(stored: &str) -> Result<auth::Capture, String> {
    let refresh = auth::refresh_token(stored).ok_or("auth.expired")?;
    let msa = refresh_msa(&refresh).await?;
    exchange(&msa.access, &msa.refresh).await
}

type Pending = Cell<Option<oneshot::Sender<String>>>;

pub(crate) fn cancel() {
    global::<Pending>().with(Cell::take);
}

fn usable(data: &str) -> bool {
    matches!(
        serde_json::from_str::<Value>(data),
        Ok(value) if value["error"].as_str().is_some_and(|error| !error.is_empty())
    ) || auth::parse(data, 120).is_ok()
        || auth::msa(data).is_ok()
}

pub(crate) fn submit(data: &str) -> bool {
    if !usable(data) {
        return false;
    }
    global::<Pending>()
        .with(Cell::take)
        .is_some_and(|tx| tx.send(data.to_owned()).is_ok())
}

pub(crate) async fn interactive(
    show: &Callback<String>,
    generation: u64,
) -> Result<auth::Session, String> {
    crate::sync::check_login(generation)?;
    let (tx, rx) = oneshot::channel();
    global::<Pending>().with(|pending| pending.set(Some(tx)));
    show.post(SIGN_IN.into());
    let timeout = std::pin::pin!(timer(Duration::from_secs(600)));
    let data = match select(rx, timeout).await {
        Either::Left((response, _)) => response.map_err(|_| "auth.cancelled")?,
        Either::Right(_) => {
            crate::sync::check_login(generation)?;
            cancel();
            return Err("auth.expired".into());
        }
    };
    let capture = complete(&data).await?;
    vault::write(&capture.stored, generation).await?;
    Ok(capture.session)
}

async fn complete(data: &str) -> Result<auth::Capture, String> {
    if let Ok(capture) = auth::parse(data, 120) {
        return Ok(capture);
    }
    let msa = auth::msa(data)?;
    exchange(&msa.access, &msa.refresh).await
}

fn rps_ticket(access: &str) -> String {
    if access.starts_with("t=") || access.starts_with("d=") {
        access.to_owned()
    } else {
        format!("t={access}")
    }
}

pub(crate) fn user_body(access: &str) -> Value {
    json!({
        "RelyingParty": "http://auth.xboxlive.com",
        "TokenType": "JWT",
        "Properties": {
            "AuthMethod": "RPS",
            "SiteName": "user.auth.xboxlive.com",
            "RpsTicket": rps_ticket(access),
        },
    })
}

pub(crate) fn xsts_body(user: &str, relying_party: &str) -> Value {
    json!({
        "RelyingParty": relying_party,
        "TokenType": "JWT",
        "Properties": {
            "UserTokens": [user],
            "SandboxId": "RETAIL",
        },
    })
}

async fn refresh_msa(refresh: &str) -> Result<auth::Msa, String> {
    let body = format!(
        "client_id={}&grant_type=refresh_token&scope={}&refresh_token={}",
        http::encode(LIVE_CLIENT),
        http::encode(LIVE_SCOPE),
        http::encode(refresh)
    );
    let request = HttpRequest::post(LIVE_TOKEN, body.into_bytes())
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json");
    match http::send(request).await {
        Ok((200..=299, data)) => {
            let access = data["access_token"]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or("auth.failed")?;
            let next = data["refresh_token"]
                .as_str()
                .filter(|value| !value.is_empty())
                .unwrap_or(refresh);
            Ok(auth::Msa {
                access: access.to_owned(),
                refresh: next.to_owned(),
            })
        }
        Ok((400 | 401, _)) => Err("auth.expired".into()),
        Ok((status, _)) => Err(format!("HTTP {status}")),
        Err(_) => Err("auth.offline".into()),
    }
}

async fn xbox_auth(url: &str, body: Value) -> Result<Value, String> {
    let request = HttpRequest::post(url, body.to_string().into_bytes())
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("x-xbl-contract-version", "1");
    match http::send(request).await {
        Ok((200..=299, data)) => Ok(data),
        Ok((401, _)) => Err("auth.xbox".into()),
        Ok((status, _)) => Err(format!("HTTP {status}")),
        Err(_) => Err("auth.offline".into()),
    }
}

async fn exchange(access: &str, refresh: &str) -> Result<auth::Capture, String> {
    let user = xbox_auth(USER_AUTH, user_body(access)).await?;
    let token = user["Token"].as_str().ok_or("auth.xbox")?;
    let xbl = xbox_auth(XSTS, xsts_body(token, XBL)).await?;
    let mp = xbox_auth(XSTS, xsts_body(token, MP)).await.ok();
    auth::from_tokens(&xbl, mp.as_ref(), refresh)
}

#[cfg(test)]
#[path = "../tests/unit/oauth.rs"]
mod tests;
