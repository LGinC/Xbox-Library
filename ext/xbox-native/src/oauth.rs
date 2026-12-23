use std::{cell::Cell, time::Duration};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_channel::oneshot;
use futures_util::future::{Either, select};
use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::form_urlencoded;

use crate::{http, vault};

const CLIENT: &str = "5750cc11-170a-4950-bc39-7b161f7b854d";
const AUTHORIZE: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize";
const TOKEN: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const REDIRECT: &str = "https://login.microsoftonline.com/common/oauth2/nativeclient";
const SCOPE: &str = "XboxLive.signin offline_access";

#[derive(Serialize, Deserialize)]
pub(crate) struct Grant {
    client: String,
    pub(crate) xuid: String,
    refresh: String,
}

pub(crate) struct Tokens {
    pub(crate) access: String,
    refresh: String,
}

pub(crate) async fn saved() -> Result<Option<Grant>, String> {
    let Some(text) = vault::read().await? else {
        return Ok(None);
    };
    let grant: Grant = serde_json::from_str(&text).map_err(|_| "auth.storage")?;
    if grant.client != CLIENT || grant.refresh.is_empty() || grant.xuid.is_empty() {
        return Err("auth.storage".into());
    }
    Ok(Some(grant))
}

pub(crate) async fn remember(xuid: &str, tokens: &Tokens) -> Result<(), String> {
    let grant = Grant {
        client: CLIENT.into(),
        xuid: xuid.into(),
        refresh: tokens.refresh.clone(),
    };
    let text = serde_json::to_string(&grant).map_err(|_| "auth.storage")?;
    vault::write(&text).await
}

struct Challenge {
    state: String,
    verifier: String,
}

pub(crate) fn nonce() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "auth.start")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl Challenge {
    fn url(&self, locale: &str) -> String {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(self.verifier.as_bytes()));
        // Android WebViews share cookies even in NSH's incognito mode.
        let prompt = if cfg!(target_os = "android") {
            "login"
        } else {
            "select_account"
        };
        let query = form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("client_id", CLIENT),
                ("response_type", "code"),
                ("response_mode", "query"),
                ("redirect_uri", REDIRECT),
                ("scope", SCOPE),
                ("ui_locales", locale),
                ("state", &self.state),
                ("code_challenge_method", "S256"),
                ("code_challenge", &challenge),
                ("prompt", prompt),
            ])
            .finish();
        format!("{AUTHORIZE}?{query}")
    }

    fn code(&self, query: &str) -> Result<String, String> {
        let (mut state, mut code, mut error) = (None, None, None);
        for (key, value) in form_urlencoded::parse(query.as_bytes()) {
            let field = match key.as_ref() {
                "state" => &mut state,
                "code" => &mut code,
                "error" => &mut error,
                _ => continue,
            };
            if field.replace(value).is_some() {
                return Err("auth.url".into());
            }
        }
        if state.as_deref() != Some(&self.state) {
            return Err("auth.url".into());
        }
        match (error.as_deref(), code) {
            (Some("access_denied"), _) => Err("auth.denied".into()),
            (Some("unauthorized_client" | "invalid_client"), _) => Err("auth.client".into()),
            (None, Some(value)) if !value.is_empty() => Ok(value.into_owned()),
            _ => Err("auth.failed".into()),
        }
    }
}

type Pending = Cell<Option<oneshot::Sender<String>>>;

fn callback_query(url: &str) -> Option<&str> {
    let query = url.strip_prefix(REDIRECT)?.strip_prefix('?')?;
    Some(query.split('#').next().unwrap_or_default())
}

pub(crate) fn navigate(url: &str) -> bool {
    let Some(query) = callback_query(url) else {
        return false;
    };
    global::<Pending>()
        .with(Cell::take)
        .is_some_and(|tx| tx.send(query.to_owned()).is_ok())
}

pub(crate) fn cancel() {
    global::<Pending>().with(Cell::take);
}

pub(crate) async fn interactive(show: &Callback<String>) -> Result<Tokens, String> {
    let challenge = Challenge {
        state: nonce()?,
        verifier: nonce()?,
    };
    let (tx, rx) = oneshot::channel();
    global::<Pending>().with(|pending| pending.set(Some(tx)));
    show.post(
        challenge.url(
            crate::library::snapshot()["lang"]
                .as_str()
                .unwrap_or("zh-CN"),
        ),
    );
    let timeout = std::pin::pin!(timer(Duration::from_secs(600)));
    let query = match select(rx, timeout).await {
        Either::Left((response, _)) => response.map_err(|_| "auth.cancelled")?,
        Either::Right(_) => {
            cancel();
            return Err("auth.expired".into());
        }
    };
    let code = challenge.code(&query)?;
    request(
        &[
            ("grant_type", "authorization_code"),
            ("redirect_uri", REDIRECT),
            ("code", &code),
            ("code_verifier", &challenge.verifier),
        ],
        None,
    )
    .await
}

pub(crate) async fn refresh(grant: &Grant) -> Result<Tokens, String> {
    request(
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &grant.refresh),
        ],
        Some(&grant.refresh),
    )
    .await
}

async fn request(fields: &[(&str, &str)], previous: Option<&str>) -> Result<Tokens, String> {
    let body = form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", CLIENT)
        .append_pair("scope", SCOPE)
        .extend_pairs(fields.iter().copied())
        .finish();
    let request =
        HttpRequest::post(TOKEN, body).header("Content-Type", "application/x-www-form-urlencoded");
    let (status, data) = http::send(request).await.map_err(|_| "auth.offline")?;
    parse_tokens(status, &data, previous)
}

fn parse_tokens(status: u16, data: &Value, previous: Option<&str>) -> Result<Tokens, String> {
    if !(200..300).contains(&status) {
        let reason = match data["error"].as_str() {
            Some(
                "invalid_grant" | "interaction_required" | "login_required" | "consent_required",
            ) => "auth.expired",
            Some("access_denied") => "auth.denied",
            Some("invalid_client" | "unauthorized_client" | "invalid_scope") => "auth.client",
            _ if status == 429 || status >= 500 => "auth.offline",
            _ => "auth.failed",
        };
        return Err(reason.into());
    }
    let access = data["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("auth.failed")?;
    let refresh = data["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or(previous)
        .ok_or("auth.failed")?;
    Ok(Tokens {
        access: access.into(),
        refresh: refresh.into(),
    })
}

#[cfg(test)]
#[path = "../tests/unit/oauth.rs"]
mod tests;
