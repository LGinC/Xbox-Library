use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::database::{Patch, Store};
use crate::xbox::{
    catalog_products, garbled, locale_parts, localized_description, localized_property,
};
use crate::{library, localize, xbox};

#[derive(JsObject, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct StoreMedia {
    description: String,
    website: Option<String>,
    screenshots: Vec<String>,
    trailers: Vec<Trailer>,
    release_date: Option<String>,
    features: Vec<StoreFeature>,
    age_rating: Option<String>,
    warnings: Vec<String>,
}

#[derive(JsObject, Serialize, Deserialize, PartialEq)]
struct StoreFeature {
    name: String,
    minimum: Option<u32>,
    maximum: Option<u32>,
    platforms: Vec<String>,
}

#[derive(JsObject, Serialize, Deserialize)]
struct Trailer {
    caption: String,
    url: String,
    dash: Option<String>,
    poster: Option<String>,
}

fn https(url: &str, hosts: &[&str]) -> Option<String> {
    let url = url.trim();
    let path = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("//"))?;
    if path.contains(['\\', '@']) || path.chars().any(char::is_whitespace) {
        return None;
    }
    let (host, _) = path.split_once('/')?;
    hosts.contains(&host).then(|| format!("https://{path}"))
}

pub(crate) fn image_url(url: &str) -> Option<String> {
    https(
        url,
        &[
            "store-images.s-microsoft.com",
            "store-images.microsoft.com",
            "images-eds-ssl.xboxlive.com",
            "images-eds.xboxlive.com",
            "images.xbox.com",
            "images-eds.xboxlive.com.edgesuite.net",
        ],
    )
}

fn trailer_url(value: &Value) -> Option<String> {
    https(
        value.as_str()?,
        &[
            "cdn.trailers.xboxservices.com",
            "cdn-dynmedia-1.microsoft.com",
            "xbox-mbr.xboxlive.com",
        ],
    )
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

pub(crate) fn website(value: &Value) -> Option<String> {
    let raw = value.as_str()?.trim();
    if raw.contains('\\') || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let address = match raw.split_once("://") {
        Some((scheme, rest))
            if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") =>
        {
            rest
        }
        Some(_) => return None,
        None => raw.strip_prefix("//").unwrap_or(raw),
    };
    let url = url::Url::parse(&format!("https://{address}")).ok()?;
    if address.starts_with('/')
        || !url.domain()?.contains('.')
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some(url.into())
}

fn screenshots(property: &Value) -> Vec<String> {
    let mut result = Vec::new();
    for image in items(&property["Images"]) {
        if image["ImagePurpose"] == "Screenshot"
            && let Some(url) = image["Uri"].as_str().and_then(image_url)
            && !result.contains(&url)
        {
            result.push(url);
        }
    }
    result
}

fn trailers(property: &Value) -> Vec<Trailer> {
    let mut result: Vec<Trailer> = Vec::new();
    for video in items(&property["CMSVideos"]).chain(items(&property["Videos"])) {
        let mut dash = trailer_url(&video["DASH"]);
        let Some(url) = trailer_url(&video["HLS"])
            .or_else(|| dash.take())
            .or_else(|| trailer_url(&video["Uri"]))
        else {
            continue;
        };
        let dash = dash.filter(|other| other != &url);
        let poster = video["PreviewImage"]["Uri"].as_str().and_then(image_url);
        if let Some(existing) = result.iter_mut().find(|v| v.url == url) {
            existing.poster = existing.poster.take().or(poster);
            existing.dash = existing.dash.take().or(dash);
        } else {
            result.push(Trailer {
                caption: video["Caption"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
                url,
                dash,
                poster,
            });
        }
    }
    result
}

/// Whether any locale in the fallback chain still lacks cover art, screenshots, or trailers.
pub(crate) fn missing_media(props: &[Value], locale: &str) -> bool {
    let mut cover = false;
    let mut shots = false;
    let mut videos = false;
    for language in xbox::media_locales(locale) {
        let Some(property) = xbox::media_property(props, &language) else {
            continue;
        };
        cover |= crate::xbox::image(&property["Images"]).is_some();
        shots |= !screenshots(property).is_empty();
        videos |= !trailers(property).is_empty();
    }
    !(cover && shots && videos)
}

fn read(media: &mut StoreMedia, property: &Value, description: Option<&str>) {
    if media.website.is_none() {
        media.website = website(&property["PublisherWebsiteUri"]);
    }
    if media.description.is_empty() {
        media.description = description.unwrap_or_default().trim().replace("\r\n", "\n");
    }
}

// The first locale with a given media type wins; later locales only fill other missing types
// or missing posters/DASH alternatives for the exact same trailer URL.
fn read_media(media: &mut StoreMedia, property: &Value) {
    if media.screenshots.is_empty() {
        media.screenshots = screenshots(property);
    }
    let add_trailers = media.trailers.is_empty();
    for video in trailers(property) {
        if let Some(existing) = media.trailers.iter_mut().find(|v| v.url == video.url) {
            existing.poster = existing.poster.take().or(video.poster);
            existing.dash = existing.dash.take().or(video.dash);
        } else if add_trailers {
            media.trailers.push(video);
        }
    }
}

fn feature(attribute: &Value) -> Option<StoreFeature> {
    let name = attribute["Name"].as_str()?;
    match name {
        "SinglePlayer"
        | "XblLocalMultiPlayer"
        | "XblOnlineMultiPlayer"
        | "XblLocalCoop"
        | "XblOnlineCoop"
        | "XblCrossPlatformMultiPlayer"
        | "XblCrossPlatformCoop"
        | "XboxLiveCrossGenMP"
        | "SharedSplitScreen"
        | "Capability4k"
        | "CapabilityHDR"
        | "CapabilityVRR"
        | "60fps"
        | "120fps" => {}
        _ => return None,
    }
    let count = |key: &str| {
        u32::try_from(attribute[key].as_u64()?)
            .ok()
            .filter(|n| *n > 0)
    };
    let maximum = count("Maximum");
    let minimum = maximum.and_then(|max| count("Minimum").filter(|n| *n <= max));
    let mut platforms = Vec::new();
    for value in items(&attribute["ApplicablePlatforms"]).filter_map(Value::as_str) {
        let platform = match value {
            "Desktop" | "Windows.Desktop" => "PC",
            other => other.trim(),
        };
        if !platform.is_empty() && !platforms.iter().any(|p| p == platform) {
            platforms.push(platform.to_owned());
        }
    }
    Some(StoreFeature {
        name: name.to_owned(),
        minimum,
        maximum,
        platforms,
    })
}

fn read_ratings(media: &mut StoreMedia, markets: &[Value]) {
    // The catalog is queried in the US market but also returns other regions' ratings.
    for system in ["ESRB", "PEGI", "IARC", "Microsoft"] {
        let ratings = markets.iter().flat_map(|m| items(&m["ContentRatings"]));
        for rating in ratings.filter(|r| r["RatingSystem"] == system) {
            let Some(id) = rating["RatingId"].as_str() else {
                continue;
            };
            let level = id
                .strip_prefix(system)
                .and_then(|id| id.strip_prefix(':'))
                .unwrap_or(id);
            if level.is_empty()
                || level.len() > 8
                || !level
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'+')
            {
                continue;
            }
            media.age_rating = Some(format!("{system} {level}"));
            for code in [
                "RatingDescriptors",
                "InteractiveElements",
                "RatingDisclaimers",
            ]
            .into_iter()
            .flat_map(|key| items(&rating[key]))
            .filter_map(Value::as_str)
            {
                let code = code.split_once(':').map_or(code, |(_, code)| code);
                if !code.is_empty() && !media.warnings.iter().any(|value| value == code) {
                    media.warnings.push(code.to_owned());
                }
            }
            return;
        }
    }
    if let Some(age) = markets
        .iter()
        .filter_map(|market| market["MinimumUserAge"].as_u64())
        .find(|age| (1..=21).contains(age))
    {
        media.age_rating = Some(format!("{age}+"));
    }
}

fn parse(product: &Value, locale: &str) -> StoreMedia {
    let markets = product["MarketProperties"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let mut media = StoreMedia {
        release_date: crate::xbox::release_date(markets).map(str::to_owned),
        ..Default::default()
    };
    read_ratings(&mut media, markets);
    for feature in items(&product["Properties"]["Attributes"]).filter_map(feature) {
        if !media.features.contains(&feature) {
            media.features.push(feature);
        }
    }
    let Some(properties) = product["LocalizedProperties"].as_array() else {
        return media;
    };
    for language in [locale, "en-US"] {
        if let Some(target) = locale_parts(language)
            && let Some(property) = localized_property(properties, language, &target)
        {
            read(
                &mut media,
                property,
                localized_description(properties, property, &target),
            );
        }
    }
    if let Some(property) = properties
        .iter()
        .find(|p| p["Language"].is_null() || p["Language"] == "neutral")
    {
        read(
            &mut media,
            property,
            crate::xbox::description(property).filter(|s| !garbled(s)),
        );
    }
    for language in xbox::media_locales(locale) {
        if let Some(property) = xbox::media_property(properties, &language) {
            read_media(&mut media, property);
        }
    }
    media
}

const WEEK: i64 = 7 * 86_400_000;
// Version 2 cached rewritten Xbox CDN URLs and lost the original trailer addresses.
const MEDIA_VERSION: u8 = 3;

// Older entries remain usable offline while the catalog refreshes.
#[derive(Deserialize)]
struct CachedMedia(i64, StoreMedia, #[serde(default)] u8);

fn decode(bytes: &[u8]) -> Option<CachedMedia> {
    let CachedMedia(saved, mut media, version) = serde_json::from_slice(bytes).ok()?;
    if garbled(&media.description) {
        media.description.clear();
        // Refresh damaged entries immediately, keeping usable media for offline viewing.
        return (!empty(&media)).then_some(CachedMedia(saved, media, 0));
    }
    Some(CachedMedia(saved, media, version))
}

pub(crate) fn saved_at(bytes: &[u8]) -> i64 {
    serde_json::from_slice::<CachedMedia>(bytes).map_or(0, |entry| entry.0)
}

// Ignore requests that started before a cache clear or library replacement.
#[derive(Default)]
struct Generation(u64);

pub(crate) fn generation() -> u64 {
    global::<Generation>().with(|g| g.0)
}

pub(crate) fn invalidate() {
    global::<Generation>().set(Generation(generation().wrapping_add(1)));
}

fn without_localized_media(media: &StoreMedia) -> bool {
    media.website.is_none()
        && media.description.is_empty()
        && media.screenshots.is_empty()
        && media.trailers.is_empty()
}

fn empty(media: &StoreMedia) -> bool {
    without_localized_media(media)
        && media.features.is_empty()
        && media.age_rating.is_none()
        && media.release_date.is_none()
}

fn keep_localized_media(media: &mut StoreMedia, previous: StoreMedia) {
    media.description = previous.description;
    media.website = previous.website;
    media.screenshots = previous.screenshots;
    media.trailers = previous.trailers;
}

async fn cached(store: &Store, id: &str, locale: &str, viewed: Option<i64>) -> Option<CachedMedia> {
    match store.media(id.to_owned(), locale.to_owned(), viewed).await {
        Ok(bytes) => bytes.and_then(|bytes| decode(&bytes)),
        Err(error) => {
            eprintln!("Xbox Library media cache: {error}");
            None
        }
    }
}

pub(crate) async fn remember(products: &[Value], locale: &str, request: u64) -> Result<(), String> {
    let now = nsh_core::time::unix_ms() as i64;
    let mut entries = Vec::new();
    for product in products {
        let id = crate::xbox::product_id(&product["ProductId"])?;
        let mut media = parse(product, locale);
        if empty(&media) {
            continue;
        }
        // A rating or platform list alone must not evict a cached description and trailers.
        if without_localized_media(&media)
            && let Some(CachedMedia(_, previous, _)) =
                cached(&Store::current()?, &id, locale, None).await
        {
            keep_localized_media(&mut media, previous);
        }
        entries.push((id, locale.to_owned(), encode(now, &media)?));
    }
    if !entries.is_empty() {
        let _write = library::lock().await;
        if generation() == request {
            Store::current()?.cache(entries, now).await?;
        }
    }
    Ok(())
}

fn encode(now: i64, media: &StoreMedia) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&(now, media, MEDIA_VERSION)).map_err(|_| "storage.failed".into())
}

pub(crate) async fn refresh(id: &str) -> Result<StoreMedia, String> {
    let request = generation();
    let (revision, lang, record) = library::read(|index| {
        let (i, _) = index.get(id)?;
        Some((
            index.library_revision,
            index.meta["lang"].as_str()?.to_owned(),
            index.records[i].clone(),
        ))
    })
    .flatten()
    .ok_or("sync.incomplete")?;
    let locale = localize::region(&lang)?;
    let product = xbox::refresh_product(&record.game, locale).await?;
    let product_id = xbox::product_id(&product["ProductId"])?;
    let entry = xbox::parse_catalog(std::slice::from_ref(&product), locale)?
        .remove(&product_id)
        .ok_or("sync.incomplete")?;
    let mut media = parse(&product, locale);
    if empty(&media)
        && entry["name"].is_null()
        && entry["img"].is_null()
        && crate::merge::metadata(&entry).next().is_none()
    {
        return Err("sync.incomplete".into());
    }

    let write = library::lock().await;
    let (i, mut game) = library::read(|index| {
        let (i, record) = index.get(id)?;
        (index.library_revision == revision
            && index.meta["lang"] == lang
            && generation() == request)
            .then(|| (i, record.game.clone()))
    })
    .flatten()
    .ok_or("sync.stopped")?;
    if without_localized_media(&media)
        && let Some(CachedMedia(_, previous, _)) =
            cached(&Store::current()?, &product_id, locale, None).await
    {
        if empty(&media) {
            media = previous;
        } else {
            keep_localized_media(&mut media, previous);
        }
    }
    game["productId"] = Value::String(product_id.clone());
    localize::refresh_game(&mut game, &lang, &entry);
    let now = nsh_core::time::unix_ms() as i64;
    let mut patch = Patch::default();
    patch.translations.insert(i, game);
    patch.media = Some((product_id, locale.to_owned(), encode(now, &media)?, now));
    library::apply(write, patch).await?;
    Ok(media)
}

pub(crate) async fn load(id: String, locale: &str) -> Result<StoreMedia, String> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("details.mediaFailed".into());
    }
    let store = Store::current()?;
    let request = generation();
    let revision = library::read(|index| index.library_revision);
    let id = id.to_ascii_uppercase();
    let now = nsh_core::time::unix_ms() as i64;
    let entry = {
        let _write = library::lock().await;
        cached(&store, &id, locale, Some(now)).await
    };
    let stale = match entry {
        Some(CachedMedia(saved, media, MEDIA_VERSION))
            if (0..WEEK).contains(&now.saturating_sub(saved)) =>
        {
            return Ok(media);
        }
        other => other.map(|CachedMedia(_, media, _)| media),
    };
    if library::require_online().is_err() {
        return Ok(stale.unwrap_or_default());
    }
    let products = match catalog_products(std::slice::from_ref(&id), locale).await {
        Ok(products) => products,
        Err(error) => return stale.ok_or(error),
    };
    let mut media = products
        .first()
        .map(|product| parse(product, locale))
        .unwrap_or_default();
    if let Some(previous) = stale {
        if empty(&media) {
            return Ok(previous);
        }
        if without_localized_media(&media) {
            keep_localized_media(&mut media, previous);
        }
    }
    let _write = library::lock().await;
    if generation() == request
        && library::read(|index| index.library_revision) == revision
        && let Err(error) = store
            .cache(vec![(id, locale.to_owned(), encode(now, &media)?)], now)
            .await
    {
        eprintln!("Xbox Library media cache: {error}");
    }
    Ok(media)
}

#[cfg(test)]
#[path = "../tests/unit/media.rs"]
mod tests;
