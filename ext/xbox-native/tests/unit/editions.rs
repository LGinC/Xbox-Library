use super::*;
use serde_json::json;

const BASE: &str = "9NNX1VVR3KNQ";
const DELUXE: &str = "9P1HX37NMJLT";
const PREMIUM: &str = "9MTLKM2DJMZ2";
const DLC: &str = "9PF9WS5LKK8F";
const OTHER: &str = "9PNSZ7GMWCQZ";
const PACK: &str = "9MZ0SR207MG8";

#[test]
fn only_direct_validated_inclusions_can_qualify_as_an_upgrade() {
    let data = Products::from([
        (BASE.into(), json!({"productKind":"Game"})),
        (DLC.into(), json!({"productKind":"Durable"})),
        (OTHER.into(), json!({"productKind":"Durable"})),
        (DELUXE.into(), json!({"productKind":"Consumable"})),
    ]);
    let versions = [edition(
        PREMIUM.into(),
        &json!({"bundledProductIds":[BASE,DLC,DELUXE]}),
    )];
    let valid = edition(
        PACK.into(),
        &json!({"bundledProductIds":[DLC,DLC.to_lowercase()]}),
    );
    assert_eq!(valid.includes, [DLC]);
    assert!(pack(&valid, &versions, &data));
    for parts in [
        json!([BASE, DLC]),
        json!([DLC, OTHER]),
        json!([DLC, DELUXE]),
        json!([DLC, "../outside"]),
        json!([DLC, PACK]),
        json!([]),
        Value::Null,
    ] {
        let candidate = edition(
            PACK.into(),
            &json!({"title":"Premium Upgrade","bundledProductIds":parts}),
        );
        assert!(!pack(&candidate, &versions, &data));
    }
    let mut many = (0..=products::BATCH)
        .map(|i| format!("{i:012}"))
        .collect::<Vec<_>>();
    many.insert(0, DLC.into());
    let limited = edition(PACK.into(), &json!({"bundledProductIds":many}));
    assert_eq!(limited.includes.len(), products::BATCH);
    assert!(!limited.complete);
}

#[test]
fn permanent_licences_include_hidden_bases_and_dlc_but_not_orders_or_temporary_access() {
    let data = Products::from([
        (
            BASE.into(),
            json!({"productKind":"Game","availableOn":["XboxSeriesX"]}),
        ),
        (
            DELUXE.into(),
            json!({"productKind":"Game","preferredSkuId":"0010"}),
        ),
        (PREMIUM.into(), json!({"productKind":"Game"})),
        (DLC.into(), json!({"productKind":"Durable"})),
        (OTHER.into(), json!({"productKind":"Durable"})),
        (PACK.into(), json!({"productKind":"Game"})),
    ]);
    let mut raw = json!({
        "games":[{"id":"manual","productId":PREMIUM,"source":"manual","owned":true,"name":"Premium"},
            {"id":"t:1","productId":PACK,"source":"xbox","gamePass":true,"owned":false,"name":"Pack"}],
        "hidden":{"p:9P1HX37NMJLT":{"game":{"id":"p:9P1HX37NMJLT","name":"Deluxe","source":"xbox",
            "productId":DELUXE,"baseProductIds":[BASE],"owned":true,"devices":["XboxSeries"],"skuIds":["0010"]}}},
        "extras":[{"productId":DLC,"parentProductId":BASE,"name":"Pass","owned":true},
            {"productId":OTHER,"parentProductId":BASE,"name":"Expansion","subscription":"GamesWithGold","owned":false}],
        "orders":[{"orderState":"Refunded","orderLineItems":[{"productId":PREMIUM,"billingState":"Charged"}]},
            {"orderState":"Purchased","orderLineItems":[{"productId":PACK,"billingState":"Charged"}]}]
    });
    let index = |value| GameIndex::build(crate::model::open(value).unwrap());
    let unsynced = ownership(&index(raw.clone()), &data);
    assert_eq!(unsynced[PREMIUM], None);
    raw["sync"] = json!({"libAt":1});
    let result = ownership(&index(raw.clone()), &data);
    for id in [BASE, DELUXE, DLC] {
        assert_eq!(result[id], Some(true));
    }
    for id in [PREMIUM, PACK, OTHER] {
        assert_eq!(result[id], Some(false));
    }
    for (product, expected) in [(DELUXE, Some(true)), (BASE, None)] {
        raw["hidden"]["p:9P1HX37NMJLT"]["game"]["skuIds"] = json!([format!("{product}/0010")]);
        assert_eq!(ownership(&index(raw.clone()), &data)[DELUXE], expected);
    }
    let hidden = &mut raw["hidden"]["p:9P1HX37NMJLT"]["game"];
    hidden["devices"] = json!(["PC"]);
    hidden["skuIds"] = json!(["0017"]);
    let ambiguous = ownership(&index(raw), &data);
    assert_eq!(ambiguous[BASE], None);
    assert_eq!(ambiguous[DELUXE], None);
}
