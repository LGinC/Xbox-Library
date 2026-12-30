use std::{
    collections::{BTreeSet, HashSet},
    sync::OnceLock,
};

use base64::{Engine as _, engine::general_purpose::STANDARD_NO_PAD};
use nsh_core::prelude::{Callback, HttpRequest};
use regex::Regex;
use serde_json::{Map, Value, json};
use unicode_normalization::UnicodeNormalization;

use crate::{
    auth::Session,
    backcompat,
    database::SyncResume,
    http, merge,
    sync::{SyncProgress, report},
    truthy,
    urls::{COLLECTIONS_QUERY, DISPLAY_CATALOG, PLAY, PLAY_REFERER},
};

const MARKET: &str = "US";

// shortcut: both generations share the 360 package prefix, update these Store IDs when the original Xbox catalog expands.
const ORIGINAL_XBOX: &[&str] = &[
    "9MX4QJ415BCV",
    "9MZ08F46GC5Z",
    "9MZ93MFG08SR",
    "9N0RPHXHHM4T",
    "9N167659F1GG",
    "9N2KKPLP5G0G",
    "9N51S9QZMSB6",
    "9NFC6HB55Z2G",
    "9NH8V72VTJ5K",
    "9NJBX726M8J9",
    "9NKMR9BW2G2K",
    "9NLQMZP1CVTV",
    "9NM7PHG3FH42",
    "9NN3VX0L45VL",
    "9NP7Q2SSS81W",
    "9NTGH3ZZ3PX3",
    "9P3L7ZQDFJS5",
    "9P8MQ0X518GC",
    "9PF8WJTVFDFL",
    "9PGJX8S0ZXD9",
    "9PHCKKLP981Q",
    "9PMVZJS9ZBV0",
    "BPF0679N8FFN",
    "BPK3L1W8N5GW",
    "BPV56ZX2B8PJ",
    "BQ4GD4LDGLTB",
    "BQR5K462GR3M",
    "BRG51C5MWFSG",
    "BRJB0RMH33T2",
    "BS7CR1KN2W1H",
    "BS7SQNNRB28W",
    "BS8LFD7729CL",
    "BSRKCPSS0QTD",
    "BT3QT07V2TGC",
    "BTCS0LP052HL",
    "BTFJZ37GDLKK",
    "BTHC2G28X9H4",
    "BVFB8CBS75R6",
    "BW1PR6CD4S5Z",
    "BW6GCCJ41VM6",
    "BWV6WF6XMFZX",
    "BX3K6CDNQK97",
    "BX5CP6DSFW55",
    "BXV0G44K5JVM",
    "BXVCFBJBNS17",
    "BZSWRLXJM182",
    "C01MSK2X5HPQ",
    "C02H769DRLQX",
    "C0KB8NGFN0TS",
    "C12N0W3G401J",
    "C17KKS83S9GS",
    "C2P985H1H42H",
    "C3BGK0R0KP38",
    "C3DR0Z8LB53L",
    "C3LNP2Q4422J",
    "C3R4Z5101DZ4",
    "C40FNR9XDVK5",
    "C46H5R7GT7X9",
    "C4B8XR1LCXR5",
    "C4HZPD19R8B8",
    "C4ZP7QZGKC7D",
    "C5HHPG1TXDNG",
];

fn site(request: HttpRequest) -> HttpRequest {
    request
        .header("Origin", PLAY)
        .header("Referer", PLAY_REFERER)
}

pub(crate) fn store_request(
    request: HttpRequest,
    session: &Session,
) -> Result<HttpRequest, String> {
    let mut bytes = [0; 12];
    getrandom::fill(&mut bytes).map_err(|_| "auth.start")?;
    Ok(site(request)
        .header("Authorization", &session.mp)
        .header("MS-CV", format!("{}.1", STANDARD_NO_PAD.encode(bytes)))
        .header("Accept", "application/json"))
}

pub(crate) async fn xbox_json(request: HttpRequest) -> Result<Value, String> {
    match http::json(request).await {
        Err(reason) if matches!(reason.as_str(), "Invalid JSON response" | "HTTP 206") => {
            Err("sync.incomplete".into())
        }
        Err(reason) if !reason.starts_with("HTTP ") => Err("auth.offline".into()),
        result => result,
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn catalog_objects(value: &Value) -> Result<&[Value], String> {
    match value {
        Value::Null => Ok(&[]),
        Value::Array(items) if items.iter().all(Value::is_object) => Ok(items),
        _ => Err("sync.incomplete".into()),
    }
}

fn first<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .filter_map(|key| value.get(*key))
        .find(|value| truthy(value))
}

pub(crate) fn product_id(value: &Value) -> Result<String, String> {
    store_id(value.as_str().ok_or("sync.incomplete")?)
}

fn store_id(id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("sync.incomplete".into());
    }
    Ok(id.to_ascii_uppercase())
}

pub(crate) fn sku_id(value: &Value) -> Result<Option<String>, String> {
    if value.is_null() || value == "" {
        return Ok(None);
    }
    product_id(value).map(Some)
}

fn collect_page(
    grants: &mut Map<String, Value>,
    response: &Value,
) -> Result<Option<String>, String> {
    let items = response["items"].as_array().ok_or("sync.incomplete")?;
    for item in items {
        let kind = item["productKind"].as_str().ok_or("sync.incomplete")?;
        if !matches!(kind, "Game" | "Durable" | "Consumable")
            || item["status"].as_str().ok_or("sync.incomplete")? != "Active"
            || item["isTrial"] == true
            || item["isDemo"] == true
            || matches!(
                item["skuType"].as_str(),
                Some("Trial" | "Demo" | "Subscription")
            )
            || matches!(
                item["acquisitionType"].as_str(),
                Some("Recurring" | "GamePass")
            )
            || item["isGamePass"] == true
        {
            continue;
        }
        let id = product_id(&item["productId"])?;
        if id.starts_with("CFQ7TTC0") {
            continue;
        }
        let gold = item["licensingRequired"] == true;
        if grants
            .get(&id)
            .is_some_and(|prior| prior["gold"] != true || gold)
        {
            continue;
        }
        grants.insert(
            id,
            json!({
                "kind":kind, "gold":gold,
                "titleId":crate::history::title_id(&item["productTitleId"]),
                "acquired":item["acquiredDate"].as_str(),
            }),
        );
    }
    match &response["continuationToken"] {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) => Ok(Some(s.clone())),
        _ => Err("sync.incomplete".into()),
    }
}

pub(crate) fn image(images: &Value) -> Option<String> {
    for (purpose, width) in [
        ("BoxArt", 0),
        ("Tile", 300),
        ("Tile", 0),
        ("Poster", 0),
        ("Logo", 0),
    ] {
        let candidate = array(images).iter().find(|image| {
            image["ImagePurpose"] == purpose
                && (width == 0 || image["Width"].as_i64() == Some(width))
        });
        if let Some(uri) = candidate
            .and_then(|image| image["Uri"].as_str())
            .filter(|uri| !uri.is_empty())
        {
            return Some(if uri.starts_with("//") {
                format!("https:{uri}")
            } else {
                uri.to_owned()
            });
        }
    }
    None
}

pub(crate) fn locale_parts(locale: &str) -> Option<(String, String)> {
    let parts: Vec<_> = locale.split('-').collect();
    let language = parts.first()?.to_ascii_lowercase();
    if !(2..=8).contains(&language.len())
        || !language.bytes().all(|byte| byte.is_ascii_alphabetic())
        || parts.iter().skip(1).any(|part| {
            part.is_empty()
                || part.len() > 8
                || !part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
    {
        return None;
    }
    let explicit = parts
        .iter()
        .skip(1)
        .find(|part| part.len() == 4 && part.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .map(|part| part.to_ascii_lowercase());
    let region = parts
        .iter()
        .skip(1)
        .find(|part| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .map(|part| part.to_ascii_lowercase());
    // shortcut: likely scripts cover common Xbox locales, use CLDR data for complete BCP 47 matching.
    let script = explicit.unwrap_or_else(|| {
        match language.as_str() {
            "zh" if matches!(region.as_deref(), Some("tw" | "hk" | "mo")) => "hant",
            "zh" => "hans",
            "ja" => "jpan",
            "ko" => "kore",
            "ru" | "uk" | "bg" | "be" | "mk" | "sr" | "kk" | "ky" => "cyrl",
            "ar" | "fa" | "ur" | "ps" => "arab",
            "el" => "grek",
            "he" => "hebr",
            "th" => "thai",
            "hi" | "mr" | "ne" => "deva",
            "bn" => "beng",
            "ta" => "taml",
            "te" => "telu",
            _ => "latn",
        }
        .to_owned()
    });
    Some((language, script))
}

pub(crate) fn supported_language<'a>(languages: &Value, locale: &'a str) -> Option<&'a str> {
    // Related languages are a reading hint only. Never use them to select store translations.
    const RELATED: &[&[&str]] = &[
        &["tr", "az"],
        &["cs", "sk"],
        &["id", "ms"],
        &["bs", "hr", "sr"],
        &["no", "nb", "nn", "da", "sv"],
    ];
    let tags = languages.as_array().filter(|tags| !tags.is_empty())?;
    let (language, script) = locale_parts(locale)?;
    let related = RELATED
        .iter()
        .find(|group| group.contains(&language.as_str()));
    let mut alternative = None;
    for tag in tags.iter().filter_map(Value::as_str) {
        let base = tag.split('-').next().unwrap_or_default();
        if base.eq_ignore_ascii_case(&language) {
            if let Some((_, available)) = locale_parts(tag) {
                if available == script {
                    return Some(locale);
                }
                if language == "zh" {
                    alternative = match available.as_str() {
                        "hant" => Some("zh-Hant"),
                        "hans" => Some("zh-Hans"),
                        _ => alternative,
                    };
                }
            }
        } else if alternative.is_none()
            && let Some(group) = related
            && let Some(&code) = group.iter().find(|code| code.eq_ignore_ascii_case(base))
            && locale_parts(tag).is_some_and(|(_, available)| available == script)
        {
            alternative = Some(code);
        }
    }
    alternative
}

pub(crate) fn sku_languages(sku: &Value, region: Option<&str>) -> BTreeSet<String> {
    let properties = array(&sku["MarketProperties"]);
    let mut applicable = properties
        .iter()
        .filter(|entry| {
            region.is_none_or(|region| {
                entry["Markets"]
                    .as_array()
                    .is_none_or(|markets| markets.iter().any(|v| v == region))
            })
        })
        .peekable();
    if !properties.is_empty() && applicable.peek().is_none() {
        return BTreeSet::new();
    }
    let declared = applicable.flat_map(|market| array(&market["SupportedLanguages"]));
    let packaged = array(&sku["Properties"]["Packages"])
        .iter()
        .flat_map(|package| array(&package["Languages"]));
    declared
        .chain(packaged)
        .filter_map(Value::as_str)
        .map(|tag| tag.trim().to_ascii_lowercase().replace('_', "-"))
        .filter(|tag| tag != "neutral" && locale_parts(tag).is_some())
        .collect()
}

fn has_script(value: &str, script: &str) -> bool {
    value.chars().any(|character| {
        let value = character as u32;
        let han = (0x3400..=0x9fff).contains(&value)
            || (0xf900..=0xfaff).contains(&value)
            || (0x20000..=0x323af).contains(&value);
        match script {
            "hans" | "hant" | "hani" => han,
            "jpan" => {
                han || (0x3040..=0x30ff).contains(&value) || (0xff65..=0xff9f).contains(&value)
            }
            "kore" => {
                (0x1100..=0x11ff).contains(&value)
                    || (0x3130..=0x318f).contains(&value)
                    || (0xac00..=0xd7af).contains(&value)
            }
            "cyrl" => {
                (0x0400..=0x052f).contains(&value)
                    || (0x2de0..=0x2dff).contains(&value)
                    || (0xa640..=0xa69f).contains(&value)
            }
            "arab" => {
                (0x0600..=0x06ff).contains(&value)
                    || (0x0750..=0x077f).contains(&value)
                    || (0x08a0..=0x08ff).contains(&value)
            }
            "grek" => (0x0370..=0x03ff).contains(&value) || (0x1f00..=0x1fff).contains(&value),
            "hebr" => (0x0590..=0x05ff).contains(&value),
            "thai" => (0x0e00..=0x0e7f).contains(&value),
            "deva" => (0x0900..=0x097f).contains(&value),
            "beng" => (0x0980..=0x09ff).contains(&value),
            "taml" => (0x0b80..=0x0bff).contains(&value),
            "telu" => (0x0c00..=0x0c7f).contains(&value),
            _ => false,
        }
    })
}

fn platforms(product: &Value, skus: &[Value]) -> Vec<&'static str> {
    let properties = &product["Properties"];
    let original = product["ProductId"].as_str().is_some_and(|id| {
        ORIGINAL_XBOX
            .iter()
            .any(|known| id.eq_ignore_ascii_case(known))
    });
    if !original
        && properties["PackageFamilyName"]
            .as_str()
            .is_some_and(|s| s.starts_with("Xbox360BackwardCompatibil."))
    {
        return vec!["Xbox360"];
    }
    let mut windows = false;
    let mut xbox = false;
    for dependency in skus
        .iter()
        .filter(|v| v["Sku"]["Properties"]["IsTrial"] != true)
        .flat_map(|v| array(&v["Sku"]["Properties"]["Packages"]))
        .flat_map(|p| array(&p["PlatformDependencies"]))
    {
        match dependency["PlatformName"].as_str() {
            Some("Windows.Desktop" | "Windows.Universal") => windows = true,
            Some("Windows.Xbox") => xbox = true,
            _ => (),
        }
    }
    let mut devices = Vec::new();
    if windows {
        devices.push("PC");
    }
    if original {
        devices.push("XboxOriginal");
    } else if xbox {
        let generations = array(&properties["XboxConsoleGenCompatible"]);
        let one = generations.iter().any(|v| v == "ConsoleGen8");
        let series = generations.iter().any(|v| v == "ConsoleGen9");
        if one {
            devices.push("XboxOne");
        }
        if series {
            devices.push("XboxSeries");
        }
        if !one && !series {
            devices.push("Xbox");
        }
    }
    devices
}

pub(crate) fn localized_property<'a>(
    props: &'a [Value],
    locale: &str,
    target: &(String, String),
) -> Option<&'a Value> {
    props
        .iter()
        .find(|property| {
            property["Language"]
                .as_str()
                .is_some_and(|language| language.eq_ignore_ascii_case(locale))
        })
        .or_else(|| {
            props.iter().find(|property| {
                property["Language"]
                    .as_str()
                    .and_then(locale_parts)
                    .as_ref()
                    == Some(target)
            })
        })
}

/// Media fallback order: exact locale, nearby locale, English, then neutral.
pub(crate) fn media_locales(locale: &str) -> Vec<String> {
    let mut locales = vec![locale.to_owned()];
    if let Some(target) = locale_parts(locale)
        && let Some(nearby) = nearby_locale(&target)
        && !locales.iter().any(|l| l.eq_ignore_ascii_case(nearby))
    {
        locales.push(nearby.to_owned());
    }
    for fallback in ["en-US", "neutral"] {
        if !locales.iter().any(|l| l.eq_ignore_ascii_case(fallback)) {
            locales.push(fallback.to_owned());
        }
    }
    locales
}

pub(crate) fn media_property<'a>(props: &'a [Value], locale: &str) -> Option<&'a Value> {
    if locale.eq_ignore_ascii_case("neutral") {
        return props
            .iter()
            .find(|p| p["Language"].is_null() || p["Language"] == "neutral");
    }
    localized_property(props, locale, &locale_parts(locale)?)
}

fn looks_like_description(text: &str) -> bool {
    // shortcut: ShortTitle can contain ad copy, use a dedicated localized name if the catalog adds one.
    static PROSE: OnceLock<Regex> = OnceLock::new();
    let prose = PROSE.get_or_init(|| {
        Regex::new(
            r"(?x) [\r\n\x85\p{Zl}\p{Zp}]
                 | \p{Sentence_Terminal}[\p{Pe}\p{Pf}]*$
                 | \p{Nd}\s*[\p{Dash}~～〜]\s*\p{Nd}",
        )
        .unwrap()
    });
    let text = text.trim();
    text.chars().count() > 64 || text.split_whitespace().count() > 10 || prose.is_match(text)
}

// Short game names are often mentioned verbatim in the store description.
const MIN_EXCERPT: usize = 10;

fn excerpt_chars(text: &str) -> impl Iterator<Item = char> {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
}

pub(crate) fn needs_title_check(name: &str, lang: &str) -> bool {
    locale_parts(lang).is_some_and(|(_, script)| has_script(name, &script))
        && (looks_like_description(name) || excerpt_chars(name).nth(MIN_EXCERPT - 1).is_some())
}

fn description_excerpt(property: &Value, short: &str) -> bool {
    let title: Vec<_> = excerpt_chars(short).collect();
    if title.len() < MIN_EXCERPT {
        return false;
    }
    let mut descriptions = ["ShortDescription", "ProductDescription"]
        .into_iter()
        .filter_map(|key| property[key].as_str());
    static QUOTED: OnceLock<Regex> = OnceLock::new();
    let quoted = QUOTED.get_or_init(|| {
        Regex::new(r#"[\p{Ps}\p{Pi}"]([^\p{Ps}\p{Pe}\p{Pi}\p{Pf}"\r\n]+)[\p{Pe}\p{Pf}"]"#).unwrap()
    });
    if descriptions.clone().any(|text| {
        quoted
            .captures_iter(text)
            .any(|m| excerpt_chars(&m[1]).eq(title.iter().copied()))
    }) {
        return false;
    }
    descriptions.any(|description| {
        // A zero first column lets the edit-distance match start anywhere in the description.
        let mut row: Vec<_> = (0..=title.len()).collect();
        excerpt_chars(description).any(|ch| {
            let mut diagonal = 0;
            for (i, &expected) in title.iter().enumerate() {
                let above = row[i + 1];
                row[i + 1] = (diagonal + usize::from(expected != ch)).min(1 + above.min(row[i]));
                diagonal = above;
            }
            row[title.len()] <= title.len() / 10
        })
    })
}

fn localized_short_title<'a>(property: &'a Value, script: &str) -> Option<&'a str> {
    let short = property["ShortTitle"].as_str()?.trim();
    if short.is_empty() || garbled(short) || (script != "latn" && !has_script(short, script)) {
        return None;
    }
    let confirmed = ["SortTitle", "VoiceTitle", "FriendlyTitle"]
        .iter()
        .any(|key| property[key].as_str().map(str::trim) == Some(short));
    (confirmed || (!looks_like_description(short) && !description_excerpt(property, short)))
        .then_some(short)
}

pub(crate) fn release_date(markets: &[Value]) -> Option<&str> {
    markets
        .iter()
        .find_map(|market| crate::auth::text(&market["OriginalReleaseDate"]))
        .map(str::trim)
}

pub(crate) fn garbled(text: &str) -> bool {
    text.contains(char::REPLACEMENT_CHARACTER)
        || text.split_once("???").is_some_and(|(before, after)| {
            before.is_empty() || before.ends_with(char::is_whitespace) || !after.trim().is_empty()
        })
}

pub(crate) fn nearby_locale(target: &(String, String)) -> Option<&'static str> {
    match (target.0.as_str(), target.1.as_str()) {
        ("zh", "hans") => Some("zh-TW"),
        ("zh", "hant") => Some("zh-CN"),
        ("pt", _) => Some("pt-PT"),
        ("es", _) => Some("es-MX"),
        ("fr", _) => Some("fr-CA"),
        ("en", _) => Some("en-GB"),
        _ => None,
    }
}

fn title<'a>(property: &'a Value, script: &str) -> Option<&'a str> {
    let name = crate::auth::text(&property["ProductTitle"]);
    if (name.is_some_and(garbled) || (script != "latn" && !has_script(name.unwrap_or(""), script)))
        && let Some(short) = localized_short_title(property, script)
    {
        return Some(short);
    }
    name
}

pub(crate) fn description(property: &Value) -> Option<&str> {
    let long = crate::auth::text(&property["ProductDescription"]);
    long.filter(|s| !garbled(s))
        .or_else(|| crate::auth::text(&property["ShortDescription"]))
        .or(long)
}

#[derive(Clone, Copy)]
enum TextField {
    Title,
    Description,
}

impl TextField {
    fn read<'a>(self, property: &'a Value, script: &str) -> Option<&'a str> {
        match self {
            Self::Title => title(property, script),
            Self::Description => description(property),
        }
    }
}

// Only corrupt fields may borrow a different translation. Keep the original artwork and metadata.
fn resolve<'a>(
    props: &'a [Value],
    property: &'a Value,
    target: &(String, String),
    field: TextField,
    fallbacks: &[&str],
) -> Option<&'a str> {
    let value = field.read(property, &target.1)?;
    if !garbled(value) {
        return Some(value);
    }
    for parts in
        std::iter::once(target.clone()).chain(fallbacks.iter().filter_map(|l| locale_parts(l)))
    {
        for other in props {
            if other["Language"].as_str().and_then(locale_parts).as_ref() == Some(&parts)
                && let Some(text) = field.read(other, &parts.1).filter(|s| !garbled(s))
            {
                return Some(text);
            }
        }
    }
    None
}

pub(crate) fn localized_description<'a>(
    props: &'a [Value],
    property: &'a Value,
    target: &(String, String),
) -> Option<&'a str> {
    resolve(
        props,
        property,
        target,
        TextField::Description,
        nearby_locale(target).as_slice(),
    )
}

pub(crate) fn parse_catalog(
    products: &[Value],
    locale: &str,
) -> Result<Map<String, Value>, String> {
    let target = locale_parts(locale).ok_or("Invalid catalog locale")?;
    let fallbacks = fallback_locales(&target);
    let mut results = Map::new();
    for product in products {
        let id = product_id(&product["ProductId"])?;
        let props = array(&product["LocalizedProperties"]);
        let localized = localized_property(props, locale, &target);
        let cover = media_locales(locale).iter().find_map(|language| {
            media_property(props, language).and_then(|property| image(&property["Images"]))
        });
        let fallback = Value::Null;
        let property = localized
            .or_else(|| {
                props.iter().find(|property| {
                    !truthy(&property["Language"]) || property["Language"] == "neutral"
                })
            })
            .or_else(|| (locale == "en-US").then(|| props.first()).flatten())
            .unwrap_or(&fallback);
        let name = if localized.is_some() {
            resolve(props, property, &target, TextField::Title, &fallbacks)
        } else {
            crate::auth::text(&property["ProductTitle"]).filter(|s| !garbled(s))
        };
        let markets = catalog_objects(&product["MarketProperties"])?;
        let release_date = release_date(markets);
        let mut genres = Vec::new();
        for value in array(&product["Properties"]["Categories"]).iter().chain([
            &product["Properties"]["Category"],
            &product["Properties"]["Subcategory"],
        ]) {
            if let Some(genre) = crate::auth::text(value).map(str::trim)
                && !genres.contains(&genre)
            {
                genres.push(genre);
            }
        }
        let mut parent = None;
        for market in markets {
            if let Some(relation) = catalog_objects(&market["RelatedProducts"])?
                .iter()
                .find(|r| r["RelationshipType"] == "addOnParent")
            {
                parent = Some(product_id(&relation["RelatedProductId"])?);
                break;
            }
        }
        let skus = catalog_objects(&product["DisplaySkuAvailabilities"])?;
        let mut bundles = Vec::new();
        let mut sku_devices = Map::new();
        let mut languages = BTreeSet::new();
        let mut by_sku = Map::new();
        for availability in skus {
            let sku = &availability["Sku"];
            let sku_id = sku_id(&sku["SkuId"])?;
            if let Some(id) = &sku_id {
                let devices = if sku["Properties"]["IsTrial"] == true {
                    Value::Null
                } else {
                    json!(platforms(product, std::slice::from_ref(availability)))
                };
                sku_devices.insert(id.clone(), devices);
            }
            if sku["Properties"]["IsTrial"] == true {
                continue;
            }
            let supported = sku_languages(sku, None);
            if let Some(id) = &sku_id {
                by_sku.insert(id.clone(), json!(supported));
            }
            languages.extend(supported);
            for part in catalog_objects(&sku["Properties"]["BundledSkus"])? {
                let child = product_id(&part["BigId"])?;
                bundles.push(json!({"id":child, "skuId":sku_id}));
            }
        }
        results.insert(
            id,
            json!({
                "name": name, "parent":parent, "bundles":bundles,
                "titleId": array(&product["AlternateIds"]).iter()
                    .find(|item| item["IdType"] == "XboxTitleId")
                    .and_then(|item| crate::history::title_id(&item["Value"])),
                "devices": platforms(product, skus), "skuDevices": (!skus.is_empty()).then_some(sku_devices),
                "supportedLanguages": languages, "skuLanguages": by_sku,
                "demo": product["Properties"]["IsDemo"] == true || (!skus.is_empty() &&
                    skus.iter().all(|s| s["Sku"]["Properties"]["IsTrial"] == true)),
                "img": cover,
                "kind": first(product, &["ProductKind", "ProductType"]),
                "genres": genres,
                "developer": crate::auth::text(&property["DeveloperName"]).map(str::trim),
                "publisher": crate::auth::text(&property["PublisherName"]).map(str::trim),
                "releaseDate": release_date,
            }),
        );
    }
    Ok(results)
}

async fn request_products(query: &str, locale: &str) -> Result<Vec<Value>, String> {
    let languages = if locale.eq_ignore_ascii_case("en-US") {
        "en-us,neutral".to_owned()
    } else {
        format!("{},en-us,neutral", locale.to_ascii_lowercase())
    };
    let url = format!("{DISPLAY_CATALOG}/products{query}&market={MARKET}&languages={languages}");
    let mut response = xbox_json(site(
        HttpRequest::get(url).header("Accept", "application/json"),
    ))
    .await?;
    if response["HasMorePages"] == true {
        return Err("sync.incomplete".into());
    }
    let Value::Array(products) = response["Products"].take() else {
        return Err("sync.incomplete".into());
    };
    Ok(products)
}

async fn fetch_products(ids: &[String], locale: &str) -> Result<Vec<Value>, String> {
    let query = ids
        .iter()
        .map(|id| http::encode(id))
        .collect::<Vec<_>>()
        .join(",");
    let products = request_products(&format!("?bigIds={query}"), locale).await?;
    for product in &products {
        let id = product["ProductId"].as_str().ok_or("sync.incomplete")?;
        if !ids
            .iter()
            .any(|requested| id.eq_ignore_ascii_case(requested))
        {
            return Err("sync.incomplete".into());
        }
    }
    Ok(products)
}

fn fallback_locales(target: &(String, String)) -> Vec<&'static str> {
    nearby_locale(target)
        .into_iter()
        .chain((target.0 != "en").then_some("en-US"))
        .collect()
}

pub(crate) fn game_skus(game: &Value) -> &[Value] {
    match array(&game["skuIds"]) {
        [] if game["skuId"].is_string() => std::slice::from_ref(&game["skuId"]),
        ids => ids,
    }
}

// A short SKU identifies an edition within one product. Store IDs can also be ProductId/SkuId.
pub(crate) fn has_sku(game: &Value, sku: &str) -> bool {
    !sku.is_empty()
        && game_skus(game).iter().filter_map(Value::as_str).any(|raw| {
            let id = match raw.split_once('/') {
                Some((product, id))
                    if game["productId"]
                        .as_str()
                        .is_some_and(|p| p.eq_ignore_ascii_case(product)) =>
                {
                    id
                }
                Some(_) => return false,
                None => raw,
            };
            id.eq_ignore_ascii_case(sku)
        })
}

fn refresh_ids(game: &Value) -> Result<(Option<String>, BTreeSet<String>), String> {
    let mut product = game["productId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(store_id)
        .transpose()?;
    let mut skus = BTreeSet::new();
    for raw in game_skus(game) {
        let raw = raw.as_str().ok_or("sync.incomplete")?;
        if raw.is_empty() {
            continue;
        }
        let sku = if let Some((id, sku)) = raw.split_once('/') {
            let id = store_id(id)?;
            if product.as_ref().is_some_and(|p| *p != id) {
                return Err("sync.incomplete".into());
            }
            product = Some(id);
            sku
        } else {
            raw
        };
        skus.insert(store_id(sku)?);
    }
    if product.is_none()
        && !skus.is_empty()
        && let Some(id) = game["id"].as_str().and_then(|s| s.strip_prefix("p:"))
    {
        product = Some(store_id(id)?);
    }
    Ok((product, skus))
}

pub(crate) async fn refresh_product(game: &Value, locale: &str) -> Result<Value, String> {
    let (product, skus) = refresh_ids(game)?;
    let mut products = if let Some(id) = product {
        if skus.is_empty() {
            fetch_products(&[id], locale).await?
        } else {
            let ids = skus
                .iter()
                .map(|sku| format!("{id}/{sku}"))
                .collect::<Vec<_>>()
                .join(",");
            let products = request_products(&format!("?bigIds={ids}"), locale).await?;
            for p in &products {
                if product_id(&p["ProductId"])? != id {
                    return Err("sync.incomplete".into());
                }
            }
            products
        }
    } else {
        let title = crate::history::title_id(&game["titleId"]).ok_or("sync.incomplete")?;
        let query = format!("/lookup?alternateId=XboxTitleId&value={title}&fieldsTemplate=Details");
        let mut products = request_products(&query, locale).await?;
        products.retain(|p| {
            first(p, &["ProductKind", "ProductType"]).is_some_and(|kind| kind == "Game")
                && p["Properties"]["IsDemo"] != true
                && array(&p["AlternateIds"]).iter().any(|item| {
                    item["IdType"] == "XboxTitleId"
                        && crate::history::title_id(&item["Value"]).as_ref() == Some(&title)
                })
        });
        if products.len() != 1 {
            return Err("sync.incomplete".into());
        }
        product_id(&products[0]["ProductId"])?;
        products
    };
    if !skus.is_empty() {
        select_skus(&mut products, skus)?;
    }
    if products.len() != 1 {
        return Err("sync.incomplete".into());
    }
    fill_translations(&mut products, locale).await?;
    Ok(products.remove(0))
}

// DisplayCatalog can return a separate copy of the same product for each requested SKU.
fn select_skus(products: &mut Vec<Value>, mut pending: BTreeSet<String>) -> Result<(), String> {
    let mut selected = Vec::new();
    for product in products.iter_mut() {
        let id = product_id(&product["ProductId"])?;
        let Value::Array(offers) = product["DisplaySkuAvailabilities"].take() else {
            return Err("sync.incomplete".into());
        };
        for offer in offers {
            let sku = &offer["Sku"];
            if sku["Properties"]["IsTrial"] != true && pending.remove(&product_id(&sku["SkuId"])?) {
                if !sku["ProductId"].is_null() && product_id(&sku["ProductId"])? != id {
                    return Err("sync.incomplete".into());
                }
                selected.push(offer);
            }
        }
    }
    if !pending.is_empty() {
        return Err("sync.incomplete".into());
    }
    products.truncate(1);
    products[0]["DisplaySkuAvailabilities"] = Value::Array(selected);
    Ok(())
}

pub(crate) async fn catalog_products(ids: &[String], locale: &str) -> Result<Vec<Value>, String> {
    let mut products = fetch_products(ids, locale).await?;
    fill_translations(&mut products, locale).await?;
    Ok(products)
}

async fn fill_translations(products: &mut [Value], locale: &str) -> Result<(), String> {
    let target = locale_parts(locale).ok_or("Invalid catalog locale")?;
    // DisplayCatalog may return just one locale even when several were requested.
    let fallbacks = fallback_locales(&target);
    for (i, language) in fallbacks.iter().enumerate() {
        let mut damaged = Vec::new();
        for product in products.iter() {
            let props = array(&product["LocalizedProperties"]);
            let Some(primary) = localized_property(props, locale, &target) else {
                continue;
            };
            let text_damaged =
                [TextField::Title, TextField::Description]
                    .into_iter()
                    .any(|field| {
                        field.read(primary, &target.1).is_some_and(garbled)
                            && resolve(props, primary, &target, field, &fallbacks[..=i]).is_none()
                    });
            // English catalogs are already the final fallback; do not probe en-GB for media.
            let media_missing = target.0 != "en" && crate::media::missing_media(props, locale);
            if text_damaged || media_missing {
                damaged.push(product_id(&product["ProductId"])?);
            }
        }
        if damaged.is_empty() {
            break;
        }
        let Ok(extra) = fetch_products(&damaged, language).await else {
            continue;
        };
        for mut other in extra {
            let id = other["ProductId"].as_str().unwrap();
            if let Some(product) = products
                .iter_mut()
                .find(|p| p["ProductId"].as_str().unwrap().eq_ignore_ascii_case(id))
                && let Some(props) = product["LocalizedProperties"].as_array_mut()
                && let Some(more) = other["LocalizedProperties"].as_array_mut()
            {
                for entry in more.drain(..) {
                    let tag = entry["Language"].as_str();
                    if !props.iter().any(|p| p["Language"].as_str() == tag) {
                        props.push(entry);
                    }
                }
            }
        }
    }
    Ok(())
}

async fn catalog_page(
    ids: &[String],
    locale: &str,
    resume: Option<&SyncResume>,
) -> Result<Map<String, Value>, String> {
    let key = format!("catalog/{locale}/{}", ids.join(","));
    if let Some(resume) = resume
        && let Some(Value::Object(entries)) = resume.get(&key).await?
    {
        return Ok(entries);
    }
    let request = crate::media::generation();
    let products = catalog_products(ids, locale).await?;
    let catalog = parse_catalog(&products, locale)?;
    if let Err(error) = crate::media::remember(&products, locale, request).await {
        eprintln!("Xbox Library media cache: {error}");
    }
    if let Some(resume) = resume
        && (ids.len() > 1 || !catalog.is_empty())
    {
        resume.put(&key, json!(catalog)).await?;
    }
    Ok(catalog)
}

pub(crate) async fn catalog(
    ids: &[String],
    locale: &str,
    sync: Option<(&Callback<SyncProgress>, &str, &SyncResume)>,
) -> Result<Map<String, Value>, String> {
    let mut result = Map::new();
    let resume = sync.map(|(_, _, resume)| resume);
    for (i, chunk) in ids.chunks(20).enumerate() {
        if let Some((progress, stage, _)) = sync {
            report(progress, stage, i * 20, ids.len());
        }
        result.extend(catalog_page(chunk, locale, resume).await?);
        if chunk.len() > 1 && locale == "en-US" {
            for id in chunk {
                if !result.contains_key(id) {
                    result.extend(catalog_page(std::slice::from_ref(id), locale, resume).await?);
                }
            }
        }
    }
    Ok(result)
}

async fn collections(
    session: &Session,
    progress: &Callback<SyncProgress>,
    resume: &SyncResume,
) -> Result<Map<String, Value>, String> {
    let mut body = json!({
        "maxPageSize": 1000, "excludeDuplicates": true, "market": MARKET, "validityType": "All",
        "beneficiaries": [{"identityType": "xuid", "identityValue": session.xuid, "localTicketReference": "xbox-metacritic"}],
    });
    let mut grants = Map::new();
    let mut seen = HashSet::new();
    let mut resumed_cursor = false;
    loop {
        report(progress, "collections", seen.len() + 1, 0);
        let key = format!(
            "collections/{}/{}",
            seen.len(),
            http::encode(body["continuationToken"].as_str().unwrap_or_default())
        );
        let saved = resume.get(&key).await?;
        let reused = saved.is_some();
        let response = if let Some(saved) = saved {
            saved
        } else {
            let request = store_request(
                HttpRequest::post(COLLECTIONS_QUERY, body.to_string().into_bytes()),
                session,
            )?
            .header("Content-Type", "application/json");
            match xbox_json(request).await {
                Err(reason)
                    if resumed_cursor
                        && matches!(reason.as_str(), "HTTP 400" | "HTTP 404" | "HTTP 410") =>
                {
                    resume.forget_from("collections/").await?;
                    body.as_object_mut().unwrap().remove("continuationToken");
                    seen.clear();
                    grants.clear();
                    resumed_cursor = false;
                    continue;
                }
                result => result?,
            }
        };
        let token = collect_page(&mut grants, &response)?;
        if token
            .as_ref()
            .is_some_and(|token| !seen.insert(token.clone()) || seen.len() >= 100)
        {
            return Err("sync.incomplete".into());
        }
        if !reused {
            let items: Vec<Value> = response["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| {
                    let fields = [
                        "productKind",
                        "status",
                        "isTrial",
                        "isDemo",
                        "skuType",
                        "acquisitionType",
                        "isGamePass",
                        "productId",
                        "licensingRequired",
                        "productTitleId",
                        "acquiredDate",
                    ];
                    Value::Object(
                        fields
                            .into_iter()
                            .filter_map(|field| {
                                item.get(field)
                                    .filter(|value| {
                                        value.is_boolean() || value.is_number() || value.is_string()
                                    })
                                    .map(|value| (field.to_owned(), value.clone()))
                            })
                            .collect(),
                    )
                })
                .collect();
            resume
                .put(&key, json!({"items":items, "continuationToken":token}))
                .await?;
        }
        let Some(token) = token else {
            return Ok(grants);
        };
        body["continuationToken"] = Value::String(token);
        resumed_cursor = reused;
    }
}

pub(crate) async fn owned(
    session: &Session,
    progress: &Callback<SyncProgress>,
    resume: &SyncResume,
) -> Result<merge::Inventory, String> {
    let mut grants = collections(session, progress, resume).await?;
    let (played, mut orders) =
        backcompat::add_owned(session, &mut grants, progress, resume).await?;
    let mut requested = HashSet::new();
    let mut children = HashSet::new();
    let mut direct = true;
    let mut products = Map::new();
    let mut pending: Vec<_> = grants.keys().cloned().collect();
    while !pending.is_empty() {
        let ids: Vec<_> = pending
            .iter()
            .filter(|id| requested.insert((*id).clone()))
            .cloned()
            .collect();
        let stage = if direct { "catalog" } else { "bundles" };
        products.extend(catalog(&ids, "en-US", Some((progress, stage, resume))).await?);
        let mut next = Vec::new();
        for id in pending {
            let Some(product) = products.get(&id) else {
                continue;
            };
            let grant = if direct { grants.get(&id) } else { None };
            for child in merge::parts(product, grant) {
                if !child.starts_with("CFQ7TTC0") && children.insert(child.to_owned()) {
                    next.push(child.to_owned());
                }
            }
        }
        pending = next;
        direct = false;
    }
    if products
        .values()
        .any(|product| crate::auth::text(&product["name"]).is_none())
    {
        merge::retain_catalog_names(&mut products, &crate::library::snapshot());
    }
    let mut inventory = match merge::inventory(&grants, &products) {
        Ok(inventory) => inventory,
        Err(reason) => {
            resume.forget_from("catalog/").await?;
            return Err(reason);
        }
    };
    let missing: Vec<_> = inventory
        .extras
        .iter()
        .filter_map(|extra| extra["parentProductId"].as_str())
        .filter(|id| requested.insert(id.to_string()))
        .map(str::to_owned)
        .collect();
    products.extend(catalog(&missing, "en-US", Some((progress, "bundles", resume))).await?);
    for order in &mut orders {
        for line in order["orderLineItems"].as_array_mut().unwrap() {
            if let Some(product) = line["productId"].as_str().and_then(|id| products.get(id))
                && crate::auth::text(&product["name"]).is_some()
            {
                line["title"] = product["name"].clone();
            }
        }
    }
    inventory.orders = orders;
    for extra in &mut inventory.extras {
        if let Some(parent) = extra["parentProductId"]
            .as_str()
            .and_then(|id| products.get(id))
        {
            extra["parentName"] = parent["name"].clone();
            if extra["devices"].as_array().is_none_or(Vec::is_empty) {
                let game = inventory
                    .games
                    .iter()
                    .find(|game| game["productId"] == extra["parentProductId"])
                    .unwrap_or(parent);
                extra["devices"] = game["devices"].clone();
            }
        }
    }
    report(progress, "extras", 0, 0);
    inventory.extras_unavailable = crate::igdb::classify(&mut inventory.extras, resume)
        .await
        .is_err();
    crate::history::merge(&mut inventory.games, played, &products, &grants);
    inventory.time_unavailable =
        crate::history::playtime(session, &mut inventory.games, progress, resume)
            .await
            .is_err();
    Ok(inventory)
}

#[cfg(test)]
#[path = "../tests/unit/xbox.rs"]
mod tests;
