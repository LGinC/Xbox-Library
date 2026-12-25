use super::*;

fn temporary() -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("xbox-image-cache-{}", getrandom::u64().unwrap()));
    fs::create_dir(&root).unwrap();
    root
}

#[test]
fn counts_and_clears_only_the_image_cache() {
    let root = temporary();
    let images = root.join("images");
    let library = root.join("library.redb");
    fs::write(&library, b"library").unwrap();
    assert_eq!(size(&images).unwrap(), 0);
    clear(&images).unwrap();
    fs::create_dir(&images).unwrap();
    fs::write(images.join("first"), b"1234").unwrap();
    fs::write(images.join("second"), b"567").unwrap();
    assert_eq!(size(&images).unwrap(), 7);
    clear(&images).unwrap();
    assert_eq!(size(&images).unwrap(), 0);
    assert_eq!(fs::read(&library).unwrap(), b"library");
    fs::remove_file(library).unwrap();
    fs::remove_dir(images).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn rejects_a_file_as_the_image_cache_directory() {
    let root = temporary();
    let images = root.join("images");
    fs::write(&images, b"library").unwrap();
    assert!(size(&images).is_err());
    assert!(clear(&images).is_err());
    assert_eq!(fs::read(&images).unwrap(), b"library");
    fs::remove_file(images).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn reports_entries_that_the_framework_cannot_remove() {
    let root = temporary();
    let images = root.join("images");
    let nested = images.join("nested");
    fs::create_dir(&images).unwrap();
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("keep"), b"keep").unwrap();
    assert_eq!(size(&images).unwrap(), 0);
    assert!(clear(&images).is_err());
    assert_eq!(fs::read(nested.join("keep")).unwrap(), b"keep");
    fs::remove_file(nested.join("keep")).unwrap();
    fs::remove_dir(nested).unwrap();
    fs::remove_dir(images).unwrap();
    fs::remove_dir(root).unwrap();
}

#[cfg(any(unix, windows))]
#[test]
fn rejects_a_linked_cache_directory() {
    let root = temporary();
    let library = root.join("library");
    let images = root.join("images");
    fs::create_dir(&library).unwrap();
    fs::write(library.join("record"), b"keep").unwrap();
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&library, &images);
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_dir(&library, &images);
    if linked.is_ok() {
        assert!(size(&images).is_err());
        assert!(clear(&images).is_err());
        #[cfg(unix)]
        fs::remove_file(&images).unwrap();
        #[cfg(windows)]
        fs::remove_dir(&images).unwrap();
    }
    assert_eq!(fs::read(library.join("record")).unwrap(), b"keep");
    fs::remove_file(library.join("record")).unwrap();
    fs::remove_dir(library).unwrap();
    fs::remove_dir(root).unwrap();
}
