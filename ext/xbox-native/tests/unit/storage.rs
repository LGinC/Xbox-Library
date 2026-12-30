use super::*;
use serde_json::json;

#[test]
fn storage_requires_a_real_drive_and_integer_bytes_and_keeps_good_records() {
    let device = console(&json!({
        "id":"X1", "storageDevices":[
            {"storageDeviceId":"a", "totalSpaceBytes":500, "freeSpaceBytes":0},
            {"storageDeviceId":"b", "totalSpaceBytes":200, "freeSpaceBytes":200.5},
            {"storageDeviceId":"c", "totalSpaceBytes":9007199254740992_u64, "freeSpaceBytes":4}
        ]
    }))
    .unwrap();
    assert!(device.storage_partial);
    assert_eq!(device.drives.len(), 1);
    let (games, partial) = installed(&[
        json!({"isGame":true, "name":"A", "storageDeviceId":"A", "instanceId":"XYZ", "sizeInBytes":42.0,
            "lastActiveTime":"2024-01-01T00:00:00Z"}),
        json!({"isGame":true, "name":"B", "sizeInBytes":4.5, "lastActiveTime":"0001-01-01T00:00:00Z"}),
        json!({"isGame":true}),
    ]).unwrap();
    assert!(partial);
    assert_eq!(games[0].drive_id, device.drives[0].id);
    assert_eq!(games[0].drive_id.as_deref(), Some("A"));
    assert_eq!(games[0].bytes, Some(42.0));
    assert_eq!(games[0].instance_id.as_deref(), Some("XYZ"));
    assert_eq!(games[0].last_active, Some(1704067200000));
    assert!(games[1].drive_id.is_none());
    assert!(games[1].bytes.is_none());
    assert!(games[1].last_active.is_none());
    assert!(installed(&[json!({"name":"Missing game flag"})]).is_err());
}

#[test]
fn snapshot_preserves_drives_but_propagates_auth_failures() {
    let storage = drives(&[json!({"totalSpaceBytes":500,"freeSpaceBytes":200})]);
    let report = snapshot(Err("installs.remote".into()), storage).unwrap();
    assert_eq!(report.error.as_deref(), Some("installs.remote"));
    assert_eq!(report.drives[0].free, 200.0);
    for error in [CANCELLED, "HTTP 401"] {
        assert_eq!(
            snapshot(Err(error.into()), (Vec::new(), false))
                .err()
                .as_deref(),
            Some(error)
        );
    }
}
