use super::*;
use serde_json::json;

#[test]
fn order_summaries_keep_product_metadata_and_omit_sensitive_fields_after_reopening() {
    let order = json!({
        "orderId": "private-order",
        "paymentInstrument": "private-payment",
        "createdtime": "2025-01-01T12:00:00Z",
        "orderState": "Purchased",
        "orderLineItems": [{
            "productId": "baaaaaaaaaa1", "skuId": "0010", "availabilityId": "ABC123",
            "Title": "Deluxe edition", "productType": "Game", "quantity": 2,
            "description": "Edition with expansion", "billingState": "Charged",
            "fulfillmentState": "Fulfilled", "fulfillmentDate": "2025-01-01T12:00:00Z",
            "orderLineItemId": "private-line", "totalPrice": "private-price"
        }]
    });
    let mut summary = order_summary(&order).unwrap();
    let expected_date = crate::index::timestamp(&order["createdtime"]).unwrap();
    assert_eq!(summary["orderDate"], expected_date);
    let line = &summary["orderLineItems"][0];
    assert_eq!(line["productId"], "BAAAAAAAAAA1");
    assert_eq!(line["skuId"], "0010");
    assert_eq!(line["availabilityId"], "ABC123");
    assert_eq!(line["originalTitle"], "Deluxe edition");
    assert_eq!(line["productType"], "Game");
    assert_eq!(line["quantity"], 2);
    assert_eq!(line["description"], "Edition with expansion");
    assert_eq!(line["fulfillmentState"], "Fulfilled");
    assert_eq!(line["fulfillmentDate"], expected_date);
    assert!(!summary.to_string().contains("private-"));

    summary["orderLineItems"][0]["title"] = json!("Catalog name");
    let reopened = crate::model::open(json!({"orders": [summary.clone()]})).unwrap();
    assert_eq!(reopened["orders"][0], summary);
    assert_eq!(
        reopened["orders"][0]["orderLineItems"][0]["originalTitle"],
        "Deluxe edition"
    );
}

#[test]
fn order_summaries_preserve_financial_metadata_after_reopening() {
    let order = json!({
        "createdTime": "2025-01-01T12:00:00Z",
        "currencyCode": "usd",
        "totalAmount": "12.340000000000000001",
        "totalAmountBeforeTax": "10.000",
        "totalTaxAmount": 2.34,
        "totalPrice": 12.34,
        "amount": 0,
        "taxAmount": "0.00",
        "discountAmount": "-1.2500",
        "totalDiscountAmount": 1.25,
        "refundAmount": "0.00",
        "totalRefundAmount": "1.00",
        "orderId": "private-order",
        "accountNumber": "private-account",
        "billingAddress": {"street": "private-address"},
        "paymentInstrument": {"accountNumber": "private-payment"},
        "orderLineItems": [{
            "productId": "BAAAAAAAAAA1",
            "currencyCode": "hkd",
            "listPrice": "12.340000000000000001",
            "retailPrice": "10.000",
            "unitPrice": 3.5,
            "price": 0,
            "totalPrice": "3.50",
            "amount": "0.00",
            "totalAmount": 3.5,
            "totalAmountBeforeTax": 3,
            "taxAmount": "0.50",
            "discountAmount": "-1.2500",
            "refundAmount": "0.00",
            "isTaxIncluded": false,
            "taxType": "VAT",
            "payments": [{"accountNumber": "private-line-payment"}],
            "beneficiary": {"identityValue": "private-beneficiary"},
            "lineItemId": "private-line"
        }]
    });
    let summary = order_summary(&order).unwrap();
    assert_eq!(
        summary["orderDate"],
        crate::index::timestamp(&order["createdTime"]).unwrap()
    );
    assert_eq!(summary["currencyCode"], "USD");
    for key in [
        "totalAmount",
        "totalAmountBeforeTax",
        "totalTaxAmount",
        "totalPrice",
        "amount",
        "taxAmount",
        "discountAmount",
        "totalDiscountAmount",
        "refundAmount",
        "totalRefundAmount",
    ] {
        assert_eq!(summary[key], order[key], "{key}");
    }
    let line = &summary["orderLineItems"][0];
    let source_line = &order["orderLineItems"][0];
    assert_eq!(line["currencyCode"], "HKD");
    for key in [
        "listPrice",
        "retailPrice",
        "unitPrice",
        "price",
        "totalPrice",
        "amount",
        "totalAmount",
        "totalAmountBeforeTax",
        "taxAmount",
        "discountAmount",
        "refundAmount",
        "isTaxIncluded",
        "taxType",
    ] {
        assert_eq!(line[key], source_line[key], "{key}");
    }
    assert!(!summary.to_string().contains("private-"));
    let reopened = crate::model::open(json!({"orders": [summary.clone()]})).unwrap();
    assert_eq!(reopened["orders"][0], summary);
}

#[test]
fn order_summaries_ignore_malformed_financial_metadata() {
    let summary = order_summary(&json!({
        "currencyCode": "USD123",
        "totalAmount": {"value": 123, "accountNumber": "private-account"},
        "totalAmountBeforeTax": [123, "private-account"],
        "totalTaxAmount": false,
        "totalPrice": "NaN",
        "amount": "1e999",
        "taxAmount": "",
        "discountAmount": "---",
        "totalDiscountAmount": "Infinity",
        "refundAmount": "9".repeat(129),
        "totalRefundAmount": "private-refund",
        "orderLineItems": [{
            "productId": "BAAAAAAAAAA1",
            "currencyCode": "u$d",
            "listPrice": {"value": 10, "accountNumber": "private-account"},
            "retailPrice": [1, 2],
            "unitPrice": true,
            "price": "NaN",
            "totalPrice": "1e999",
            "amount": "",
            "totalAmount": "--1",
            "totalAmountBeforeTax": "Infinity",
            "taxAmount": "9".repeat(129),
            "discountAmount": "private-discount",
            "refundAmount": null,
            "isTaxIncluded": 0,
            "taxType": {"accountNumber": "private-account"}
        }]
    }))
    .unwrap();
    let order = summary.as_object().unwrap();
    for key in [
        "currencyCode",
        "totalAmount",
        "totalAmountBeforeTax",
        "totalTaxAmount",
        "totalPrice",
        "amount",
        "taxAmount",
        "discountAmount",
        "totalDiscountAmount",
        "refundAmount",
        "totalRefundAmount",
    ] {
        assert!(!order.contains_key(key), "{key}");
    }
    let line = summary["orderLineItems"][0].as_object().unwrap();
    for key in [
        "currencyCode",
        "listPrice",
        "retailPrice",
        "unitPrice",
        "price",
        "totalPrice",
        "amount",
        "totalAmount",
        "totalAmountBeforeTax",
        "taxAmount",
        "discountAmount",
        "refundAmount",
        "isTaxIncluded",
        "taxType",
    ] {
        assert!(!line.contains_key(key), "{key}");
    }
    assert!(!summary.to_string().contains("private-"));
}
#[test]
fn order_summaries_ignore_malformed_optional_metadata() {
    let summary = order_summary(&json!({"orderLineItems": [{
        "productId": "BAAAAAAAAAA1", "availabilityId": "../invalid", "quantity": -1,
        "productType": 1, "description": {}, "fulfillmentState": false,
        "fulfillmentDate": "invalid"
    }]}))
    .unwrap();
    let line = summary["orderLineItems"][0].as_object().unwrap();
    for key in [
        "availabilityId",
        "quantity",
        "productType",
        "description",
        "fulfillmentState",
        "fulfillmentDate",
    ] {
        assert!(!line.contains_key(key), "{key}");
    }
}

#[test]
fn orders_use_only_charged_game_lines_and_preserve_the_server_cursor() {
    let next = format!("{ORDERS}?continuationToken=a%2Bb%3D&count=20");
    let page = json!({"@nextLink":next, "items":[
        {"orderState":"Purchased","orderLineItems":[
            {"billingState":"Charged","productType":"Game","productId":"BAAAAAAAAAA1"},
            {"billingState":"Charged","productType":"game","productId":"baaaaaaaaaa2","skuId":"0010"},
            {"billingState":"Charged","productType":"Durable","productId":"BAAAAAAAAAA3"},
            {"billingState":"Charged","productType":"Application","productId":"BAAAAAAAAAA4"},
            {"billingState":"Charged","productId":"CFQ7TTC01234"},
            {"billingState":"Pending","productId":"BAAAAAAAAAA5"}
        ]},
        {"orderState":"Cancelled","orderLineItems":[{"billingState":"Charged","productId":"BAAAAAAAAAA6"}]},
        {"orderState":"Refunded","orderLineItems":[
            {"billingState":"Refunded","productId":"BAAAAAAAAAA7"},
            {"billingState":"Charged","productId":"BAAAAAAAAAA8"}
        ]}
    ]});
    let mut candidates = BTreeMap::new();
    assert_eq!(order_candidates(&page, &mut candidates), Ok(Some(next)));
    order_candidates(&page, &mut candidates).unwrap();
    assert_eq!(
        candidates["BAAAAAAAAAA2"].skus,
        BTreeSet::from(["0010".to_owned()])
    );
    assert_eq!(
        candidates.keys().collect::<Vec<_>>(),
        [
            "BAAAAAAAAAA1",
            "BAAAAAAAAAA2",
            "BAAAAAAAAAA8",
            "CFQ7TTC01234"
        ]
    );
    assert_eq!(
        order_candidates(&json!({"items":[]}), &mut candidates),
        Ok(None)
    );
}

#[test]
fn orders_normalize_the_default_https_port_without_changing_the_cursor() {
    let query = "continuationToken=a%2Bb%3D&count=25";
    let page = json!({"items":[], "@nextLink":format!(
        "https://purchase.mp.microsoft.com:443/v7.0/users/me/orders?{query}"
    )});
    assert_eq!(
        order_candidates(&page, &mut BTreeMap::new()),
        Ok(Some(format!("{ORDERS}?{query}")))
    );
}

#[test]
fn incomplete_orders_or_unsafe_next_links_abort_the_sync() {
    for response in [
        json!({}),
        json!({"items":[{}]}),
        json!({"items":[{"orderState":"Purchased"}]}),
        json!({"items":[{"orderState":"Purchased","orderLineItems":[null]}]}),
        json!({"items":[{"orderState":"Purchased","orderLineItems":[{"billingState":"Charged","productId":"../invalid"}]}]}),
        json!({"items":[{"orderState":"Purchased","orderLineItems":[{"billingState":"Charged","productId":"BAAAAAAAAAA1","skuId":"../invalid"}]}]}),
        json!({"items":[],"@nextLink":false}),
        json!({"items":[],"@nextLink":"https://purchase.mp.microsoft.com:8443/v7.0/users/me/orders?next=1"}),
        json!({"items":[],"@nextLink":"https://purchase.mp.microsoft.com:443@other.example/v7.0/users/me/orders?next=1"}),
        json!({"items":[],"@nextLink":"https://purchase.mp.microsoft.com:443/v7.0/users/me/orders?next=1#fragment"}),
        json!({"items":[],"@nextLink":"https://purchase.mp.microsoft.com.example.com/v7.0/users/me/orders?next=1"}),
        json!({"items":[],"@nextLink":format!("{ORDERS}/other?next=1")}),
        json!({"items":[],"@nextLink":format!("{ORDERS}?next=a\r\nb")}),
    ] {
        assert_eq!(
            order_candidates(&response, &mut BTreeMap::new()).unwrap_err(),
            "sync.incomplete"
        );
    }
}

#[test]
fn history_uses_only_backward_compatible_product_ids() {
    let history = json!({"titles": [
        {"devices": ["Xbox360", "XboxOne"], "detail": {"availabilities": [
            {"ProductId": "baaaaaaaaaa1"}, {"ProductId": "BAAAAAAAAAA1"},
            {"ProductId": "BAAAAAAAAAA2"}
        ]}},
        {"devices": ["Xbox360"], "detail": {}},
        {"devices": ["Xbox360"], "detail": {"availabilities": [{"ProductId": "BAAAAAAAAAA4"}]}},
        {"devices": ["XboxOne"], "detail": {"availabilities": [{"ProductId": "BAAAAAAAAAA3"}]}}
    ]});
    let mut candidates = BTreeMap::new();
    assert_eq!(history_candidates(&history, &mut candidates), Ok(4));
    assert_eq!(
        candidates.keys().collect::<Vec<_>>(),
        ["BAAAAAAAAAA1", "BAAAAAAAAAA2"]
    );
    assert!(history_candidates(&json!({}), &mut candidates).is_err());
    assert!(history_candidates(&json!({"titles": [{}]}), &mut candidates).is_err());
    assert!(
        history_candidates(
            &json!({"titles": [{"devices": ["Xbox360", "XboxOne"]}]}),
            &mut candidates
        )
        .is_err()
    );
}

#[test]
fn history_rejects_incomplete_backward_compatible_availabilities() {
    let mut candidates = BTreeMap::new();
    for availabilities in [json!([]), json!([{}]), json!([null])] {
        let history = json!({"titles":[{
            "devices":["Xbox360", "XboxOne", "XboxSeries"],
            "detail":{"availabilities":availabilities}
        }]});
        assert_eq!(
            history_candidates(&history, &mut candidates).unwrap_err(),
            "sync.incomplete"
        );
    }
    let old_only = json!({"titles":[{"devices":["Xbox360"],"detail":{"availabilities":[]}}]});
    assert_eq!(history_candidates(&old_only, &mut candidates), Ok(1));
    assert!(candidates.is_empty());
}

#[test]
fn history_deduplicates_product_ids_across_pages() {
    let mut candidates = BTreeMap::new();
    for id in ["baaaaaaaaaa1", "BAAAAAAAAAA1"] {
        let page = json!({"titles":[{
            "devices":["Xbox360", "XboxOne", "XboxSeries"],
            "detail":{"availabilities":[{"ProductId":id}]}
        }]});
        assert_eq!(history_candidates(&page, &mut candidates), Ok(1));
    }
    assert_eq!(candidates.keys().collect::<Vec<_>>(), ["BAAAAAAAAAA1"]);
}

#[test]
fn history_checks_paging_tokens() {
    assert_eq!(continuation(&json!({})).unwrap(), None);
    assert_eq!(
        continuation(&json!({"continuationToken":"next"})).unwrap(),
        Some("next")
    );
    assert_eq!(
        continuation(&json!({"pagingInfo":{"continuationToken":"next"}})).unwrap(),
        Some("next")
    );
    assert!(continuation(&json!({"continuationToken": true})).is_err());
    assert!(continuation(&json!({"pagingInfo": []})).is_err());
    assert!(continuation(&json!({"pagingInfo":{"totalItems":"5000"}})).is_err());
    assert!(continuation(&json!({"pagingInfo":{"totalItems":-1}})).is_err());
    assert_eq!(
        continuation(&json!({"pagingInfo":{"totalItems":5000}})).unwrap(),
        None
    );
    assert_eq!(
        continuation(
            &json!({"continuationToken":"next","pagingInfo":{"continuationToken":"next"}})
        )
        .unwrap(),
        Some("next")
    );
    assert!(
        continuation(&json!({"continuationToken":"a","pagingInfo":{"continuationToken":"b"}}))
            .is_err()
    );
}

#[test]
fn history_rejects_truncated_and_repeated_pages() {
    let mut tokens = HashSet::new();
    assert_eq!(
        next_page(&json!({}), &mut tokens, PAGE_SIZE - 1, PAGE_SIZE - 1),
        Ok(None)
    );
    assert!(next_page(&json!({}), &mut tokens, PAGE_SIZE, PAGE_SIZE).is_err());
    assert!(next_page(&json!({"pagingInfo":{"totalItems":4}}), &mut tokens, 2, 3).is_err());
    assert_eq!(
        next_page(&json!({"pagingInfo":{"totalItems":3}}), &mut tokens, 2, 3),
        Ok(None)
    );
    let response = json!({"continuationToken":"next"});
    assert_eq!(
        next_page(&response, &mut tokens, PAGE_SIZE, PAGE_SIZE),
        Ok(Some("next".into()))
    );
    assert!(next_page(&response, &mut tokens, 1, PAGE_SIZE + 1).is_err());
    let mut tokens = (0..100).map(|number| number.to_string()).collect();
    assert!(next_page(&response, &mut tokens, 1, 1).is_err());
}

#[test]
fn ownership_requires_install_without_a_purchase_offer() {
    let product_owned = |response: &Value| super::product_owned(response, None);
    let offers = |product: Value, sku: Value| {
        json!({"productActions": [{
            "productActions": product, "skuActionsBySkuId": {"0001": sku}
        }]})
    };
    let install = json!([{"actionType":"Install"}]);
    assert!(product_owned(&offers(install.clone(), json!([]))).unwrap());
    assert!(!product_owned(&offers(install.clone(), json!([{"actionType":"BuyToOwn"}]))).unwrap());
    assert!(
        !product_owned(&offers(
            install,
            json!([{"actionType":"NotSoldSeparately"}])
        ))
        .unwrap()
    );
    assert!(!product_owned(&offers(json!([{"actionType":"BuyToOwn"}]), json!([]))).unwrap());
    assert!(product_owned(&json!({"productActions": []})).is_err());
    assert!(product_owned(&json!({"productActions": [{}]})).is_err());
    assert!(product_owned(&offers(json!([{}]), json!([]))).is_err());
    assert!(
        product_owned(&json!({"productActions":[{
            "productActions":[{"actionType":"Install"}], "skuActionsBySkuId":{"0001":null}
        }]}))
        .is_err()
    );
    assert!(
        !product_owned(&json!({"productActions":[{
            "productActions":[{"actionType":"BuyToOwn"}],
            "skuActionsBySkuId":{"0001":[{"actionType":"Install"}]}
        }]}))
        .unwrap()
    );
}

#[test]
fn ownership_uses_only_the_ordered_sku_actions() {
    let response = json!({"productActions":[{
        "productActions": [],
        "skuActionsBySkuId": {
            "000A": [{"actionType":"Install"}],
            "000B": [{"actionType":"BuyToOwn"}],
            "000C": [{"actionType":"NotSoldSeparately"}],
            "000D": []
        }
    }]});
    assert_eq!(product_owned(&response, Some("000A")), Ok(true));
    assert_eq!(product_owned(&response, Some("000a")), Ok(true));
    assert_eq!(product_owned(&response, Some("000B")), Ok(false));
    assert_eq!(product_owned(&response, Some("000C")), Ok(false));
    assert_eq!(product_owned(&response, Some("000D")), Ok(false));
    assert_eq!(product_owned(&response, Some("000E")), Ok(false));
}

#[test]
fn product_actions_apply_to_the_ordered_sku() {
    let install = json!({"productActions":[{
        "productActions": [{"actionType":"Install"}],
        "skuActionsBySkuId": {
            "000A": [{"actionType":"BuyToOwn"}],
            "000B": [{"actionType":"NotSoldSeparately"}],
            "000C": []
        }
    }]});
    assert_eq!(product_owned(&install, Some("000A")), Ok(false));
    assert_eq!(product_owned(&install, Some("000B")), Ok(false));
    assert_eq!(product_owned(&install, Some("000C")), Ok(true));

    for blocked in ["BuyToOwn", "NotSoldSeparately"] {
        let response = json!({"productActions":[{
            "productActions": [{"actionType":blocked}],
            "skuActionsBySkuId": {"000A":[{"actionType":"Install"}]}
        }]});
        assert_eq!(product_owned(&response, Some("000A")), Ok(false));
    }
}

#[test]
fn malformed_ordered_sku_actions_abort_the_sync() {
    for actions in [
        json!(null),
        json!({}),
        json!([null]),
        json!([{}]),
        json!([{"actionType":12}]),
    ] {
        let response = json!({"productActions":[{
            "productActions": [{"actionType":"Install"}],
            "skuActionsBySkuId": {"000A":actions,"000B":[{"actionType":"Install"}]}
        }]});
        assert_eq!(
            product_owned(&response, Some("000A")),
            Err("sync.incomplete".into())
        );
        assert_eq!(product_owned(&response, Some("000B")), Ok(true));
    }
}
