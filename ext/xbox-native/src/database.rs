use std::{collections::BTreeMap, path::Path, sync::Arc};

use nsh_core::{
    prelude::{System, blocking, global},
    storage::Storage,
};
use redb::{
    Database, ReadableDatabase, ReadableTable, ReadableTableMetadata, TableDefinition, TableError,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const FIELDS: TableDefinition<(&str, &str), &[u8]> = TableDefinition::new("fields");
const LISTS: TableDefinition<(&str, u64), &[u8]> = TableDefinition::new("lists");
const MEDIA: TableDefinition<(&str, &str), &[u8]> = TableDefinition::new("media");
const MEDIA_USED: TableDefinition<(&str, &str), i64> = TableDefinition::new("media_used");
const CATALOG: TableDefinition<&str, &[u8]> = TableDefinition::new("gamepass");
const CATALOG_LIMIT: usize = 1_000_000;
// shortcut: NSH Storage holds 5 MiB, use the redb snapshot for larger fixture data.
const STORAGE_LIMIT: usize = 5 * 1024 * 1024;
const SYNC_PAGES: TableDefinition<&str, &[u8]> = TableDefinition::new("sync_pages");
const SYNC_VERSION: u32 = 1;
const SYNC_MAX_AGE: u64 = 86_400_000;
const MEDIA_RETENTION: i64 = 30 * 86_400_000;
const MAPS: &[&str] = &[
    "marks",
    "hidden",
    "overrides",
    "mc",
    "hltb",
    "stamps",
    "_profiles",
];

#[derive(Default)]
pub(crate) struct Patch {
    pub translations: BTreeMap<usize, Value>,
    pub orders: Vec<(usize, Value)>,
    pub delete_profile: Option<String>,
    pub media: Option<(String, String, Vec<u8>, i64)>,
    pub fields: BTreeMap<(&'static str, String), Option<Value>>,
    pub meta: serde_json::Map<String, Value>,
}

fn apply(db: &Database, patch: &Patch) -> Result<()> {
    let tx = db.begin_write()?;
    {
        let mut fields = tx.open_table(FIELDS)?;
        // Opening an empty library alone must not consume the first Xbox sync.
        if fields.is_empty()? {
            tx.open_table(LISTS)?;
            let defaults = crate::model::open(json!({}))?;
            for (name, value) in defaults.as_object().unwrap() {
                if !value.is_array() && !MAPS.contains(&name.as_str()) {
                    fields.insert(("", name.as_str()), serde_json::to_vec(value)?.as_slice())?;
                }
            }
        }
        for (name, value) in &patch.meta {
            fields.insert(("", name.as_str()), serde_json::to_vec(value)?.as_slice())?;
        }
        for ((section, id), entry) in &patch.fields {
            let key = (*section, id.as_str());
            if let Some(value) = entry {
                fields.insert(key, serde_json::to_vec(value)?.as_slice())?;
            } else {
                fields.remove(key)?;
            }
        }
        if let Some(id) = &patch.delete_profile
            && fields.remove(("_profiles", id.as_str()))?.is_none()
        {
            return Err("missing profile".into());
        }
        if !patch.translations.is_empty() || !patch.orders.is_empty() {
            let mut lists = tx.open_table(LISTS)?;
            for (&i, game) in &patch.translations {
                lists.insert(("games", i as u64), serde_json::to_vec(game)?.as_slice())?;
            }
            for (i, order) in &patch.orders {
                if lists
                    .insert(("orders", *i as u64), serde_json::to_vec(order)?.as_slice())?
                    .is_none()
                {
                    return Err("missing order".into());
                }
            }
        }
        if let Some((id, locale, bytes, now)) = &patch.media {
            let key = (id.as_str(), locale.as_str());
            tx.open_table(MEDIA)?.insert(key, bytes.as_slice())?;
            tx.open_table(MEDIA_USED)?.insert(key, *now)?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[derive(Clone)]
pub(crate) struct Store {
    db: Arc<Database>,
    fixture: bool,
}

fn failure(error: impl std::fmt::Display) -> String {
    eprintln!("Xbox Library database: {error}");
    "storage.failed".into()
}

fn open(dir: &Path) -> Result<Database> {
    std::fs::create_dir_all(dir)?;
    Ok(Database::builder()
        .set_cache_size(16 * 1024 * 1024)
        .create(dir.join("library.redb"))?)
}

// Build the replacement off to the side. Never rename a database held by another
// instance or overwrite the only copy, even if the replacement fails to open.
fn install_recovery(dir: &Path, data: &Value) -> Result<Database> {
    use std::fs;
    let original = dir.join("library.redb");
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&original)?;
    file.try_lock()?;
    let recovery = dir.join(format!("recovery-{:016x}", getrandom::u64()?));
    fs::create_dir(&recovery)?;
    let staged = recovery.join("library.redb");
    let preserved = recovery.join("original.redb");
    let db = open(&recovery)?;
    save(&db, None, data, true)?;
    drop(db);
    fs::rename(&original, &preserved)?;
    if let Err(error) = fs::rename(&staged, &original) {
        fs::rename(&preserved, &original)?;
        return Err(error.into());
    }
    open(dir)
}

fn load(db: &Database) -> Result<Option<Value>> {
    let read = db.begin_read()?;
    let fields = match read.open_table(FIELDS) {
        Ok(fields) => fields,
        Err(TableError::TableDoesNotExist(_)) => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut data = json!({"games":[], "orders":[], "extras":[]});
    for section in MAPS {
        data[*section] = json!({});
    }
    for pair in fields.iter()? {
        let (key, bytes) = pair?;
        let (section, id) = key.value();
        let value = serde_json::from_slice(bytes.value())?;
        if section.is_empty() {
            data[id] = value;
        } else {
            data[section]
                .as_object_mut()
                .ok_or("invalid map")?
                .insert(id.to_owned(), value);
        }
    }
    for pair in read.open_table(LISTS)?.iter()? {
        let (key, bytes) = pair?;
        let (section, pos) = key.value();
        let list = data[section].as_array_mut().ok_or("invalid list")?;
        if pos != list.len() as u64 {
            return Err("incomplete list".into());
        }
        list.push(serde_json::from_slice(bytes.value())?);
    }
    Ok(Some(data))
}

fn save(db: &Database, old: Option<&Value>, next: &Value, clear_media: bool) -> Result<()> {
    prepare(db, old, next, clear_media)?.commit()?;
    Ok(())
}

fn clear_media(tx: &redb::WriteTransaction) -> Result<()> {
    tx.delete_table(MEDIA)?;
    tx.delete_table(MEDIA_USED)?;
    Ok(())
}

fn prune_media(db: &Database, now: i64) -> Result<()> {
    let tx = db.begin_write()?;
    {
        let mut media = tx.open_table(MEDIA)?;
        let mut used = tx.open_table(MEDIA_USED)?;
        let before = media.len()?;
        let migrate = used.len()? != before;
        if migrate {
            // Older libraries only recorded when a catalog entry was saved.
            for row in media.iter()? {
                let (key, bytes) = row?;
                if used.get(key.value())?.is_none() {
                    used.insert(key.value(), crate::media::saved_at(bytes.value()))?;
                }
            }
        }
        for row in used.extract_if(|_, last| now.saturating_sub(last) > MEDIA_RETENTION)? {
            media.remove(row?.0.value())?;
        }
        if !migrate && media.len()? == before {
            return Ok(());
        }
    }
    tx.commit()?;
    Ok(())
}

fn media_size(db: &Database) -> Result<u64> {
    let read = db.begin_read()?;
    let mut bytes = 0;
    for table in [
        read.open_untyped_table(MEDIA),
        read.open_untyped_table(MEDIA_USED),
    ] {
        match table {
            Ok(table) => bytes += table.stats()?.stored_bytes(),
            Err(TableError::TableDoesNotExist(_)) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(bytes)
}

// Positions preserve display order and repeated purchases without storing order IDs.
fn prepare(
    db: &Database,
    old: Option<&Value>,
    next: &Value,
    reset_media: bool,
) -> Result<redb::WriteTransaction> {
    let tx = db.begin_write()?;
    if old.is_none() {
        tx.delete_table(FIELDS)?;
        tx.delete_table(LISTS)?;
    }
    if old.is_none()
        || (next["sync"]["libAt"].is_number()
            && old.is_some_and(|data| data["sync"]["libAt"] != next["sync"]["libAt"]))
    {
        tx.delete_table(SYNC_PAGES)?;
    }
    if reset_media {
        clear_media(&tx)?;
    }
    {
        let mut fields = tx.open_table(FIELDS)?;
        let mut lists = tx.open_table(LISTS)?;
        // The first edit also persists defaults that existed only in memory.
        let before = if fields.is_empty()? {
            &Value::Null
        } else {
            old.unwrap_or(&Value::Null)
        };
        for (section, value) in next.as_object().ok_or("invalid library")? {
            let name = section.as_str();
            if before.get(name) == Some(value) {
                continue;
            }
            let prior = &before[name];
            if let Some(rows) = value.as_array() {
                for (i, row) in rows.iter().enumerate() {
                    if prior.get(i) != Some(row) {
                        lists.insert((name, i as u64), serde_json::to_vec(row)?.as_slice())?;
                    }
                }
                for i in rows.len()..prior.as_array().map_or(0, Vec::len) {
                    lists.remove((name, i as u64))?;
                }
            } else if MAPS.contains(&name) {
                let entries = value.as_object().ok_or("invalid map")?;
                for (id, entry) in entries {
                    if prior.get(id) != Some(entry) {
                        fields
                            .insert((name, id.as_str()), serde_json::to_vec(entry)?.as_slice())?;
                    }
                }
                if let Some(previous) = prior.as_object() {
                    for id in previous.keys().filter(|id| !entries.contains_key(*id)) {
                        fields.remove((name, id.as_str()))?;
                    }
                }
            } else {
                fields.insert(("", name), serde_json::to_vec(value)?.as_slice())?;
            }
        }
    }
    Ok(tx)
}

#[derive(Deserialize, Serialize)]
struct SyncCheckpoint {
    version: u32,
    xuid: String,
    started: u64,
    lease: u64,
}

fn sync_checkpoint(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
) -> Result<Option<SyncCheckpoint>> {
    Ok(table
        .get("")?
        .and_then(|row| serde_json::from_slice(row.value()).ok()))
}

fn start_sync(db: &Database, xuid: String, now: u64, lease: u64) -> Result<()> {
    let tx = db.begin_write()?;
    {
        let mut pages = tx.open_table(SYNC_PAGES)?;
        let resume = sync_checkpoint(&pages)?.filter(|checkpoint| {
            checkpoint.version == SYNC_VERSION
                && checkpoint.xuid == xuid
                && now
                    .checked_sub(checkpoint.started)
                    .is_some_and(|age| age < SYNC_MAX_AGE)
        });
        if resume.is_none() {
            pages.retain(|_, _| false)?;
        }
        let checkpoint = SyncCheckpoint {
            version: SYNC_VERSION,
            xuid,
            started: resume.map_or(now, |checkpoint| checkpoint.started),
            lease,
        };
        pages.insert("", serde_json::to_vec(&checkpoint)?.as_slice())?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) struct SyncResume {
    store: Store,
    lease: u64,
}

impl SyncResume {
    pub(crate) async fn get(&self, key: &str) -> std::result::Result<Option<Value>, String> {
        let key = key.to_owned();
        let lease = self.lease;
        self.store
            .run(move |db| {
                let read = db.begin_read()?;
                let pages = match read.open_table(SYNC_PAGES) {
                    Ok(pages) => pages,
                    Err(TableError::TableDoesNotExist(_)) => return Ok(None),
                    Err(error) => return Err(error.into()),
                };
                if !sync_checkpoint(&pages)?.is_some_and(|checkpoint| checkpoint.lease == lease) {
                    return Ok(None);
                }
                Ok(pages
                    .get(key.as_str())?
                    .and_then(|row| serde_json::from_slice(row.value()).ok()))
            })
            .await
    }

    pub(crate) async fn put(&self, key: &str, value: Value) -> std::result::Result<(), String> {
        let key = key.to_owned();
        self.update(move |pages| {
            pages.insert(key.as_str(), serde_json::to_vec(&value)?.as_slice())?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn forget_from(&self, prefix: &str) -> std::result::Result<(), String> {
        let prefix = prefix.to_owned();
        self.update(move |pages| {
            pages.retain(|key, _| !key.starts_with(&prefix))?;
            Ok(())
        })
        .await
    }

    async fn update(
        &self,
        change: impl FnOnce(&mut redb::Table<&'static str, &'static [u8]>) -> Result<()>
        + Send
        + 'static,
    ) -> std::result::Result<(), String> {
        let lease = self.lease;
        self.store
            .run(move |db| {
                let tx = db.begin_write()?;
                {
                    let mut pages = tx.open_table(SYNC_PAGES)?;
                    // A cancelled request may finish its blocking write after a new attempt starts.
                    if !sync_checkpoint(&pages)?.is_some_and(|checkpoint| checkpoint.lease == lease)
                    {
                        return Ok(());
                    }
                    change(&mut pages)?;
                }
                tx.commit()?;
                Ok(())
            })
            .await
    }
}

impl Store {
    pub(crate) async fn resume_sync(&self, xuid: &str) -> std::result::Result<SyncResume, String> {
        let xuid = xuid.to_owned();
        let now = nsh_core::time::unix_ms() as u64;
        let lease = getrandom::u64().map_err(failure)?;
        self.run(move |db| start_sync(db, xuid, now, lease)).await?;
        Ok(SyncResume {
            store: self.clone(),
            lease,
        })
    }

    pub(crate) async fn clear_sync(&self) -> std::result::Result<(), String> {
        self.run(|db| {
            let tx = db.begin_write()?;
            tx.delete_table(SYNC_PAGES)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub(crate) fn current() -> std::result::Result<Self, String> {
        global::<Option<Self>>()
            .with(Clone::clone)
            .ok_or_else(|| "storage.failed".into())
    }

    pub(crate) async fn init(
        sys: System,
        mut recovery: Option<Value>,
    ) -> std::result::Result<(Self, Value, bool, bool), String> {
        // NSH's test driver injects an isolated Storage snapshot and blocks live sockets.
        let fixture = sys.refuse_connections.is_some()
            || (sys.data_dir.is_none() && Storage::get_item("test.redb").is_some());
        if let Some(data) = &mut recovery {
            // Resume sign-out on the next launch if recovery is interrupted.
            data[crate::library::PENDING_LOGOUT] = Value::Bool(true);
        }
        let db = if let Some(dir) = sys.data_dir {
            let replacement = recovery.take();
            blocking(move || match replacement {
                Some(data) => install_recovery(&dir, &data),
                None => open(&dir),
            })
            .await
            .map_err(failure)?
            .map_err(failure)?
        } else if fixture {
            Database::builder()
                .create_with_backend(redb::backends::InMemoryBackend::new())
                .map_err(failure)?
        } else {
            return Err("storage.failed".into());
        };
        let store = Self {
            db: Arc::new(db),
            fixture,
        };
        // Import the previous Storage cache once. The test driver reopens from a
        // Storage snapshot, so retain its mirror just like testLibrary.
        for key in crate::gamepass::CACHE_KEYS {
            if let Some(raw) = Storage::get_item(key) {
                if raw.len() <= CATALOG_LIMIT && store.write_catalog(key, raw, true).await.is_err()
                {
                    continue;
                }
                if !fixture {
                    Storage::remove_item(key);
                }
            }
        }
        let now = nsh_core::time::unix_ms() as i64;
        let saved = store
            .run(move |db| {
                if let Err(error) = prune_media(db, now) {
                    eprintln!("Xbox Library cache cleanup: {error}");
                }
                load(db)
            })
            .await?;
        let mut raw = recovery.as_ref().or(saved.as_ref());
        let seed;
        if fixture
            && raw.is_none()
            && let Some(text) = Storage::get_item("testLibrary")
        {
            seed = serde_json::from_str(&text).map_err(|_| "backup.invalid")?;
            raw = Some(&seed);
        }
        let fresh = raw.is_none();
        let pending = raw.is_some_and(|raw| raw[crate::library::PENDING_LOGOUT] == true);
        let mut data = crate::model::open(raw.cloned().unwrap_or_else(|| json!({})))?;
        // Keep list positions aligned after migrations and seed isolated test databases.
        if !fresh && !pending && saved.as_ref() != Some(&data) {
            data = store
                .run(move |db| {
                    save(db, saved.as_ref(), &data, false)?;
                    Ok(data)
                })
                .await?;
        }
        Ok((store, data, fresh, pending))
    }

    async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Database) -> Result<T> + Send + 'static,
    ) -> std::result::Result<T, String> {
        if self.fixture && nsh_core::data_dir().is_none() {
            return f(&self.db).map_err(failure);
        }
        let db = self.db.clone();
        blocking(move || f(&db))
            .await
            .map_err(failure)?
            .map_err(failure)
    }

    pub(crate) async fn apply(&self, patch: Patch) -> std::result::Result<Patch, String> {
        let fixture = self.fixture;
        let (patch, mirror) = self
            .run(move |db| {
                apply(db, &patch)?;
                let mirror = if fixture {
                    load(db)?.map(|data| data.to_string())
                } else {
                    None
                };
                Ok((patch, mirror))
            })
            .await?;
        if let Some(text) = mirror {
            Self::mirror_text(text);
        }
        Ok(patch)
    }

    pub(crate) async fn write(
        &self,
        old: Option<Value>,
        next: Value,
        clear_media: bool,
    ) -> std::result::Result<Value, String> {
        let data = self
            .run(move |db| {
                save(db, old.as_ref(), &next, clear_media)?;
                Ok(next)
            })
            .await?;
        self.mirror(&data);
        Ok(data)
    }

    pub(crate) async fn replace(
        &self,
        next: Value,
        before_commit: impl Future<Output = std::result::Result<(), String>>,
    ) -> std::result::Result<Value, String> {
        let (tx, data) = self
            .run(move |db| Ok((prepare(db, None, &next, true)?, next)))
            .await?;
        // Dropping the transaction also restores the media cache if sign-out fails.
        before_commit.await?;
        self.run(move |_| Ok(tx.commit()?)).await?;
        self.mirror(&data);
        Ok(data)
    }

    fn mirror(&self, data: &Value) {
        if self.fixture {
            // app.storage() can inspect only small fixtures. A larger redb write is still valid.
            Self::mirror_text(data.to_string());
        }
    }

    fn mirror_text(text: String) {
        if text.len() <= STORAGE_LIMIT {
            let _ = Storage::set_item("testLibrary", text);
        }
    }

    fn images(&self) -> Option<std::path::PathBuf> {
        if self.fixture {
            return None;
        }
        nsh_core::cache_dir().map(|dir| dir.join("images"))
    }

    pub(crate) async fn catalog<T: serde::de::DeserializeOwned + Send + 'static>(
        &self,
        key: &'static str,
    ) -> Option<T> {
        self.run(move |db| {
            let read = db.begin_read()?;
            let table = match read.open_table(CATALOG) {
                Ok(table) => table,
                Err(TableError::TableDoesNotExist(_)) => return Ok(None),
                Err(e) => return Err(e.into()),
            };
            Ok(table.get(key)?.and_then(|v| {
                let bytes = v.value();
                if bytes.len() > CATALOG_LIMIT {
                    return None;
                }
                serde_json::from_slice(bytes).ok()
            }))
        })
        .await
        .ok()
        .flatten()
    }

    pub(crate) async fn write_catalog(
        &self,
        key: &'static str,
        raw: String,
        migrate: bool,
    ) -> std::result::Result<(), String> {
        if raw.len() > CATALOG_LIMIT {
            return Ok(());
        }
        let raw = self
            .run(move |db| {
                let tx = db.begin_write()?;
                {
                    let mut table = tx.open_table(CATALOG)?;
                    if migrate && table.get(key)?.is_some() {
                        return Ok(raw);
                    }
                    table.insert(key, raw.as_bytes())?;
                }
                tx.commit()?;
                Ok(raw)
            })
            .await?;
        if self.fixture && !migrate {
            let _ = Storage::set_item(key, raw);
        }
        Ok(())
    }

    pub(crate) async fn cache_size(&self) -> std::result::Result<u64, String> {
        let dir = self.images();
        self.run(move |db| {
            let mut bytes = media_size(db)?;
            match db.begin_read()?.open_table(CATALOG) {
                Ok(table) => {
                    for row in table.iter()? {
                        bytes += row?.1.value().len() as u64;
                    }
                }
                Err(TableError::TableDoesNotExist(_)) => {}
                Err(e) => return Err(e.into()),
            }
            if let Some(dir) = dir {
                bytes += crate::image_cache::size(&dir)?;
            }
            Ok(bytes)
        })
        .await
    }

    pub(crate) async fn clear_cache(&self) -> std::result::Result<(), String> {
        let dir = self.images();
        self.run(move |db| {
            let tx = db.begin_write()?;
            clear_media(&tx)?;
            tx.delete_table(CATALOG)?;
            tx.commit()?;
            if let Some(dir) = dir {
                crate::image_cache::clear(&dir)?;
            }
            Ok(())
        })
        .await
    }

    pub(crate) async fn media(
        &self,
        id: String,
        locale: String,
        viewed: Option<i64>,
    ) -> std::result::Result<Option<Vec<u8>>, String> {
        self.run(move |db| {
            let read = db.begin_read()?;
            let table = match read.open_table(MEDIA) {
                Ok(table) => table,
                Err(TableError::TableDoesNotExist(_)) => return Ok(None),
                Err(e) => return Err(e.into()),
            };
            let key = (id.as_str(), locale.as_str());
            let bytes = table.get(key)?.map(|v| v.value().to_vec());
            if bytes.is_some()
                && let Some(now) = viewed
            {
                let tx = db.begin_write()?;
                tx.open_table(MEDIA_USED)?.insert(key, now)?;
                tx.commit()?;
            }
            Ok(bytes)
        })
        .await
    }

    pub(crate) async fn cache(
        &self,
        entries: Vec<(String, String, Vec<u8>)>,
        now: i64,
    ) -> std::result::Result<(), String> {
        self.run(move |db| {
            let tx = db.begin_write()?;
            {
                let mut table = tx.open_table(MEDIA)?;
                let mut used = tx.open_table(MEDIA_USED)?;
                for (id, locale, bytes) in entries {
                    let key = (id.as_str(), locale.as_str());
                    // Background catalog refreshes must not extend the last view time.
                    if table.insert(key, bytes.as_slice())?.is_none() {
                        used.insert(key, now)?;
                    }
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
#[path = "../tests/unit/database.rs"]
mod tests;
