use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(crate) struct Session {
    pub(crate) xuid: String,
    pub(crate) gamertag: Option<String>,
    pub(crate) xbl: String,
    pub(crate) mp: String,
}

pub(crate) struct Msa {
    pub(crate) access: String,
    pub(crate) refresh: String,
}

pub(crate) fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.trim().is_empty())
}

pub(crate) fn msa(data: &Value) -> Result<Msa, String> {
    Ok(Msa {
        access: text(&data["access_token"]).ok_or("auth.failed")?.into(),
        refresh: text(&data["refresh_token"]).ok_or("auth.failed")?.into(),
    })
}

fn header(ticket: &Value) -> Result<String, String> {
    let token = text(&ticket["Token"]).ok_or("auth.xbox")?;
    let hash = text(&ticket["DisplayClaims"]["xui"][0]["uhs"]).ok_or("auth.xbox")?;
    let expires = text(&ticket["NotAfter"])
        .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
        .ok_or("auth.xbox")?;
    if expires.unix_timestamp() <= OffsetDateTime::now_utc().unix_timestamp() + 60 {
        return Err("auth.xbox".into());
    }
    Ok(format!("XBL3.0 x={hash};{token}"))
}

pub(crate) fn from_tokens(xbl: &Value, mp: &Value) -> Result<Session, String> {
    let claims = &xbl["DisplayClaims"]["xui"][0];
    let xid = &claims["xid"];
    let xuid = text(xid)
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .map(str::to_owned)
        .or_else(|| xid.as_u64().map(|id| id.to_string()))
        .ok_or("auth.profile")?;
    Ok(Session {
        xuid,
        gamertag: text(&claims["gtg"])
            .or_else(|| text(&claims["mgt"]))
            .map(str::to_owned),
        xbl: header(xbl)?,
        mp: header(mp).map_err(|_| "auth.access")?,
    })
}

#[cfg(test)]
#[path = "../tests/unit/auth.rs"]
mod tests;
