use std::collections::{BTreeMap, BTreeSet};

use nsh_core::prelude::{HttpRequest, timer};
use serde_json::{Value, json};

use crate::{
    http,
    matching::{clean_title, normalize},
};

fn match_dlc(parent: &str, name: &str, games: &[Value]) -> Option<u64> {
    let parent = normalize(parent);
    let name = normalize(&name.replace(['™', '®', '©'], ""));
    if parent.is_empty() || name.is_empty() {
        return None;
    }
    let mut matches = games
        .iter()
        .filter(|game| {
            game["name"]
                .as_str()
                .is_some_and(|n| normalize(n) == parent)
        })
        .flat_map(|game| [&game["dlcs"], &game["expansions"]])
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(|dlc| {
            let title = normalize(dlc["name"].as_str()?);
            (name == title
                || name == format!("{parent} {title}")
                || title == format!("{parent} {name}"))
            .then(|| dlc["id"].as_u64())
            .flatten()
        })
        .collect::<BTreeSet<_>>();
    (matches.len() == 1).then(|| matches.pop_first()).flatten()
}

pub(crate) async fn classify(extras: &mut [Value]) -> Result<(), String> {
    let (Ok(client), Ok(token)) = (
        std::env::var("IGDB_CLIENT_ID"),
        std::env::var("IGDB_ACCESS_TOKEN"),
    ) else {
        return Ok(());
    };
    if client.trim().is_empty() || token.trim().is_empty() {
        return Ok(());
    }
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for extra in extras {
        if let Some(name) = extra["parentName"]
            .as_str()
            .map(clean_title)
            .filter(|s| !s.is_empty())
        {
            groups.entry(name).or_default().push(extra);
        }
    }
    let mut groups: Vec<_> = groups.into_iter().collect();
    for (i, batch) in groups.chunks_mut(40).enumerate() {
        if i > 0 {
            timer(std::time::Duration::from_millis(260)).await;
        }
        let names = batch
            .iter()
            .map(|(name, _)| json!(name).to_string())
            .collect::<Vec<_>>()
            .join(",");
        let query =
            format!("fields name,dlcs.name,expansions.name; where name = ({names}); limit 500;");
        let request = HttpRequest::post("https://api.igdb.com/v4/games", query.into_bytes())
            .header("Client-ID", &client)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/json");
        let response = http::json(request).await.map_err(|_| "sync.igdbFailed")?;
        let games = response.as_array().ok_or("sync.igdbFailed")?;
        for (parent, entries) in batch {
            for extra in entries {
                if let Some(id) =
                    match_dlc(parent, extra["name"].as_str().unwrap_or_default(), games)
                {
                    extra["igdbId"] = json!(id);
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../tests/unit/igdb.rs"]
mod tests;
