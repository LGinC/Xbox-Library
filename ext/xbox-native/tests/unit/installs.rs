use super::*;
use serde_json::json;

#[test]
fn console_response_excludes_apps_and_rejects_failed_or_wrong_device_lists() {
    let mut data = json!({
        "status":{"errorCode":"OK"}, "deviceId":"X1",
        "result":[
            {"isGame":false,"name":"Other app"},
            {"isGame":true,"titleId":42,"oneStoreProductId":"c2dcvrmj9v45","sizeInBytes":4_300_000_000u64},
            {"isGame":true,"name":"Legacy","titleId":"73"}
        ]
    });
    let (games, partial) = installed(results(&data, Some("X1"), 3).unwrap()).unwrap();
    assert!(!partial);
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].product_id.as_deref(), Some("C2DCVRMJ9V45"));
    assert_eq!(games[0].bytes, Some(4_300_000_000.0));
    assert_eq!(games[1].title_id.as_deref(), Some("73"));
    assert!(results(&data, Some("X2"), 3).is_err());
    data["status"]["errorCode"] = json!("RemoteManagementDisabled");
    assert_eq!(
        results(&data, Some("X1"), 3).unwrap_err(),
        "installs.remote"
    );
    assert!(!device_id("X1&deviceId=X2"));
}

#[test]
fn ignores_invalid_space_and_non_games_in_the_pc_catalog() {
    let (disks, partial) = drives(&[
        json!({"storageDeviceName":"Internal","totalSpaceBytes":500,"freeSpaceBytes":0}),
        json!({"totalSpaceBytes":100,"freeSpaceBytes":110}),
    ]);
    assert!(partial);
    assert_eq!(disks.len(), 1);
    assert_eq!(disks[0].name, "Internal");
    assert!(pc::valid_family(
        "16902PlaydeadAPS.PlaydeadsLIMBO_2m6wzp0cmt084"
    ));
    assert!(!pc::valid_family("Unsafe&value=OtherApp_2m6wzp0cmt084"));
    let data = json!({"Products":[
        {"ProductKind":"Application","ProductId":"9WZDNCRFJ3TJ"},
        {"ProductKind":"Game","ProductId":"9PNG83MDD6SH","LocalizedProperties":[{"ProductTitle":"LIMBO"}]}
    ]});
    assert_eq!(pc::product(&data).unwrap().name, "LIMBO");
}
