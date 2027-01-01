use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::{database::Patch, library, stream_input::StreamController};

const INVALID: &str = "Invalid controller preset";

fn record(value: &Value, id: u64) -> bool {
    (1..2_147_483_647).contains(&id)
        && value.as_object().is_some_and(|fields| {
            fields.len() == 3
                && value["id"].as_u64() == Some(id)
                && value["name"]
                    .as_str()
                    .is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 256)
                && StreamController::normalize(value["data"].clone()).is_ok()
        })
}

pub(crate) fn valid(value: &Value) -> bool {
    let Some(next) = value["nextId"]
        .as_u64()
        .filter(|id| (1..=2_147_483_647).contains(id))
    else {
        return false;
    };
    value.as_object().is_some_and(|fields| fields.len() == 2)
        && value["records"].as_object().is_some_and(|records| {
            records.len() <= 128
                && records.iter().all(|(key, value)| {
                    key.parse::<u64>()
                        .is_ok_and(|id| key == &id.to_string() && id < next && record(value, id))
                })
        })
}

fn change(state: &mut Value, action: &str, args: Value) -> Result<Value, String> {
    if action == "import" {
        if !state.is_null() {
            return Ok(state.clone());
        }
        let records = args.as_object().ok_or(INVALID)?;
        let next = records
            .values()
            .filter_map(|row| row["id"].as_u64())
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(INVALID)?;
        let imported = json!({"nextId": next, "records": args});
        if !valid(&imported) {
            return Err(INVALID.into());
        }
        *state = imported;
        return Ok(state.clone());
    }
    if !valid(state) {
        return Err(INVALID.into());
    }
    let mut updated = state.clone();
    let id = match action {
        "add" => {
            let id = state["nextId"].as_u64().ok_or(INVALID)?;
            if state["records"].as_object().unwrap().len() >= 128 {
                return Err(INVALID.into());
            }
            let mut row = args;
            let fields = row.as_object_mut().ok_or(INVALID)?;
            if fields.contains_key("id") {
                return Err(INVALID.into());
            }
            fields.insert("id".into(), json!(id));
            if !record(&row, id) {
                return Err(INVALID.into());
            }
            updated["records"][id.to_string()] = row;
            updated["nextId"] = json!(id + 1);
            id
        }
        "put" => {
            let id = args["id"].as_u64().ok_or(INVALID)?;
            if !record(&args, id) || state["records"].get(id.to_string()).is_none() {
                return Err(INVALID.into());
            }
            updated["records"][id.to_string()] = args;
            id
        }
        "delete" => {
            let id = args
                .as_u64()
                .filter(|id| (1..2_147_483_647).contains(id))
                .ok_or(INVALID)?;
            updated["records"]
                .as_object_mut()
                .unwrap()
                .remove(&id.to_string());
            id
        }
        _ => return Err(INVALID.into()),
    };
    *state = updated;
    Ok(json!(id))
}

#[module]
/// Validated keyboard/mouse presets stored with the local library.
pub struct StreamPresets;

#[module]
impl StreamPresets {
    /// Null until existing webpage presets have been imported successfully.
    pub async fn read() -> Result<Value, String> {
        library::read(|index| index.meta["settings"]["streamPresets"].clone())
            .ok_or_else(|| "storage.failed".into())
    }

    /// Commit one import or preset edit without changing the old copy on failure.
    pub async fn edit(action: String, args: Value) -> Result<Value, String> {
        let write = library::lock().await;
        let mut settings =
            library::read(|index| index.meta["settings"].clone()).ok_or("storage.failed")?;
        let mut presets = settings["streamPresets"].clone();
        let result = change(&mut presets, &action, args)?;
        if settings["streamPresets"] != presets {
            settings["streamPresets"] = presets;
            let mut patch = Patch::default();
            patch.meta.insert("settings".into(), settings);
            library::apply(write, patch).await?;
        }
        Ok(result)
    }
}

#[cfg(test)]
#[path = "../tests/unit/stream_presets.rs"]
mod tests;
