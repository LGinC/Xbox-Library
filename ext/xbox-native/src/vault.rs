use std::rc::Rc;

use futures_util::lock::Mutex;
use nsh_core::{prelude::global, storage::Storage};

const KEY: &str = "xbox.xbl";
const LEGACY: &str = "xbox.oauth";

#[derive(Default)]
struct VaultLock(Rc<Mutex<()>>);

pub(crate) fn present() -> bool {
    Storage::get_item(KEY).is_some()
}

pub(crate) async fn read(generation: u64) -> Result<Option<String>, String> {
    let lock = global::<VaultLock>().with(|lock| lock.0.clone());
    let _guard = lock.lock().await;
    crate::sync::check_login(generation)?;
    let value = platform::read().await?;
    crate::sync::check_login(generation)?;
    Ok(value)
}

pub(crate) async fn write(text: &str, generation: u64) -> Result<(), String> {
    let lock = global::<VaultLock>().with(|lock| lock.0.clone());
    let _guard = lock.lock().await;
    crate::sync::check_login(generation)?;
    platform::write(text, generation).await
}

pub(crate) async fn delete(generation: u64) -> Result<(), String> {
    let lock = global::<VaultLock>().with(|lock| lock.0.clone());
    let _guard = lock.lock().await;
    crate::sync::check_login(generation)?;
    platform::delete().await
}

#[cfg(not(windows))]
pub(crate) fn nonce() -> Result<String, String> {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "auth.start")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

#[cfg(windows)]
mod windows {
    use std::{ptr, slice};

    use super::{KEY, LEGACY, Storage};
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };

    struct Output(CRYPT_INTEGER_BLOB);

    impl Drop for Output {
        fn drop(&mut self) {
            if !self.0.pbData.is_null() {
                unsafe {
                    for index in 0..self.0.cbData as usize {
                        self.0.pbData.add(index).write_volatile(0);
                    }
                    LocalFree(self.0.pbData.cast());
                }
            }
        }
    }

    fn transform(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(data.len()).map_err(|_| "auth.storage")?,
            pbData: data.as_ptr().cast_mut(),
        };
        let mut output = Output(CRYPT_INTEGER_BLOB::default());
        let result = unsafe {
            if protect {
                CryptProtectData(
                    &input,
                    ptr::null(),
                    ptr::null(),
                    ptr::null(),
                    ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    ptr::null_mut(),
                    ptr::null(),
                    ptr::null(),
                    ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            }
        };
        if result == 0 || (output.0.cbData != 0 && output.0.pbData.is_null()) {
            return Err("auth.storage".into());
        }
        if output.0.cbData == 0 {
            return Ok(Vec::new());
        }
        Ok(unsafe { slice::from_raw_parts(output.0.pbData, output.0.cbData as usize) }.to_vec())
    }

    pub(super) fn seal(text: &str) -> Result<String, String> {
        Ok(STANDARD.encode(transform(text.as_bytes(), true)?))
    }

    pub(super) fn open(encoded: &str) -> Result<String, String> {
        let data = STANDARD.decode(encoded).map_err(|_| "auth.storage")?;
        String::from_utf8(transform(&data, false)?).map_err(|_| "auth.storage".into())
    }

    pub(crate) async fn read() -> Result<Option<String>, String> {
        Storage::remove_item(LEGACY);
        Storage::get_item(KEY).as_deref().map(open).transpose()
    }

    pub(crate) async fn write(text: &str, _generation: u64) -> Result<(), String> {
        Storage::remove_item(LEGACY);
        Storage::set_item(KEY, seal(text)?).map_err(|_| "auth.storage".into())
    }

    pub(crate) async fn delete() -> Result<(), String> {
        Storage::remove_item(LEGACY);
        Storage::remove_item(KEY);
        Ok(())
    }
}

#[cfg(windows)]
use windows as platform;

#[cfg(not(windows))]
mod keyring {
    use super::{KEY, LEGACY, Storage};
    use nsh_secure_storage::{SecureStorage, SecureStorageOptions};

    const APP: &str = "io.github.lginc.xboxlibrary";

    pub(super) fn options() -> SecureStorageOptions {
        let mut options = SecureStorageOptions::default();
        options.platform.linux.account_name = APP.into();
        options.platform.linux.app_id = Some(APP.into());
        options.platform.macos.apple.account_name = APP.into();
        // Development and ad-hoc macOS builds have no keychain access group entitlement.
        options.platform.macos.uses_data_protection_keychain = false;
        options.platform.ios.apple.account_name = APP.into();
        options.platform.android.storage_namespace = Some(APP.into());
        options
    }

    fn store() -> SecureStorage {
        thread_local! {
            static STORE: SecureStorage = SecureStorage::new(options());
        }
        STORE.with(|store| *store)
    }

    pub(crate) async fn read() -> Result<Option<String>, String> {
        Storage::remove_item(LEGACY);
        let Some(id) = Storage::get_item(KEY) else {
            return Ok(None);
        };
        let value = store()
            .read(&id, &Default::default())
            .await
            .map_err(|_| "auth.storage")?;
        if value.is_none() && Storage::get_item(KEY).as_ref() == Some(&id) {
            Storage::remove_item(KEY);
        }
        Ok(value.map(|s| s.to_string()))
    }

    pub(crate) async fn write(text: &str, generation: u64) -> Result<(), String> {
        Storage::remove_item(LEGACY);
        // Separate NSH profiles and test runs must never share a credential.
        let existing = Storage::get_item(KEY);
        let id = match &existing {
            Some(id) => id.clone(),
            None => super::nonce()?,
        };
        let previous = if existing.is_some() {
            store()
                .read(&id, &Default::default())
                .await
                .map_err(|_| "auth.storage")?
        } else {
            None
        };
        crate::sync::check_login(generation)?;
        store()
            .write(&id, Some(text), &Default::default())
            .await
            .map_err(|_| "auth.storage")?;
        if let Err(reason) = crate::sync::check_login(generation) {
            match previous {
                Some(previous) => {
                    store()
                        .write(&id, Some(&previous), &Default::default())
                        .await
                }
                None => store().delete(&id, &Default::default()).await,
            }
            .map_err(|_| "auth.storage")?;
            return Err(reason);
        }
        if existing.is_none() && Storage::set_item(KEY, &id).is_err() {
            store()
                .delete(&id, &Default::default())
                .await
                .map_err(|_| "auth.storage")?;
            return Err("auth.storage".into());
        }
        Ok(())
    }

    pub(crate) async fn delete() -> Result<(), String> {
        Storage::remove_item(LEGACY);
        if let Some(id) = Storage::get_item(KEY) {
            store()
                .delete(&id, &Default::default())
                .await
                .map_err(|_| "auth.storage")?;
            Storage::remove_item(KEY);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
use keyring as platform;

#[cfg(test)]
#[path = "../tests/unit/vault.rs"]
mod tests;
