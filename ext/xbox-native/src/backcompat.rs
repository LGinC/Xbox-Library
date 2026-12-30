use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    time::Duration,
};

use nsh_core::prelude::{Callback, HttpRequest, timer};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    auth::Session,
    history, http,
    sync::{SyncProgress, report},
    urls::{ORDERS, ORDERS_WITH_PORT, PLAY, PLAY_REFERER, PRODUCT_ACTIONS, TITLEHUB},
    xbox::{sku_id, store_request, xbox_json},
};

const PAGE_SIZE: usize = 5000;

#[derive(Default, Deserialize, Serialize)]
struct Candidate {
    xbox360: bool,
    skus: BTreeSet<String>,
}

#[derive(Deserialize, Serialize)]
struct HistoryPage {
    count: usize,
    next: Option<String>,
    expected: Option<u64>,
    candidates: BTreeMap<String, Candidate>,
    played: Vec<Value>,
}

#[derive(Deserialize, Serialize)]
struct OrderPage {
    next: Option<String>,
    candidates: BTreeMap<String, Candidate>,
    orders: Vec<Value>,
}

fn merge_candidates(
    target: &mut BTreeMap<String, Candidate>,
    source: BTreeMap<String, Candidate>,
) -> Result<(), String> {
    for (id, candidate) in source {
        let id = candidate_id(&id)?;
        let skus = candidate
            .skus
            .into_iter()
            .map(|sku| crate::xbox::product_id(&json!(sku)));
        let existing = target.entry(id).or_default();
        existing.xbox360 |= candidate.xbox360;
        for sku in skus {
            existing.skus.insert(sku?);
        }
    }
    Ok(())
}

fn candidate_id(id: &str) -> Result<String, String> {
    if id.len() != 12 || !id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err("sync.incomplete".into());
    }
    Ok(id.to_ascii_uppercase())
}

fn amounts(source: &Value, target: &mut Map<String, Value>, keys: &[&str]) {
    if let Some(code) = ["currencyCode", "currency"]
        .iter()
        .filter_map(|key| source[*key].as_str())
        .find(|code| code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_alphabetic()))
    {
        target.insert("currencyCode".into(), json!(code.to_ascii_uppercase()));
    }
    for key in keys {
        let value = &source[*key];
        let valid = match value {
            Value::Number(number) => number.as_f64().is_some_and(f64::is_finite),
            Value::String(text) => {
                text.len() <= 128
                    && text
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || b"-+.eE".contains(&byte))
                    && text.parse::<f64>().is_ok_and(f64::is_finite)
            }
            _ => false,
        };
        if valid {
            target.insert((*key).into(), value.clone());
        }
    }
}

fn prices(source: &Value, target: &mut Map<String, Value>, keys: &[&str]) {
    amounts(source, target, keys);
    // Split payments can have different currencies. Keep only their monetary fields.
    let payments: Vec<_> = source["payments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|payment| {
            let mut fields = Map::new();
            amounts(
                payment,
                &mut fields,
                &["amount", "paymentAmount", "refundAmount"],
            );
            fields
                .keys()
                .any(|key| key != "currencyCode")
                .then_some(Value::Object(fields))
        })
        .collect();
    if !payments.is_empty() {
        target.insert("payments".into(), Value::Array(payments));
    }
}

// Keep orders separate from entitlement checks. Never copy payment instruments or order IDs.
pub(crate) fn order_summary(order: &Value) -> Option<Value> {
    let lines: Vec<_> = order["orderLineItems"]
        .as_array()?
        .iter()
        .filter_map(|line| {
            let product = crate::xbox::product_id(&line["productId"]).ok()?;
            let title =
                crate::auth::text(&line["title"]).or_else(|| crate::auth::text(&line["Title"]));
            let original = crate::auth::text(&line["originalTitle"]).or(title);
            let mut summary = json!({
                "productId": product, "skuId": sku_id(&line["skuId"]).ok().flatten(),
                "title": title, "billingState": line["billingState"].as_str(),
            });
            let fields = summary.as_object_mut().unwrap();
            if let Some(title) = original {
                fields.insert("originalTitle".into(), json!(title));
            }
            for key in ["productType", "description", "fulfillmentState"] {
                if let Some(value) = crate::auth::text(&line[key]) {
                    fields.insert(key.into(), json!(value));
                }
            }
            if let Ok(id) = crate::xbox::product_id(&line["availabilityId"]) {
                fields.insert("availabilityId".into(), json!(id));
            }
            if let Some(quantity) = line["quantity"].as_u64() {
                fields.insert("quantity".into(), json!(quantity));
            }
            if let Some(date) = crate::index::timestamp(&line["fulfillmentDate"]) {
                fields.insert("fulfillmentDate".into(), json!(date));
            }
            prices(
                line,
                fields,
                &[
                    "listPrice",
                    "retailPrice",
                    "unitPrice",
                    "price",
                    "totalPrice",
                    "amount",
                    "paidAmount",
                    "totalAmount",
                    "totalAmountBeforeTax",
                    "taxAmount",
                    "discountAmount",
                    "refundAmount",
                ],
            );
            if let Some(included) = line["isTaxIncluded"].as_bool() {
                fields.insert("isTaxIncluded".into(), json!(included));
            }
            if let Some(tax_type) = crate::auth::text(&line["taxType"]) {
                fields.insert("taxType".into(), json!(tax_type));
            }
            Some(summary)
        })
        .collect();
    let date = [
        "orderDate",
        "purchaseDate",
        "purchasedDate",
        "createdDate",
        "createdDateTime",
        "createdTime",
        "createdtime",
    ]
    .iter()
    .find_map(|key| crate::index::timestamp(&order[*key]));
    (!lines.is_empty()).then(|| {
        let mut summary = json!({
            "orderDate": date, "orderState": order["orderState"].as_str(), "orderLineItems": lines,
        });
        prices(
            order,
            summary.as_object_mut().unwrap(),
            &[
                "totalAmount",
                "totalAmountBeforeTax",
                "totalTaxAmount",
                "totalPrice",
                "amount",
                "paidAmount",
                "taxAmount",
                "discountAmount",
                "totalDiscountAmount",
                "refundAmount",
                "totalRefundAmount",
            ],
        );
        summary
    })
}

fn order_candidates(
    response: &Value,
    candidates: &mut BTreeMap<String, Candidate>,
) -> Result<Option<String>, String> {
    for order in response["items"].as_array().ok_or("sync.incomplete")? {
        // A partially refunded order can still have charged lines.
        if !matches!(
            order["orderState"].as_str().ok_or("sync.incomplete")?,
            "Purchased" | "Refunded"
        ) {
            continue;
        }
        for line in order["orderLineItems"]
            .as_array()
            .ok_or("sync.incomplete")?
        {
            let kind = match &line["productType"] {
                Value::Null => "",
                Value::String(kind) => kind.as_str(),
                _ => return Err("sync.incomplete".into()),
            };
            if !kind.is_empty() && !kind.eq_ignore_ascii_case("Game") {
                continue;
            }
            if line["billingState"].as_str().ok_or("sync.incomplete")? == "Charged" {
                let id = line["productId"].as_str().ok_or("sync.incomplete")?;
                let candidate = candidates.entry(candidate_id(id)?).or_default();
                if let Some(sku) = sku_id(&line["skuId"])? {
                    candidate.skus.insert(sku);
                }
            }
        }
    }
    order_next(&response["@nextLink"])
}

fn order_next(value: &Value) -> Result<Option<String>, String> {
    let next = match value {
        Value::Null => return Ok(None),
        Value::String(link) if link.is_empty() => return Ok(None),
        Value::String(link) => link,
        _ => return Err("sync.incomplete".into()),
    };
    // Only an opaque query may change on a request carrying the Store ticket.
    let query = next
        .strip_prefix(ORDERS)
        .or_else(|| next.strip_prefix(ORDERS_WITH_PORT))
        .and_then(|s| s.strip_prefix('?'))
        .filter(|q| !q.is_empty() && !q.contains('#') && q.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or("sync.incomplete")?;
    Ok(Some(format!("{ORDERS}?{query}")))
}

fn history_candidates(
    response: &Value,
    candidates: &mut BTreeMap<String, Candidate>,
) -> Result<usize, String> {
    let titles = response["titles"].as_array().ok_or("sync.incomplete")?;
    for title in titles {
        let devices = title["devices"].as_array().ok_or("sync.incomplete")?;
        if devices.iter().any(|device| !device.is_string()) {
            return Err("sync.incomplete".into());
        }
        if !devices.iter().any(|device| device == "Xbox360")
            || !devices
                .iter()
                .any(|device| device == "XboxOne" || device == "XboxSeries")
        {
            continue;
        }
        let detail = &title["detail"];
        let availabilities = match detail.get("availabilities") {
            Some(Value::Array(availabilities)) => availabilities,
            _ => return Err("sync.incomplete".into()),
        };
        let mut has_product = false;
        for availability in availabilities {
            if !availability.is_object() {
                return Err("sync.incomplete".into());
            }
            let id = match availability.get("ProductId") {
                Some(Value::String(id)) if !id.is_empty() => id,
                None | Some(Value::Null) | Some(Value::String(_)) => continue,
                _ => return Err("sync.incomplete".into()),
            };
            candidates.entry(candidate_id(id)?).or_default().xbox360 = true;
            has_product = true;
        }
        if !has_product {
            return Err("sync.incomplete".into());
        }
    }
    Ok(titles.len())
}

fn continuation(response: &Value) -> Result<Option<&str>, String> {
    let paging = match response.get("pagingInfo") {
        None | Some(Value::Null) => None,
        Some(Value::Object(paging)) => Some(paging),
        _ => return Err("sync.incomplete".into()),
    };
    if let Some(total) = paging.and_then(|paging| paging.get("totalItems"))
        && !total.is_null()
        && total.as_u64().is_none()
    {
        return Err("sync.incomplete".into());
    }
    let mut next = None;
    for value in [
        response.get("continuationToken"),
        paging.and_then(|paging| paging.get("continuationToken")),
    ] {
        let token = match value {
            None | Some(Value::Null) => continue,
            Some(Value::String(token)) if token.is_empty() => continue,
            Some(Value::String(token)) => token.as_str(),
            _ => return Err("sync.incomplete".into()),
        };
        if next.is_some_and(|previous| previous != token) {
            return Err("sync.incomplete".into());
        }
        next = Some(token);
    }
    Ok(next)
}

pub(crate) fn next_page(
    response: &Value,
    tokens: &mut HashSet<String>,
    count: usize,
    total: usize,
) -> Result<Option<String>, String> {
    let next = continuation(response)?.map(str::to_owned);
    if let Some(token) = &next {
        // shortcut: 100 pages, raise if Microsoft supports larger result sets.
        if !tokens.insert(token.clone()) || tokens.len() > 100 {
            return Err("sync.incomplete".into());
        }
    } else if count >= PAGE_SIZE
        || response["pagingInfo"]["totalItems"]
            .as_u64()
            .or_else(|| response["pagingInfo"]["totalRecords"].as_u64())
            .is_some_and(|expected| expected > total as u64)
    {
        return Err("sync.incomplete".into());
    }
    Ok(next)
}

fn product_owned(response: &Value, sku_id: Option<&str>) -> Result<bool, String> {
    let offers = response["productActions"]
        .as_array()
        .filter(|offers| !offers.is_empty())
        .ok_or("sync.incomplete")?;
    let mut install = false;
    let mut blocked = false;
    for offer in offers {
        let mut lists = Vec::new();
        match offer.get("productActions") {
            Some(Value::Array(actions)) => lists.push(actions),
            None | Some(Value::Null) => (),
            _ => return Err("sync.incomplete".into()),
        }
        match offer.get("skuActionsBySkuId") {
            Some(Value::Object(skus)) => {
                for (id, actions) in skus {
                    if sku_id.is_none_or(|sku| sku.eq_ignore_ascii_case(id)) {
                        lists.push(actions.as_array().ok_or("sync.incomplete")?);
                    }
                }
                if lists.is_empty() && !skus.is_empty() {
                    continue;
                }
            }
            None | Some(Value::Null) => (),
            _ => return Err("sync.incomplete".into()),
        }
        if lists.is_empty() {
            return Err("sync.incomplete".into());
        }
        for action in lists.into_iter().flatten() {
            match action["actionType"].as_str().ok_or("sync.incomplete")? {
                "Install" => install = true,
                "BuyToOwn" | "NotSoldSeparately" => blocked = true,
                _ => (),
            }
        }
    }
    Ok(install && !blocked)
}

pub(crate) async fn titles(
    xuid: &str,
    xbl: &str,
    locale: &str,
    page: impl FnMut(&Value, usize) -> Result<(), String>,
) -> Result<(), String> {
    let url = titles_url(xuid)?;
    live_pages(&url, "titles", xbl, locale, page).await
}

fn titles_url(xuid: &str) -> Result<String, String> {
    if xuid.is_empty() || !xuid.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("sync.incomplete".into());
    }
    Ok(format!(
        "{TITLEHUB}/users/xuid({xuid})/titles/titlehistory/decoration/detail,achievement,image,gamepass?maxItems={PAGE_SIZE}"
    ))
}

pub(crate) fn live_request(url: String, xbl: &str, locale: &str) -> HttpRequest {
    HttpRequest::get(url)
        .header("Origin", PLAY)
        .header("Referer", PLAY_REFERER)
        .header("Authorization", xbl)
        .header("Accept", "application/json")
        .header("Accept-Language", locale)
        .header("x-xbl-contract-version", "2")
}

pub(crate) async fn live_pages(
    base: &str,
    field: &str,
    xbl: &str,
    locale: &str,
    mut page: impl FnMut(&Value, usize) -> Result<(), String>,
) -> Result<(), String> {
    let mut total = 0;
    let mut tokens = HashSet::new();
    let mut token: Option<String> = None;
    loop {
        let mut url = base.to_owned();
        if let Some(token) = &token {
            url.push_str(&format!("&continuationToken={}", http::encode(token)));
        }
        let response = xbox_json(live_request(url, xbl, locale)).await?;
        let count = response[field].as_array().ok_or("sync.incomplete")?.len();
        total += count;
        token = next_page(&response, &mut tokens, count, total)?;
        page(&response, tokens.len() + 1)?;
        if token.is_none() {
            return Ok(());
        }
    }
}

async fn sync_history(
    session: &Session,
    progress: &Callback<SyncProgress>,
    resume: &crate::database::SyncResume,
) -> Result<(BTreeMap<String, Candidate>, Vec<Value>), String> {
    let base = titles_url(&session.xuid)?;
    let mut restarted = false;
    'retry: loop {
        let mut candidates = BTreeMap::new();
        let mut played = Vec::new();
        let mut total = 0;
        let mut tokens = HashSet::new();
        let mut token: Option<String> = None;
        let mut replayed = false;
        report(progress, "history", 1, 0);
        loop {
            let key = format!(
                "history/{}/{}",
                tokens.len(),
                http::encode(token.as_deref().unwrap_or(""))
            );
            let cached = resume
                .get(&key)
                .await?
                .and_then(|page| serde_json::from_value::<HistoryPage>(page).ok());
            let page = if let Some(page) = cached {
                replayed = true;
                total += page.count;
                let paging = json!({"continuationToken": page.next, "pagingInfo": {"totalItems": page.expected}});
                next_page(&paging, &mut tokens, page.count, total)?;
                page
            } else {
                let mut url = base.clone();
                if let Some(token) = &token {
                    url.push_str(&format!("&continuationToken={}", http::encode(token)));
                }
                let response = match xbox_json(live_request(url, &session.xbl, "en-US")).await {
                    Err(reason)
                        if replayed
                            && token.is_some()
                            && !restarted
                            && matches!(reason.as_str(), "HTTP 400" | "HTTP 404" | "HTTP 410") =>
                    {
                        resume.forget_from("history/").await?;
                        restarted = true;
                        continue 'retry;
                    }
                    result => result?,
                };
                let count = response["titles"]
                    .as_array()
                    .ok_or("sync.incomplete")?
                    .len();
                total += count;
                let next = next_page(&response, &mut tokens, count, total)?;
                let expected = response["pagingInfo"]["totalItems"]
                    .as_u64()
                    .or_else(|| response["pagingInfo"]["totalRecords"].as_u64());
                let mut candidates = BTreeMap::new();
                history_candidates(&response, &mut candidates)?;
                let played = response["titles"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(history::game)
                    .map(|mut game| {
                        if !game["type"].is_string() {
                            game["type"] = Value::Null;
                        }
                        game
                    })
                    .collect();
                let page = HistoryPage {
                    count,
                    next,
                    expected,
                    candidates,
                    played,
                };
                resume
                    .put(
                        &key,
                        serde_json::to_value(&page).map_err(|_| "storage.failed")?,
                    )
                    .await?;
                page
            };
            merge_candidates(&mut candidates, page.candidates)?;
            played.extend(page.played);
            token = page.next;
            report(progress, "history", tokens.len() + 1, 0);
            if token.is_none() {
                return Ok((candidates, played));
            }
        }
    }
}

async fn sync_orders(
    session: &Session,
    progress: &Callback<SyncProgress>,
    resume: &crate::database::SyncResume,
) -> Result<(BTreeMap<String, Candidate>, Vec<Value>), String> {
    let mut restarted = false;
    'retry: loop {
        let mut candidates = BTreeMap::new();
        let mut orders = Vec::new();
        let mut pages = HashSet::new();
        let mut url = ORDERS.to_owned();
        let mut replayed = false;
        loop {
            if !pages.insert(url.clone()) || pages.len() > 100 {
                return Err("sync.incomplete".into());
            }
            report(progress, "orders", pages.len(), 0);
            let key = format!("orders/{}/{}", pages.len(), http::encode(&url));
            let cached = resume
                .get(&key)
                .await?
                .and_then(|page| serde_json::from_value::<OrderPage>(page).ok());
            let page = if let Some(mut page) = cached {
                replayed = true;
                page.next = order_next(&json!(page.next))?;
                page
            } else {
                let response =
                    match xbox_json(store_request(HttpRequest::get(url.clone()), session)?).await {
                        Err(reason)
                            if replayed
                                && url != ORDERS
                                && !restarted
                                && matches!(
                                    reason.as_str(),
                                    "HTTP 400" | "HTTP 404" | "HTTP 410"
                                ) =>
                        {
                            resume.forget_from("orders/").await?;
                            restarted = true;
                            continue 'retry;
                        }
                        result => result?,
                    };
                let mut candidates = BTreeMap::new();
                let next = order_candidates(&response, &mut candidates)?;
                let orders = response["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(order_summary)
                    .collect();
                let page = OrderPage {
                    next,
                    candidates,
                    orders,
                };
                resume
                    .put(
                        &key,
                        serde_json::to_value(&page).map_err(|_| "storage.failed")?,
                    )
                    .await?;
                page
            };
            merge_candidates(&mut candidates, page.candidates)?;
            orders.extend(page.orders);
            let Some(next) = page.next else {
                return Ok((candidates, orders));
            };
            url = next;
        }
    }
}

pub(crate) async fn add_owned(
    session: &Session,
    grants: &mut Map<String, Value>,
    progress: &Callback<SyncProgress>,
    resume: &crate::database::SyncResume,
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let (mut candidates, played) = sync_history(session, progress, resume).await?;
    let (purchased, mut orders) = sync_orders(session, progress, resume).await?;
    merge_candidates(&mut candidates, purchased)?;

    candidates.retain(|id, candidate| {
        if let Some(grant) = grants.get_mut(id) {
            if !candidate.skus.is_empty() {
                grant["skuIds"] = json!(candidate.skus);
            }
            return false;
        }
        !id.starts_with("CFQ7TTC0")
    });
    let count = candidates.len();
    for (index, (id, candidate)) in candidates.into_iter().enumerate() {
        report(progress, "verify", index, count);
        let key = format!(
            "verify/{id}/{}/{}",
            candidate.xbox360,
            candidate.skus.iter().cloned().collect::<Vec<_>>().join(",")
        );
        let cached = resume
            .get(&key)
            .await?
            .and_then(|value| {
                value
                    .get("verified")
                    .cloned()
                    .and_then(|value| serde_json::from_value::<Option<Vec<String>>>(value).ok())
            })
            .filter(|verified| match verified {
                None => true,
                Some(skus) if candidate.skus.is_empty() => skus.is_empty(),
                Some(skus) => {
                    !skus.is_empty() && skus.iter().all(|sku| candidate.skus.contains(sku))
                }
            });
        let verified = if let Some(verified) = cached {
            verified
        } else {
            if index > 0 {
                timer(Duration::from_millis(250)).await;
            }
            let request = HttpRequest::get(format!("{PRODUCT_ACTIONS}{id}?locale=en-US"))
                .header("x-ms-api-version", "1.0");
            let response = xbox_json(store_request(request, session)?).await?;
            let verified = if candidate.skus.is_empty() {
                product_owned(&response, None)?.then(Vec::new)
            } else {
                let mut verified = Vec::new();
                for sku in &candidate.skus {
                    if product_owned(&response, Some(sku))? {
                        verified.push(sku.clone());
                    }
                }
                (!verified.is_empty()).then_some(verified)
            };
            resume.put(&key, json!({"verified": verified})).await?;
            verified
        };
        if let Some(verified) = verified {
            grants.insert(
                id,
                json!({"kind":"Game", "xbox360":candidate.xbox360, "skuIds":verified}),
            );
        }
    }
    orders.sort_by_key(|order| std::cmp::Reverse(order["orderDate"].as_i64()));
    Ok((played, orders))
}

#[cfg(test)]
#[path = "../tests/unit/backcompat.rs"]
mod tests;

#[cfg(test)]
mod resume_tests {
    use super::*;

    #[test]
    fn resumed_pages_keep_paging_checks_and_merge_candidates() {
        let page = HistoryPage {
            count: 2,
            next: None,
            expected: Some(3),
            candidates: BTreeMap::new(),
            played: Vec::new(),
        };
        let restored: HistoryPage =
            serde_json::from_value(serde_json::to_value(page).unwrap()).unwrap();
        let paging = json!({"continuationToken": restored.next, "pagingInfo": {"totalItems": restored.expected}});
        assert!(next_page(&paging, &mut HashSet::new(), restored.count, 2).is_err());
        assert!(order_next(&json!("https://example.com/?cursor=1")).is_err());

        let mut candidates = BTreeMap::new();
        let mut page = BTreeMap::new();
        page.insert(
            "BAAAAAAAAAA1".to_owned(),
            Candidate {
                xbox360: true,
                skus: BTreeSet::new(),
            },
        );
        merge_candidates(&mut candidates, page).unwrap();
        let mut page = BTreeMap::new();
        page.insert(
            "BAAAAAAAAAA1".to_owned(),
            Candidate {
                xbox360: false,
                skus: BTreeSet::from(["0001".to_owned()]),
            },
        );
        merge_candidates(&mut candidates, page).unwrap();
        assert!(candidates["BAAAAAAAAAA1"].xbox360);
        assert!(candidates["BAAAAAAAAAA1"].skus.contains("0001"));
    }
}
