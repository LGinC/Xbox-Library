use nsh_core::prelude::*;
use serde_json::Value;

use crate::{auth::text, gamepass::cancellable, http, localize, media, products, wishlist};

#[derive(JsObject)]
pub struct XboxHealth {
    updated: f64,
    services: Vec<ServiceState>,
    healthy: bool,
}

#[derive(JsObject)]
struct ServiceState {
    name: String,
    issue: Option<String>,
}

fn child<'a, 'input>(
    node: roxmltree::Node<'a, 'input>,
    name: &str,
) -> Result<roxmltree::Node<'a, 'input>, &'static str> {
    node.children()
        .find(|n| n.has_tag_name(name))
        .ok_or("Missing Xbox status")
}

fn health(xml: &str) -> Result<XboxHealth, String> {
    let doc = roxmltree::Document::parse(xml).map_err(|_| "Invalid Xbox status")?;
    let root = doc.root_element();
    let overall = child(child(root, "Status")?, "Overall")?;
    let state = child(overall, "State")?.text().ok_or("Missing state")?;
    let updated = child(overall, "LastUpdated")?
        .text()
        .and_then(|date| crate::index::timestamp(&Value::from(date)))
        .ok_or("Invalid timestamp")?;
    let mut services = Vec::new();
    for category in root.descendants().filter(|n| n.has_tag_name("Category")) {
        let name = child(category, "Name")?.text().ok_or("Missing service")?;
        let status = child(child(category, "Status")?, "Name")?
            .text()
            .ok_or("Missing state")?;
        let mut issues = Vec::new();
        for scenario in category
            .descendants()
            .filter(|n| n.has_tag_name("Scenario"))
        {
            if child(child(scenario, "Status")?, "Name")?
                .text()
                .ok_or("Missing state")?
                != "None"
            {
                issues.push(child(scenario, "Name")?.text().ok_or("Missing scenario")?);
            }
        }
        services.push(ServiceState {
            name: name.into(),
            issue: if issues.is_empty() {
                (status != "None").then(|| status.into())
            } else {
                Some(issues.join(" · "))
            },
        });
    }
    if services.is_empty() {
        return Err("Missing Xbox services".into());
    }
    Ok(XboxHealth {
        updated: updated as f64,
        healthy: state == "None" && services.iter().all(|s| s.issue.is_none()),
        services,
    })
}

#[derive(JsObject)]
pub struct StoreReviews {
    total: u32,
    stars: Vec<u32>,
    reviews: Vec<StoreReview>,
}

#[derive(JsObject)]
struct StoreReview {
    rating: u32,
    heading: String,
    body: String,
    author: String,
}

fn reviews(data: &Value, id: &str, stars: u32) -> Result<StoreReviews, String> {
    let count = |v: &Value| {
        v.as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or("Invalid rating count")
    };
    let total = count(&data["totalReviews"])?;
    let mut reviews = Vec::new();
    for row in data["reviews"]
        .as_array()
        .ok_or("Missing reviews")?
        .iter()
        .take(10)
    {
        let rating = count(&row["rating"])?;
        if !(1..=5).contains(&rating)
            || (stars != 0 && rating != stars)
            || !text(&row["productId"]).is_some_and(|v| v.eq_ignore_ascii_case(id))
        {
            return Err("Mismatched review".into());
        }
        let field = |key: &str| text(&row[key]).unwrap_or_default().trim().to_owned();
        reviews.push(StoreReview {
            rating,
            heading: field("title"),
            body: field("reviewText"),
            author: field("userName"),
        });
    }
    let summary = &data["ratingsSummary"];
    let stars = (1..=5)
        .map(|n| count(&summary[format!("star{n}Count")]))
        .collect::<Result<_, _>>()?;
    Ok(StoreReviews {
        total,
        stars,
        reviews,
    })
}

#[derive(JsObject)]
pub struct StoreSupport {
    developer: Option<String>,
    publisher: Option<String>,
    devices: Option<String>,
    play_anywhere: bool,
    website: Option<String>,
    privacy: Option<String>,
    support: Option<String>,
}

fn support(item: &Value, id: &str) -> Result<StoreSupport, String> {
    if !text(&item["ProductId"]).is_some_and(|v| v.eq_ignore_ascii_case(id)) {
        return Err("Mismatched Store item".into());
    }
    Ok(StoreSupport {
        developer: text(&item["DeveloperName"]).map(str::to_owned),
        publisher: text(&item["PublisherName"]).map(str::to_owned),
        devices: text(&item["AvailableDevicesNarratorText"]).map(str::to_owned),
        play_anywhere: item["XboxXpa"] == true,
        website: media::website(&item["AppWebsiteUrl"]),
        privacy: media::website(&item["PrivacyUrl"]),
        support: item["SupportUris"]
            .as_array()
            .into_iter()
            .flatten()
            .find_map(|link| media::website(&link["Uri"])),
    })
}

async fn get(req: HttpRequest, limit: usize) -> Result<Value, String> {
    let (status, bytes) = http::limited(req, 10, limit).await?;
    if status != 200 {
        return Err(format!("HTTP {status}"));
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid Store response".into())
}

/// Public Xbox service status and Store information.
#[module]
pub struct Storefront;

#[module]
impl Storefront {
    /// Read the regional Xbox service report. An unavailable report is not an outage.
    pub async fn health(token: u32, lang: String) -> Result<XboxHealth, String> {
        let locale = localize::region(&lang)?;
        let market = &locale[3..];
        let url = format!("https://xnotify.xboxlive.com/servicestatusv6/{market}/{locale}");
        let xml = cancellable(token, http::public_text(&url, 2_000_000)).await?;
        health(&xml)
    }

    /// Fetch helpful reviews for one star rating, or every rating when stars is zero.
    pub async fn reviews(
        token: u32,
        id: String,
        lang: String,
        stars: u32,
    ) -> Result<StoreReviews, String> {
        if !products::valid_id(&id) || stars > 5 {
            return Err("Invalid review request".into());
        }
        let locale = localize::region(&lang)?;
        let url = format!(
            "https://emerald.xboxservices.com/xboxcomfd/ratingsandreviews/summaryandreviews/{id}?locale={locale}&orderBy=MostHelpful&itemCount=10&starFilter={stars}"
        );
        let req = HttpRequest::get(url)
            .header("MS-CV", "XboxLibrary.1.0")
            .header("x-ms-api-version", "1.0")
            .header("Accept", "application/json");
        reviews(&cancellable(token, get(req, 500_000)).await?, &id, stars)
    }

    /// Fetch publisher information, compatible devices and support links.
    pub async fn support(
        token: u32,
        id: String,
        lang: String,
        market: String,
    ) -> Result<StoreSupport, String> {
        if !products::valid_id(&id) || crate::markets::locale(&market).is_none() {
            return Err("Invalid product ID".into());
        }
        let locale = localize::region(&lang)?;
        let url = format!(
            "https://storeedgefd.dsx.mp.microsoft.com/v9.0/products/{id}?market={market}&locale={locale}&deviceFamily=Windows.Xbox"
        );
        let data = cancellable(token, get(HttpRequest::get(url), 2_000_000)).await?;
        support(&data["Payload"], &id)
    }

    /// False means at least one watched product has no fresh, eligible public price.
    pub async fn refresh_prices(token: u32, force: bool) -> Result<bool, String> {
        wishlist::refresh(token, force).await
    }
}

#[cfg(test)]
#[path = "../tests/unit/storefront.rs"]
mod tests;
