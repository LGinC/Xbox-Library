use std::{fs, io, path::Path};

use nsh_core::image::{DEFAULT_DISK_CACHE_SIZE, DiskCache};

fn directory(dir: &Path) -> io::Result<bool> {
    let metadata = match fs::symlink_metadata(dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let invalid = metadata.file_type().is_symlink() || !metadata.is_dir();
    #[cfg(windows)]
    let invalid = {
        use std::os::windows::fs::MetadataExt;
        invalid || metadata.file_attributes() & 0x400 != 0
    };
    if invalid {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid image cache directory",
        ));
    }
    Ok(true)
}

pub(crate) fn size(dir: &Path) -> io::Result<u64> {
    if !directory(dir)? {
        return Ok(0);
    }
    fs::read_dir(dir)?.try_fold(0_u64, |sum, entry| {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            sum.checked_add(entry.metadata()?.len())
                .ok_or_else(|| io::Error::other("image cache size overflow"))
        } else {
            Ok(sum)
        }
    })
}

pub(crate) fn clear(dir: &Path) -> io::Result<()> {
    if !directory(dir)? {
        return Ok(());
    }
    let cache = DiskCache::open(dir, DEFAULT_DISK_CACHE_SIZE)
        .ok_or_else(|| io::Error::other("image cache unavailable"))?;
    cache.clear();
    if fs::read_dir(dir)?.next().transpose()?.is_some() {
        return Err(io::Error::other("some image cache entries remain"));
    }
    Ok(())
}

#[cfg(test)]
#[path = "../tests/unit/image_cache.rs"]
mod tests;
