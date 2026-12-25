use nsh_core::prelude::*;
use serde_json::Value;

use crate::{
    auth::text,
    backcompat::{live_pages, live_request},
    index::timestamp,
    media::image_url,
    urls::ACHIEVEMENTS,
    xbox::xbox_json,
};

#[derive(JsObject)]
pub struct Achievement {
    id: Option<String>,
    service_config_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    points: Option<u32>,
    unlocked: bool,
    unlocked_at: Option<f64>,
}

fn achievement(item: &Value) -> Result<Achievement, String> {
    let unlocked = item["progressState"] == "Achieved" && item["isRevoked"] != true;
    let secret = !unlocked && item["isSecret"] == true;
    let (name, description, icon) = if secret {
        (None, None, None)
    } else {
        let name = text(&item["name"]).ok_or("sync.incomplete")?;
        let description = if unlocked {
            text(&item["description"])
        } else {
            text(&item["lockedDescription"]).or_else(|| text(&item["description"]))
        };
        let icon = item["mediaAssets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|asset| asset["type"] == "Icon")
            .filter_map(|asset| asset["url"].as_str().map(str::trim))
            .find_map(|url| image_url(url.strip_prefix("http:").unwrap_or(url)));
        (Some(name.to_owned()), description.map(str::to_owned), icon)
    };
    let points = item["rewards"]
        .as_array()
        .and_then(|rewards| rewards.iter().find(|r| r["type"] == "Gamerscore"))
        .and_then(|r| {
            let value = &r["value"];
            value
                .as_str()
                .and_then(|s| s.parse().ok())
                .or_else(|| value.as_u64()?.try_into().ok())
        });
    let unlocked_at = timestamp(&item["progression"]["timeUnlocked"])
        .filter(|ms| unlocked && *ms > 0)
        .map(|ms| ms as f64);
    Ok(Achievement {
        id: text(&item["id"])
            .map(str::to_owned)
            .or_else(|| item["id"].as_u64().map(|id| id.to_string())),
        service_config_id: text(&item["serviceConfigId"]).map(str::to_owned),
        name,
        description,
        icon,
        points,
        unlocked,
        unlocked_at,
    })
}

pub(crate) async fn guide_name(
    xuid: &str,
    xbl: &str,
    scid: &str,
    id: &str,
) -> Result<String, String> {
    for key in [scid, id] {
        if key.is_empty()
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("sync.incomplete".into());
        }
    }
    let url = format!("{ACHIEVEMENTS}/users/xuid({xuid})/achievements/{scid}/{id}");
    let data = xbox_json(live_request(url, xbl, "en-US")).await?;
    let item = data.get("achievement").unwrap_or(&data["achievements"][0]);
    text(&item["name"])
        .map(str::to_owned)
        .ok_or_else(|| "sync.incomplete".into())
}

pub(crate) async fn load(
    xuid: &str,
    xbl: &str,
    title: u32,
    locale: &str,
) -> Result<Vec<Achievement>, String> {
    let url = format!(
        "{ACHIEVEMENTS}/users/xuid({xuid})/achievements?titleId={title}&types=Persistent&maxItems=100"
    );
    let mut items = Vec::new();
    live_pages(&url, "achievements", xbl, locale, |response, _| {
        for item in response["achievements"].as_array().unwrap() {
            items.push(achievement(item)?);
        }
        Ok(())
    })
    .await?;
    Ok(items)
}

#[cfg(test)]
#[path = "../tests/unit/achievements.rs"]
mod tests;
