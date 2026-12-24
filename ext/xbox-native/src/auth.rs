use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(crate) struct Session {
    pub(crate) xuid: String,
    pub(crate) gamertag: Option<String>,
    pub(crate) xbl: String,
    pub(crate) mp: Result<String, String>,
    pub(crate) expires_at: i64,
}

pub(crate) struct Capture {
    pub(crate) session: Session,
    pub(crate) stored: String,
}

pub(crate) struct Msa {
    pub(crate) access: String,
    pub(crate) refresh: String,
}

struct Ticket {
    token: String,
    user_hash: String,
}

impl Ticket {
    fn header(&self) -> String {
        format!("XBL3.0 x={};{}", self.user_hash, self.token)
    }
}

fn number_id(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn ticket(value: &Value) -> Option<Ticket> {
    Some(Ticket {
        token: text(value.get("token")?)?,
        user_hash: text(value.get("userHash")?)?,
    })
}

fn xui(value: &Value) -> Option<&Value> {
    value.get("DisplayClaims")?.get("xui")?.as_array()?.first()
}

fn xuid(value: &Value) -> Option<String> {
    text(value).filter(|value| number_id(value)).or_else(|| {
        value
            .as_u64()
            .map(|value| value.to_string())
            .filter(|value| number_id(value))
    })
}

fn expiration(value: &str) -> Option<i64> {
    OffsetDateTime::parse(value, &Rfc3339)
        .ok()
        .or_else(|| {
            let date = value.get(..19)?;
            OffsetDateTime::parse(&format!("{date}Z"), &Rfc3339).ok()
        })
        .map(|value| value.unix_timestamp())
}

fn xsts_ticket(value: &Value) -> Option<Ticket> {
    Some(Ticket {
        token: text(value.get("Token")?)?,
        user_hash: text(xui(value)?.get("uhs")?)?,
    })
}

pub(crate) fn refresh_token(payload: &str) -> Option<String> {
    let data: Value = serde_json::from_str(payload).ok()?;
    text(&data["msa"]["refresh"])
}

pub(crate) fn msa(payload: &str) -> Result<Msa, String> {
    let data: Value = serde_json::from_str(payload).map_err(|_| "auth.failed")?;
    if data["error"].as_str() == Some("access_denied") {
        return Err("auth.denied".into());
    }
    Ok(Msa {
        access: text(&data["access_token"]).ok_or("auth.failed")?,
        refresh: text(&data["refresh_token"]).ok_or("auth.failed")?,
    })
}

/// Parse stored Xbox tickets, including a Microsoft refresh grant when present.
pub(crate) fn parse(payload: &str, min_remaining: i64) -> Result<Capture, String> {
    let data: Value = serde_json::from_str(payload).map_err(|_| "auth.failed")?;
    let xbl = ticket(&data["xbl"]).ok_or("auth.failed")?;
    let expires = data
        .get("expiration")
        .and_then(Value::as_str)
        .and_then(expiration)
        .ok_or("auth.expired")?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    if expires <= now + min_remaining {
        return Err("auth.expired".into());
    }
    let xuid = xuid(&data["xuid"]).ok_or("auth.profile")?;
    let gamertag = data.get("gamertag").and_then(text);
    let mp = data.get("mp").and_then(ticket);
    let refresh = text(&data["msa"]["refresh"]);
    let stored = json!({
        "xbl": {"token": xbl.token, "userHash": xbl.user_hash},
        "mp": mp.as_ref().map(|ticket| json!({"token": ticket.token, "userHash": ticket.user_hash})),
        "xuid": xuid,
        "gamertag": gamertag,
        "expiration": data["expiration"],
        "msa": refresh.as_ref().map(|value| json!({"refresh": value})),
    })
    .to_string();
    Ok(Capture {
        session: Session {
            xbl: xbl.header(),
            mp: mp
                .as_ref()
                .map(Ticket::header)
                .ok_or_else(|| "auth.access".into()),
            xuid,
            gamertag,
            expires_at: expires,
        },
        stored,
    })
}

pub(crate) fn from_tokens(
    xbl: &Value,
    mp: Option<&Value>,
    refresh: &str,
) -> Result<Capture, String> {
    let xbl_ticket = xsts_ticket(xbl).ok_or("auth.xbox")?;
    let claims = xui(xbl).ok_or("auth.profile")?;
    let xuid = xuid(&claims["xid"]).ok_or("auth.profile")?;
    let gamertag = text(&claims["gtg"]).or_else(|| text(&claims["mgt"]));
    let xbl_exp = text(&xbl["NotAfter"]).ok_or("auth.failed")?;
    let mp_ticket = mp.and_then(xsts_ticket);
    let mp_exp = mp.and_then(|value| text(&value["NotAfter"]));
    let expires = match mp_exp.as_deref() {
        Some(mp_exp)
            if expiration(mp_exp).unwrap_or(i64::MAX) < expiration(&xbl_exp).unwrap_or(0) =>
        {
            mp_exp.to_owned()
        }
        _ => xbl_exp,
    };
    parse(
        &json!({
            "xbl": {"token": xbl_ticket.token, "userHash": xbl_ticket.user_hash},
            "mp": mp_ticket.as_ref().map(|ticket| json!({"token": ticket.token, "userHash": ticket.user_hash})),
            "xuid": xuid,
            "gamertag": gamertag,
            "expiration": expires,
            "msa": {"refresh": refresh},
        })
        .to_string(),
        60,
    )
}

#[cfg(test)]
#[path = "../tests/unit/auth.rs"]
mod tests;
