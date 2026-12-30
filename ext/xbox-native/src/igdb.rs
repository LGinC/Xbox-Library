use std::collections::{BTreeMap, BTreeSet};

use nsh_core::prelude::{HttpRequest, timer};
use serde_json::{Value, json};

use crate::{
    database::SyncResume,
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

fn checkpoint_games(response: &Value) -> Result<Vec<Value>, String> {
    let games = response.as_array().ok_or("sync.igdbFailed")?;
    Ok(games
        .iter()
        .filter_map(|game| {
            let name = game["name"].as_str()?;
            let entries = |field: &str| {
                game[field]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| {
                        Some(json!({"name": entry["name"].as_str()?, "id": entry["id"].as_u64()?}))
                    })
                    .collect::<Vec<_>>()
            };
            Some(
                json!({"name": name, "dlcs": entries("dlcs"), "expansions": entries("expansions")}),
            )
        })
        .collect())
}

pub(crate) fn credentials() -> Option<(String, String)> {
    let client = std::env::var("IGDB_CLIENT_ID").ok()?;
    let token = std::env::var("IGDB_ACCESS_TOKEN").ok()?;
    (!client.trim().is_empty() && !token.trim().is_empty()).then_some((client, token))
}

pub(crate) async fn request(
    endpoint: &str,
    query: String,
    client: &str,
    token: &str,
) -> Result<Value, String> {
    let request = HttpRequest::post(
        format!("https://api.igdb.com/v4/{endpoint}"),
        query.into_bytes(),
    )
    .header("Client-ID", client)
    .header("Authorization", format!("Bearer {token}"))
    .header("Accept", "application/json");
    http::json(request)
        .await
        .map_err(|_| "sync.igdbFailed".into())
}

pub(crate) async fn classify(extras: &mut [Value], resume: &SyncResume) -> Result<(), String> {
    let Some((client, token)) = credentials() else {
        return Ok(());
    };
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
    let mut requested = false;
    for batch in groups.chunks_mut(40) {
        let names = batch
            .iter()
            .map(|(name, _)| json!(name).to_string())
            .collect::<Vec<_>>()
            .join(",");
        let checkpoint_key = format!("extras/[{names}]");
        let cached = resume
            .get(&checkpoint_key)
            .await?
            .and_then(|value| checkpoint_games(&value).ok());
        let games = if let Some(games) = cached {
            games
        } else {
            if requested {
                timer(std::time::Duration::from_millis(260)).await;
            }
            let query = format!(
                "fields name,dlcs.name,expansions.name; where name = ({names}); limit 500;"
            );
            let response = request("games", query, &client, &token).await?;
            let games = checkpoint_games(&response)?;
            resume.put(&checkpoint_key, json!(&games)).await?;
            requested = true;
            games
        };
        for (parent, entries) in batch {
            for extra in entries {
                if let Some(id) =
                    match_dlc(parent, extra["name"].as_str().unwrap_or_default(), &games)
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

#[cfg(test)]
mod checkpoint_tests {
    use super::*;

    #[test]
    fn igdb_checkpoint_keeps_matching_results_and_only_required_fields() {
        let response = json!([
            {"name":"Game", "secret":"ignored", "dlcs":[
                {"id":1, "name":"Island", "secret":"ignored"},
                {"id":2, "name":"Island"},
                {"id":"3", "name":"Invalid"}
            ], "expansions":[{"id":4, "name":"City"}]},
            {"name":"Other", "dlcs":[{"id":5, "name":"Island"}]},
            {"dlcs":[{"id":6, "name":"City"}]}
        ]);
        let games = checkpoint_games(&response).unwrap();
        for (parent, name) in [
            ("Game", "Island"),
            ("Game", "City"),
            ("Other", "Island"),
            ("Game", "Invalid"),
        ] {
            assert_eq!(
                match_dlc(parent, name, &games),
                match_dlc(parent, name, response.as_array().unwrap())
            );
        }
        assert!(!json!(games).to_string().contains("secret"));
        assert!(checkpoint_games(&json!({})).is_err());
    }
}
