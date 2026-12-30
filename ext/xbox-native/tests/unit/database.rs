use super::*;

fn memory() -> Database {
    Database::builder()
        .create_with_backend(redb::backends::InMemoryBackend::new())
        .unwrap()
}

#[test]
fn stores_categories_notes_and_order_prices_separately_from_the_portable_backup() {
    let data = crate::model::open(json!({
        "games": [{"id":"p:9PP5G1F0C2B6", "name":"Halo", "genres":["Shooter"]}],
        "marks": {"p:9PP5G1F0C2B6":{"note":"keep me"}},
        "orders": [{"orderDate":"2024-01-03", "orderState":"Purchased", "totalAmount":12.5,
            "currencyCode":"USD", "orderLineItems":[{"productId":"9PP5G1F0C2B6", "title":"Halo", "quantity":2, "unitPrice":6.25}]}],
    })).unwrap();
    let db = memory();
    save(&db, None, &data, false).unwrap();
    let stored = crate::model::open(load(&db).unwrap().unwrap()).unwrap();
    assert_eq!(stored["games"][0]["genres"], json!(["Shooter"]));
    assert_eq!(stored["marks"]["p:9PP5G1F0C2B6"]["note"], "keep me");
    assert_eq!(stored["orders"][0]["totalAmount"], 12.5);
    assert_eq!(stored["orders"][0]["currencyCode"], "USD");
    assert_eq!(stored["orders"][0]["orderLineItems"][0]["unitPrice"], 6.25);
    assert_eq!(stored["orders"][0]["orderLineItems"][0]["quantity"], 2);
    let backup: Value = serde_json::from_str(&crate::backup::create(&stored)).unwrap();
    assert!(backup["data"].get("orders").is_none());
}

#[test]
fn updates_replace_remove_and_reorder_records_without_losing_other_sections() {
    let db = memory();
    assert!(load(&db).unwrap().is_none());
    let mut before = crate::model::open(json!({})).unwrap();
    before["games"] = json!([{"id":"g1","name":"First"},{"id":"g2","name":"Second"}]);
    before["orders"] = json!([{"orderDate":10},{"orderDate":10}]);
    before["marks"] = json!({"g1":{"note":"retained"}, "g2":{"note":"delete"}});
    let defaults = crate::model::open(json!({})).unwrap();
    save(&db, Some(&defaults), &before, false).unwrap();
    assert_eq!(load(&db).unwrap(), Some(before.clone()));
    let mut after = before.clone();
    after["games"] = json!([{"id":"g2","name":"Updated"}]);
    after["orders"] = json!([{"orderDate":10}]);
    after["marks"].as_object_mut().unwrap().remove("g2");
    after["settings"]["daily"] = json!(3);
    save(&db, Some(&before), &after, false).unwrap();
    assert_eq!(load(&db).unwrap(), Some(after.clone()));
    let replacement = crate::model::open(json!({})).unwrap();
    save(&db, None, &replacement, true).unwrap();
    assert_eq!(load(&db).unwrap(), Some(replacement));
}

#[test]
fn failed_write_rolls_back_all_changes() {
    let db = memory();
    let before = crate::model::open(json!({"games":[{"id":"g","name":"Old"}]})).unwrap();
    save(&db, None, &before, false).unwrap();
    let mut invalid = before.clone();
    invalid["games"][0]["name"] = json!("New");
    invalid["marks"] = json!("not a map");
    assert!(save(&db, Some(&before), &invalid, false).is_err());
    assert_eq!(load(&db).unwrap(), Some(before));
}

#[test]
fn sync_pages_survive_reopen_and_are_removed_with_a_committed_sync() {
    use futures_util::FutureExt;

    let dir = std::env::temp_dir().join(format!("xbox-sync-{}", getrandom::u64().unwrap()));
    let store = || Store {
        db: Arc::new(open(&dir).unwrap()),
        fixture: true,
    };
    let resume = |store: &Store, lease| SyncResume {
        store: store.clone(),
        lease,
    };
    let before = crate::model::open(json!({})).unwrap();
    let page = json!({"continuationToken":"page-two", "items":[{"productId":"GAME"}]});
    {
        let store = store();
        save(&store.db, None, &before, false).unwrap();
        start_sync(&store.db, "456".into(), 1, 2).unwrap();
        resume(&store, 2)
            .put("collections/0", page.clone())
            .now_or_never()
            .unwrap()
            .unwrap();
    }
    {
        let store = store();
        start_sync(&store.db, "456".into(), 2, 3).unwrap();
        let previous = resume(&store, 2);
        let current = resume(&store, 3);
        previous
            .put("collections/0", Value::Null)
            .now_or_never()
            .unwrap()
            .unwrap();
        let read = || {
            current
                .get("collections/0")
                .now_or_never()
                .unwrap()
                .unwrap()
        };
        assert_eq!(read(), Some(page));
        let mut next = before.clone();
        next["sync"]["libAt"] = json!(100);
        let pending = prepare(&store.db, Some(&before), &next, false).unwrap();
        drop(pending);
        assert!(read().is_some());
        save(&store.db, Some(&before), &next, false).unwrap();
        assert_eq!(read(), None);
    }
    std::fs::remove_file(dir.join("library.redb")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn sync_checkpoints_are_scoped_to_one_account_and_expire() {
    let db = memory();
    let seed_page = || {
        let tx = db.begin_write().unwrap();
        tx.open_table(SYNC_PAGES)
            .unwrap()
            .insert("catalog/A", b"{}".as_slice())
            .unwrap();
        tx.commit().unwrap();
    };
    let has_page = || {
        db.begin_read()
            .unwrap()
            .open_table(SYNC_PAGES)
            .unwrap()
            .get("catalog/A")
            .unwrap()
            .is_some()
    };
    start_sync(&db, "456".into(), 1, 2).unwrap();
    seed_page();
    start_sync(&db, "789".into(), 2, 3).unwrap();
    assert!(!has_page());
    seed_page();
    start_sync(&db, "789".into(), 2 + SYNC_MAX_AGE, 4).unwrap();
    assert!(!has_page());
}

#[test]
fn library_survives_reopen_and_can_exceed_old_storage_quota() {
    let dir = std::env::temp_dir().join(format!("xbox-library-{}", getrandom::u64().unwrap()));
    let mut data = crate::model::open(json!({})).unwrap();
    data["marks"]["g"] = json!({"note":"x".repeat(6 * 1024 * 1024)});
    let order: Value = serde_json::from_str(
        r#"{
        "orderDate":"2024-06-08", "currencyCode":"HKD", "totalAmount":12.340000000000000001,
        "payments":[{"currency":"HKD","amount":"2.34","paymentInstrumentId":"private-id"},
                    {"amount":10,"accountNumber":"private-account"},{"card":"private-card"}],
        "orderLineItems":[{"productId":"9PP5G1F0C2B6","title":"Game","paidAmount":"12.34",
            "payments":[{"paymentAmount":"12.34","billingAddress":"private-address"}]}]
    }"#,
    )
    .unwrap();
    data["orders"] = json!([crate::backcompat::order_summary(&order).unwrap()]);
    let price = json!({"currency":"CNY","rates":{"HKD":{"rate":1.1,"date":"2024-06-07"}},
        "totalMinor":1122,"lines":[1122]});
    {
        let db = open(&dir).unwrap();
        save(&db, None, &data, false).unwrap();
        let orders = [Arc::new(data["orders"][0].clone())];
        let patch = crate::exchange::price_patch(&orders, "CNY", [(0, price.clone())]).unwrap();
        apply(&db, &patch).unwrap();
        data["orders"][0]["localPrice"] = price;
        let tx = db.begin_write().unwrap();
        let mut table = tx.open_table(MEDIA).unwrap();
        table
            .insert(("GAME", "zh-CN"), "中文介绍".as_bytes())
            .unwrap();
        table
            .insert(("GAME", "en-US"), "English".as_bytes())
            .unwrap();
        drop(table);
        tx.commit().unwrap();
    }
    {
        let db = open(&dir).unwrap();
        let stored = crate::model::open(load(&db).unwrap().unwrap()).unwrap();
        let purchase = &stored["orders"][0];
        assert_eq!(purchase["totalAmount"].to_string(), "12.340000000000000001");
        assert_eq!(
            purchase["payments"],
            json!([{"currencyCode":"HKD","amount":"2.34"},{"amount":10}])
        );
        assert_eq!(
            purchase["orderLineItems"][0]["payments"],
            json!([{"paymentAmount":"12.34"}])
        );
        assert!(!purchase.to_string().contains("private-"));
        assert_eq!(stored, data);
        let table = db.begin_read().unwrap().open_table(MEDIA).unwrap();
        for (locale, text) in [("zh-CN", "中文介绍"), ("en-US", "English")] {
            assert_eq!(
                table.get(("GAME", locale)).unwrap().unwrap().value(),
                text.as_bytes()
            );
        }
    }
    std::fs::remove_file(dir.join("library.redb")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn an_unreadable_database_is_not_replaced_by_an_empty_library() -> Result<()> {
    let dir = std::env::temp_dir().join(format!("xbox-library-{}", getrandom::u64().unwrap()));
    std::fs::create_dir(&dir)?;
    let file = dir.join("library.redb");
    std::fs::write(&file, b"invalid database")?;
    assert!(open(&dir).is_err());
    assert_eq!(std::fs::read(&file)?, b"invalid database");
    std::fs::remove_file(file)?;
    std::fs::remove_dir(dir)?;
    Ok(())
}

#[test]
fn recovery_requires_exclusive_access_and_preserves_the_original() -> Result<()> {
    let dir = std::env::temp_dir().join(format!("xbox-recovery-{}", getrandom::u64().unwrap()));
    let file = dir.join("library.redb");
    let db = open(&dir)?;
    let data = crate::model::open(json!({"games":[{"id":"a", "name":"Recovered"}]}))?;
    assert!(install_recovery(&dir, &data).is_err());
    drop(db);
    std::fs::write(&file, b"unreadable")?;
    let recovered = install_recovery(&dir, &data)?;
    assert_eq!(load(&recovered)?.unwrap()["games"], data["games"]);
    let original = std::fs::read_dir(&dir)?
        .filter_map(|entry| entry.ok())
        .find(|entry| entry.path().is_dir())
        .unwrap()
        .path()
        .join("original.redb");
    assert_eq!(std::fs::read(original)?, b"unreadable");
    drop(recovered);
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn failed_sign_out_rolls_back_the_replacement_and_keeps_media() {
    use futures_util::FutureExt;

    let dir = std::env::temp_dir().join(format!("xbox-library-{}", getrandom::u64().unwrap()));
    let store = Store {
        db: Arc::new(open(&dir).unwrap()),
        fixture: true,
    };
    let before = crate::model::open(json!({"games":[{"id":"g","name":"Old"}]})).unwrap();
    save(&store.db, None, &before, false).unwrap();
    let tx = store.db.begin_write().unwrap();
    tx.open_table(MEDIA)
        .unwrap()
        .insert(("GAME", "en-US"), b"keep".as_slice())
        .unwrap();
    tx.commit().unwrap();
    let next = crate::model::open(json!({})).unwrap();
    let result = store
        .replace(next, async {
            assert_eq!(load(&store.db).unwrap().as_ref(), Some(&before));
            Err("auth.storage".into())
        })
        .now_or_never()
        .unwrap();
    assert_eq!(result.unwrap_err(), "auth.storage");
    drop(store);
    {
        let db = open(&dir).unwrap();
        assert_eq!(load(&db).unwrap(), Some(before));
        let media = db.begin_read().unwrap().open_table(MEDIA).unwrap();
        assert_eq!(
            media.get(("GAME", "en-US")).unwrap().unwrap().value(),
            b"keep"
        );
    }
    std::fs::remove_file(dir.join("library.redb")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn media_expiration_uses_views_not_background_refreshes() -> Result<()> {
    use futures_util::FutureExt;

    let store = Store {
        db: Arc::new(memory()),
        fixture: true,
    };
    let db = &store.db;
    let day = 86_400_000;
    let entry = |locale: &str, saved| {
        (
            "GAME".to_owned(),
            locale.to_owned(),
            serde_json::to_vec(&json!([saved, {}, 2])).unwrap(),
        )
    };
    store
        .cache(vec![entry("zh-CN", day), entry("en-US", day)], day)
        .now_or_never()
        .unwrap()?;
    let view = |locale: &str, now| {
        store
            .media("GAME".into(), locale.into(), now)
            .now_or_never()
            .unwrap()
            .unwrap()
    };
    assert!(view("zh-CN", Some(3 * day)).is_some());
    store
        .cache(vec![entry("en-US", 29 * day)], 29 * day)
        .now_or_never()
        .unwrap()?;
    prune_media(db, 31 * day)?;
    assert!(view("en-US", None).is_some());
    prune_media(db, 32 * day)?;
    assert!(view("en-US", None).is_none());
    assert!(view("zh-CN", None).is_some());
    prune_media(db, 34 * day)?;
    assert_eq!(media_size(db)?, 0);
    Ok(())
}

#[test]
fn legacy_media_expires_by_save_time_and_manual_cleanup_keeps_user_data() -> Result<()> {
    use futures_util::FutureExt;

    let store = Store {
        db: Arc::new(memory()),
        fixture: true,
    };
    let db = &store.db;
    let data = crate::model::open(json!({
        "games":[{"id":"g","name":"Game"}],"marks":{"g":{"note":"keep"}},
        "settings":{"online":false}
    }))?;
    save(db, None, &data, false)?;
    let tx = db.begin_write()?;
    {
        let mut media = tx.open_table(MEDIA)?;
        media.insert(("old", "en-US"), b"[1,{}]".as_slice())?;
        media.insert(("recent", "en-US"), b"[3,{},2]".as_slice())?;
    }
    tx.commit()?;
    prune_media(db, MEDIA_RETENTION + 2)?;
    let table = db.begin_read()?.open_table(MEDIA)?;
    assert!(table.get(("old", "en-US"))?.is_none());
    assert!(table.get(("recent", "en-US"))?.is_some());
    assert!(media_size(db)? > 0);
    store.clear_cache().now_or_never().unwrap()?;
    assert_eq!(media_size(db)?, 0);
    assert_eq!(load(db)?, Some(data));
    Ok(())
}

#[test]
fn catalog_survives_reopening_without_storage_and_is_removed_with_cache_only() -> Result<()> {
    use futures_util::FutureExt;

    let dir = std::env::temp_dir().join(format!("xbox-catalog-{}", getrandom::u64().unwrap()));
    let store = || Store {
        db: Arc::new(open(&dir).unwrap()),
        fixture: true,
    };
    let key = crate::gamepass::CACHE_KEYS[0];
    let raw = json!({"games":[],"partial":false,"checkedAt":42}).to_string();
    {
        let store = store();
        store
            .write_catalog(key, raw.clone(), true)
            .now_or_never()
            .unwrap()?;
        assert!(load(&store.db)?.is_none());
    }
    {
        let store = store();
        store
            .write_catalog(key, "stale".into(), true)
            .now_or_never()
            .unwrap()?;
        assert_eq!(
            store.catalog::<Value>(key).now_or_never().unwrap().unwrap()["checkedAt"],
            42
        );
        assert_eq!(
            store.cache_size().now_or_never().unwrap()?,
            raw.len() as u64
        );
        store.clear_cache().now_or_never().unwrap()?;
        assert_eq!(store.cache_size().now_or_never().unwrap()?, 0);
    }
    assert!(
        store()
            .catalog::<Value>(key)
            .now_or_never()
            .unwrap()
            .is_none()
    );
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn replacement_can_clear_cached_media() {
    let db = memory();
    let data = crate::model::open(json!({})).unwrap();
    save(&db, None, &data, false).unwrap();
    let tx = db.begin_write().unwrap();
    {
        let mut media = tx.open_table(MEDIA).unwrap();
        media
            .insert(("GAME", "en-US"), b"media".as_slice())
            .unwrap();
    }
    tx.commit().unwrap();
    save(&db, None, &data, true).unwrap();
    let read = db.begin_read().unwrap();
    assert!(matches!(
        read.open_table(MEDIA),
        Err(TableError::TableDoesNotExist(_))
    ));
}

#[test]
fn incremental_writes_keep_other_rows_orders_and_local_metadata() {
    let db = memory();
    let mut data = crate::model::open(json!({
        "games":[{"id":"a","name":"A"},{"id":"b","name":"B"}],
        "marks":{"a":{"note":"keep"}},"mc":{"b":{"status":"ok","user":9}},
        "hltb":{"a":{"manual":true,"main":8}}, "overrides":{"b":"old"}
    }))
    .unwrap();
    data["orders"] = json!([{"orderDate": 1}]);
    save(&db, None, &data, false).unwrap();
    let mut changes = Patch::default();
    data["games"][1]["localized"]["zh-CN"]["name"] = json!("译名");
    data["mc"]["a"] = json!({"status":"ok","user":8});
    data["sync"]["fetchAt"] = json!(12);
    changes.translations.insert(1, data["games"][1].clone());
    changes
        .fields
        .insert(("mc", "a".into()), Some(data["mc"]["a"].clone()));
    changes.meta.insert("sync".into(), data["sync"].clone());
    for key in ["mc", "overrides"] {
        changes.fields.insert((key, "b".into()), None);
        data[key].as_object_mut().unwrap().remove("b");
    }
    apply(&db, &changes).unwrap();
    assert_eq!(load(&db).unwrap(), Some(data));
}

#[test]
fn missing_order_rolls_back_price_and_profile_changes() {
    let db = memory();
    let mut data = crate::model::open(json!({"games":[{"id":"a","name":"A"}]})).unwrap();
    data["_profiles"] = json!({"1":{"games":[]}, "2":{"games":[{"name":"kept"}]}});
    data["orders"] = json!([{"orderDate":1},{"orderDate":1}]);
    save(&db, None, &data, false).unwrap();
    let updated = json!({"orderDate":1,"localPrice":{"totalMinor":42}});
    let mut patch = Patch {
        orders: vec![(1, updated.clone()), (2, updated.clone())],
        delete_profile: Some("1".into()),
        ..Default::default()
    };
    assert!(apply(&db, &patch).is_err());
    assert_eq!(load(&db).unwrap().as_ref(), Some(&data));
    patch.orders.pop();
    apply(&db, &patch).unwrap();
    data["orders"][1] = updated;
    data["_profiles"].as_object_mut().unwrap().remove("1");
    assert_eq!(load(&db).unwrap(), Some(data));
}

#[test]
fn first_preference_seeds_the_empty_library_in_the_same_write() {
    let db = memory();
    let mut patch = Patch::default();
    patch.meta.insert("lang".into(), json!("en"));
    apply(&db, &patch).unwrap();
    assert_eq!(
        load(&db).unwrap().unwrap(),
        crate::model::open(json!({"lang":"en"})).unwrap()
    );
}
