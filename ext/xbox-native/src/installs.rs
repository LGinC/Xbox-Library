use futures_util::{
    FutureExt,
    future::{Abortable, Either, join, select},
};
use nsh_core::prelude::*;
use serde_json::Value;

use crate::{
    history, http, library,
    products::valid_id,
    sync::{AbortSignal, with_live_ticket},
};

const FAILED: &str = "installs.failed";
const CANCELLED: &str = "auth.cancelled";
const XCCS: &str = "https://xccs.xboxlive.com/lists";

#[derive(JsObject)]
pub struct InstallDrive {
    id: Option<String>,
    name: String,
    total: f64,
    free: f64,
}

#[derive(JsObject)]
pub struct InstallConsole {
    id: String,
    name: String,
    model: String,
    drives: Vec<InstallDrive>,
    storage_partial: bool,
}

#[derive(JsObject)]
pub struct InstalledGame {
    product_id: Option<String>,
    title_id: Option<String>,
    name: String,
    bytes: Option<f64>,
    drive_id: Option<String>,
    instance_id: Option<String>,
    last_active: Option<i64>,
}

#[derive(JsObject)]
pub struct InstallSnapshot {
    games: Vec<InstalledGame>,
    drives: Vec<InstallDrive>,
    partial: bool,
    storage_partial: bool,
    error: Option<String>,
}

fn active(account: &str) -> Result<(), String> {
    if library::read(|index| {
        index.meta["settings"]["online"] != false
            && index.meta["account"]["xuid"].as_str().unwrap_or_default() == account
    }) == Some(true)
    {
        Ok(())
    } else {
        Err(CANCELLED.into())
    }
}

fn label(value: &Value) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 1024)
}

fn device_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_{}".contains(&b))
}

fn bytes(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|n| n.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(n))
}

fn drive_id(row: &Value) -> Option<String> {
    label(&row["storageDeviceId"]).map(str::to_ascii_uppercase)
}

fn drives(rows: &[Value]) -> (Vec<InstallDrive>, bool) {
    if rows.len() > 32 {
        return (Vec::new(), true);
    }
    let disks: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let total = bytes(&row["totalSpaceBytes"])?;
            let free = bytes(&row["freeSpaceBytes"])?;
            (total > 0.0 && free <= total).then(|| InstallDrive {
                id: drive_id(row),
                name: label(&row["storageDeviceName"]).unwrap_or_default().into(),
                total,
                free,
            })
        })
        .collect();
    let partial = disks.len() != rows.len();
    (disks, partial)
}

fn console(row: &Value) -> Result<InstallConsole, String> {
    let id = label(&row["id"]).filter(|id| device_id(id)).ok_or(FAILED)?;
    let model = label(&row["consoleType"]).unwrap_or("Xbox");
    let (drives, storage_partial) = match &row["storageDevices"] {
        Value::Array(rows) => drives(rows),
        Value::Null => (Vec::new(), false),
        _ => (Vec::new(), true),
    };
    Ok(InstallConsole {
        id: id.into(),
        name: label(&row["name"]).unwrap_or(model).into(),
        model: model.into(),
        storage_partial,
        drives,
    })
}

fn installed(rows: &[Value]) -> Result<(Vec<InstalledGame>, bool), String> {
    let mut games = Vec::new();
    let mut partial = false;
    for row in rows {
        match row["isGame"].as_bool() {
            Some(true) => (),
            Some(false) => continue,
            None => {
                partial = true;
                continue;
            }
        }
        let product_id = label(&row["oneStoreProductId"])
            .filter(|id| valid_id(id))
            .map(str::to_ascii_uppercase);
        let title_id = history::title_id(&row["titleId"]);
        let Some(name) = label(&row["name"])
            .or(product_id.as_deref())
            .or(title_id.as_deref())
            .map(str::to_owned)
        else {
            partial = true;
            continue;
        };
        games.push(InstalledGame {
            product_id,
            title_id,
            name,
            bytes: bytes(&row["sizeInBytes"]),
            drive_id: drive_id(row),
            instance_id: label(&row["instanceId"]).map(str::to_ascii_uppercase),
            last_active: crate::index::timestamp(&row["lastActiveTime"]).filter(|&ms| ms > 0),
        });
    }
    if games.is_empty() && partial {
        return Err(FAILED.into());
    }
    Ok((games, partial))
}

// Storage and games are independently useful. Never hide cancellation or ticket renewal.
fn snapshot(
    result: Result<(Vec<InstalledGame>, bool), String>,
    (drives, storage_partial): (Vec<InstallDrive>, bool),
) -> Result<InstallSnapshot, String> {
    let (games, partial, error) = match result {
        Ok((games, partial)) => (games, partial, None),
        Err(reason) if reason == CANCELLED || reason == "HTTP 401" => return Err(reason),
        Err(reason) => (Vec::new(), false, Some(reason)),
    };
    Ok(InstallSnapshot {
        games,
        partial,
        error,
        drives,
        storage_partial,
    })
}

fn results<'a>(data: &'a Value, device: Option<&str>, limit: usize) -> Result<&'a [Value], String> {
    match data["status"]["errorCode"].as_str() {
        Some("OK") => (),
        Some("RemoteManagementDisabled" | "XboxNotPaired") => return Err("installs.remote".into()),
        _ => return Err(FAILED.into()),
    }
    if !data["deviceId"].is_null() && data["deviceId"].as_str() != device {
        return Err(FAILED.into());
    }
    data["result"]
        .as_array()
        .filter(|rows| rows.len() <= limit)
        .map(Vec::as_slice)
        .ok_or_else(|| FAILED.into())
}

async fn list(path: &str, ticket: &str, limit: usize) -> Result<Value, String> {
    let request = HttpRequest::get(format!("{XCCS}/{path}"))
        .header("Authorization", ticket)
        .header("Accept", "application/json")
        .header("x-xbl-contract-version", "4")
        .header("skillplatform", "RemoteManagement");
    let (status, body) = http::limited(request, 10, limit)
        .await
        .map_err(|_| FAILED)?;
    match status {
        200 => serde_json::from_slice(&body).map_err(|_| FAILED.into()),
        401 => Err("HTTP 401".into()),
        _ => Err(FAILED.into()),
    }
}

async fn console_request<T>(
    account: &str,
    signal: AbortSignal,
    load: impl AsyncFn(&str) -> Result<T, String>,
) -> Result<T, String> {
    if signal.is_aborted() {
        return Err(CANCELLED.into());
    }
    active(account)?;
    // Only interrupt the HTTP work, never a keyring write during ticket renewal.
    // A 401 may invoke the callback twice with the same cancellation signal.
    let cancelled = Abortable::new(std::future::pending::<()>(), signal.0).shared();
    with_live_ticket(async |xuid, ticket| {
        if xuid != account {
            return Err(CANCELLED.into());
        }
        active(xuid)?;
        match select(cancelled.clone(), std::pin::pin!(load(ticket))).await {
            Either::Left(_) => Err(CANCELLED.into()),
            Either::Right((result, _)) => {
                active(xuid)?;
                result
            }
        }
    })
    .await
}

/// Read installation data separately from purchased licenses.
#[module]
pub struct Installs;

#[module]
impl Installs {
    /// List consoles paired with the active Xbox account.
    pub async fn consoles(
        account: String,
        signal: AbortSignal,
    ) -> Result<Vec<InstallConsole>, String> {
        console_request(&account, signal, async |ticket| {
            let data = list(
                "devices?queryCurrentDevice=false&includeStorageDevices=true",
                ticket,
                512 * 1024,
            )
            .await?;
            results(&data, None, 32)?.iter().map(console).collect()
        })
        .await
    }

    /// List games and optionally query storage not returned by the console list.
    pub async fn console_games(
        account: String,
        id: String,
        need_drives: bool,
        signal: AbortSignal,
    ) -> Result<InstallSnapshot, String> {
        if !device_id(&id) {
            return Err(FAILED.into());
        }
        let device = http::encode(&id);
        console_request(&account, signal, async |ticket| {
            let apps = format!("installedApps?deviceId={device}");
            let (data, storage) = join(list(&apps, ticket, 8 * 1024 * 1024), async {
                if !need_drives {
                    return Ok((Vec::new(), false));
                }
                let data = list(
                    &format!("storageDevices?deviceId={device}"),
                    ticket,
                    128 * 1024,
                )
                .await?;
                Ok::<_, String>(drives(results(&data, Some(&id), 32)?))
            })
            .await;
            let storage = match storage {
                Ok(disks) => disks,
                Err(reason) if reason == "HTTP 401" => return Err(reason),
                Err(_) => (Vec::new(), true),
            };
            let games = data.and_then(|data| installed(results(&data, Some(&id), 10_000)?));
            snapshot(games, storage)
        })
        .await
    }

    /// On Windows, look up only installed package families in the public Game Pass list.
    pub async fn pc_games(account: String, signal: AbortSignal) -> Result<InstallSnapshot, String> {
        #[cfg(windows)]
        {
            Abortable::new(pc::load(&account), signal.0)
                .await
                .map_err(|_| CANCELLED)?
        }
        #[cfg(not(windows))]
        {
            let _ = (account, signal);
            Err("Windows only".into())
        }
    }
}

#[cfg(any(windows, test))]
mod pc {
    use super::*;

    pub(super) fn valid_family(family: &str) -> bool {
        family.split_once('_').is_some_and(|(name, publisher)| {
            (3..=50).contains(&name.len())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                && publisher.len() == 13
                && publisher.bytes().all(|b| b.is_ascii_alphanumeric())
        })
    }

    #[cfg(windows)]
    fn local_families(body: &str) -> Result<(Vec<String>, bool), String> {
        use std::ptr::null_mut;
        use windows_sys::Win32::{
            Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
            Storage::Packaging::Appx::GetPackagesByPackageFamily,
        };

        #[derive(serde::Deserialize)]
        struct Catalog {
            #[serde(rename = "PackageFamilyNames")]
            families: Vec<String>,
        }
        let mut families = serde_json::from_str::<Catalog>(body)
            .map_err(|_| FAILED)?
            .families;
        if !(1..=4096).contains(&families.len()) || !families.iter().all(|s| valid_family(s)) {
            return Err(FAILED.into());
        }
        families.sort_by_cached_key(|s| s.to_ascii_lowercase());
        families.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        let mut matches = Vec::new();
        let mut partial = false;
        let mut wide = Vec::with_capacity(65);
        for family in families {
            wide.clear();
            wide.extend(family.encode_utf16().chain([0]));
            let (mut count, mut length) = (0, 0);
            // SAFETY: a NUL-terminated PFN and valid count pointers, with both optional
            // buffers null for the documented size query. Never enumerate unrelated apps.
            let result = unsafe {
                GetPackagesByPackageFamily(
                    wide.as_ptr(),
                    &mut count,
                    null_mut(),
                    &mut length,
                    null_mut(),
                )
            };
            match result {
                ERROR_SUCCESS if count == 0 => (),
                ERROR_INSUFFICIENT_BUFFER | ERROR_SUCCESS if count > 0 => matches.push(family),
                _ => partial = true,
            }
        }
        Ok((matches, partial))
    }

    pub(super) fn product(data: &Value) -> Option<InstalledGame> {
        let row = data["Products"]
            .as_array()?
            .iter()
            .find(|row| row["ProductKind"] == "Game")?;
        let id = label(&row["ProductId"]).filter(|id| valid_id(id))?;
        Some(InstalledGame {
            product_id: Some(id.to_ascii_uppercase()),
            name: label(&row["LocalizedProperties"][0]["ProductTitle"])
                .unwrap_or(id)
                .into(),
            title_id: None,
            bytes: None,
            drive_id: None,
            instance_id: None,
            last_active: None,
        })
    }

    #[cfg(windows)]
    async fn lookup(family: String) -> Option<InstalledGame> {
        let url = format!(
            "https://displaycatalog.mp.microsoft.com/v7.0/products/lookup?alternateId=PackageFamilyName&value={family}&market=US&languages=en-US&fieldsTemplate=browse"
        );
        let body = http::public_text(&url, 1024 * 1024).await.ok()?;
        product(&serde_json::from_str(&body).ok()?)
    }

    // Only local fixed drive roots, never paths from the catalog or package files.
    // PFN membership alone says nothing about a game's volume or bytes on disk.
    #[cfg(windows)]
    fn fixed_drives() -> (Vec<InstallDrive>, bool) {
        use windows_sys::Win32::Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives,
        };
        const DRIVE_FIXED: u32 = 3;
        let mut drives = Vec::new();
        // SAFETY: no arguments; returns a bit mask of assigned drive letters, or zero on failure.
        let mask = unsafe { GetLogicalDrives() };
        let mut partial = mask == 0;
        for i in 0..26 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = b'A' + i;
            let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
            // SAFETY: root is a local drive letter with trailing slash and NUL.
            if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
                continue;
            }
            let (mut free, mut total) = (0, 0);
            // SAFETY: valid outputs, optional system-wide free byte count omitted.
            if unsafe {
                GetDiskFreeSpaceExW(root.as_ptr(), &mut free, &mut total, std::ptr::null_mut())
            } == 0
                || total == 0
                || free > total
                || total > 9_007_199_254_740_991
            {
                partial = true;
                continue;
            }
            let name = format!("{}:", letter as char);
            drives.push(InstallDrive {
                id: None,
                name,
                free: free as f64,
                total: total as f64,
            });
        }
        (drives, partial)
    }

    #[cfg(windows)]
    pub(super) async fn load(account: &str) -> Result<InstallSnapshot, String> {
        active(account)?;
        let (storage, result) = join(blocking(fixed_drives), games(account)).await;
        active(account)?;
        snapshot(result, storage.unwrap_or((Vec::new(), true)))
    }

    #[cfg(windows)]
    async fn games(account: &str) -> Result<(Vec<InstalledGame>, bool), String> {
        use futures_util::stream::{self, StreamExt};
        const MAX_LOOKUPS: usize = 128;
        active(account)?;
        let body = http::public_text("https://catalog.gamepass.com/misc/pc-pfns-list", 512 * 1024)
            .await
            .map_err(|_| FAILED)?;
        active(account)?;
        let (matches, mut partial) = blocking(move || local_families(&body))
            .await
            .map_err(|_| FAILED)??;
        active(account)?;
        partial |= matches.len() > MAX_LOOKUPS;
        let mut pending =
            stream::iter(matches.into_iter().take(MAX_LOOKUPS).map(lookup)).buffer_unordered(4);
        let mut games = Vec::new();
        while let Some(result) = pending.next().await {
            active(account)?;
            match result {
                Some(game) => games.push(game),
                None => partial = true,
            }
        }
        if games.is_empty() && partial {
            return Err(FAILED.into());
        }
        Ok((games, partial))
    }
}

#[cfg(test)]
#[path = "../tests/unit/installs.rs"]
mod tests;

#[cfg(test)]
#[path = "../tests/unit/storage.rs"]
mod storage_tests;
