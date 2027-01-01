use super::*;

fn data() -> Value {
    json!({"mapping":{"0":["KeyK"]}, "mouse":{
        "mapTo":2, "sensitivityX":100, "sensitivityY":100, "deadzoneCounterweight":20
    }})
}

fn record(id: u64, name: &str) -> Value {
    json!({"id":id, "name":name, "data":data()})
}

#[test]
fn import_preserves_ids_and_does_not_replace_existing_presets() {
    let mut state = Value::Null;
    let records = json!({"2":record(2, "First"), "9":record(9, "Second")});
    change(&mut state, "import", records.clone()).unwrap();
    assert_eq!(state, json!({"nextId":10, "records":records}));
    let imported = state.clone();
    assert_eq!(
        change(&mut state, "import", json!({"1":record(1, "Other")})).unwrap(),
        imported
    );
    assert_eq!(state, imported);
}

#[test]
fn adding_renaming_and_deleting_never_reuses_an_id() {
    let mut state = Value::Null;
    change(&mut state, "import", json!({"2":record(2, "Old")})).unwrap();
    assert_eq!(
        change(&mut state, "add", json!({"name":"New", "data":data()})).unwrap(),
        3
    );
    assert_eq!(change(&mut state, "put", record(3, "Renamed")).unwrap(), 3);
    assert_eq!(state["records"]["3"]["name"], "Renamed");
    assert_eq!(change(&mut state, "delete", json!(3)).unwrap(), 3);
    assert_eq!(
        change(&mut state, "add", json!({"name":"Next", "data":data()})).unwrap(),
        4
    );
    assert!(state["records"].get("3").is_none());
    assert_eq!(state["records"]["4"], record(4, "Next"));
    assert_eq!(state["nextId"], 5);
}

#[test]
fn invalid_imports_and_edits_do_not_partially_modify_state() {
    let mut empty = Value::Null;
    let invalid_records = json!({"2":record(2, "Valid"), "3":record(4, "Mismatched")});
    assert!(change(&mut empty, "import", invalid_records).is_err());
    assert_eq!(empty, Value::Null);

    change(&mut empty, "import", json!({"2":record(2, "Existing")})).unwrap();
    let original = empty.clone();
    for (action, args) in [
        ("add", json!({"name":"", "data":data()})),
        ("add", json!({"id":3, "name":"Extra id", "data":data()})),
        ("put", record(3, "Unknown")),
        ("put", json!({"id":2, "name":"Broken", "data":null})),
        ("delete", json!(0)),
    ] {
        assert!(change(&mut empty, action, args).is_err());
        assert_eq!(empty, original);
    }
}

#[test]
fn presets_survive_reopening_and_portable_backup() {
    let mut presets = Value::Null;
    change(&mut presets, "import", json!({"2":record(2, "Saved")})).unwrap();
    let data =
        crate::model::open(json!({"games":[], "settings":{"streamPresets":presets}})).unwrap();
    assert_eq!(data["settings"]["streamPresets"], presets);
    assert_eq!(
        crate::model::open(data.clone()).unwrap()["settings"]["streamPresets"],
        presets
    );
    let backup = crate::backup::create(&data);
    let restored = crate::model::open(crate::backup::parse(&backup).unwrap()).unwrap();
    assert_eq!(restored["settings"]["streamPresets"], presets);
}
