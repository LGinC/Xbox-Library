use super::*;
use serde_json::json;

#[test]
fn damaged_chinese_descriptions_use_readable_related_language() {
    for (locale, related, description, short) in [
        ("zh-CN", "zh-Hant", "繁體介紹", "简短介绍"),
        ("zh-TW", "zh-Hans", "简体介绍", "簡短介紹"),
    ] {
        let mut product = json!({"LocalizedProperties": [
            {"Language": locale, "ProductDescription": "??Game�?????", "ShortDescription": "?????",
             "PublisherWebsiteUri": "https://studio.example/", "Images": [
                 {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/local.png"}
             ]},
            {"Language": "en-US", "ProductDescription": "English description"},
            {"Language": related, "ProductDescription": description,
             "PublisherWebsiteUri": "https://other.example/", "Images": [
                 {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/other.png"}
             ]}
        ]});
        let media = parse(&product, locale);
        assert_eq!(media.description, description, "{locale}");
        assert_eq!(media.website.as_deref(), Some("https://studio.example/"));
        assert_eq!(media.screenshots, ["https://images.xbox.com/local.png"]);

        product["LocalizedProperties"][0]["ShortDescription"] = json!(short);
        assert_eq!(parse(&product, locale).description, short, "{locale}");

        product["LocalizedProperties"][0]["ShortDescription"] = json!("?????");
        product["LocalizedProperties"][2]["ProductDescription"] = json!("?????");
        assert_eq!(
            parse(&product, locale).description,
            "English description",
            "{locale}"
        );
    }
}

#[test]
fn damaged_cached_descriptions_refresh_without_losing_offline_screenshots() {
    let mut media = StoreMedia {
        description: "Game�???".into(),
        ..Default::default()
    };
    assert!(decode(&encode(123, &media).unwrap()).is_none());
    media
        .screenshots
        .push("https://images.xbox.com/art.png".into());
    let CachedMedia(_, cached, version) = decode(&encode(123, &media).unwrap()).unwrap();
    assert_ne!(version, MEDIA_VERSION);
    assert!(cached.description.is_empty());
    assert_eq!(cached.screenshots, media.screenshots);
}

#[test]
fn features_and_ratings_work_without_localized_media() {
    let product = json!({
        "Properties":{"Attributes":[
            {"Name":"XblOnlineCoop","Minimum":2,"Maximum":6},
            {"Name":"XblOnlineCoop","Minimum":2,"Maximum":6},
            {"Name":"Capability4k","ApplicablePlatforms":["Xbox"]},
            {"Name":"120fps","ApplicablePlatforms":["Desktop","Desktop",null]},
            {"Name":"XblLocalMultiPlayer","Minimum":8,"Maximum":4},
            {"Name":"XboxLive"}, null
        ]},
        "MarketProperties":[{"OriginalReleaseDate":"2021-11-09T00:00:00Z","ContentRatings":[
            {"RatingSystem":"PEGI","RatingId":"PEGI:16","RatingDescriptors":["PEGI:BadLan"]},
            {"RatingSystem":"ESRB","RatingId":"ESRB:T","RatingDescriptors":["ESRB:Vio","ESRB:Vio",null],
             "InteractiveElements":["ESRB:UseInt"],"RatingDisclaimers":["ESRB:InGamPur"]}
        ]}]
    });
    let media = parse(&product, "zh-CN");
    assert!(!empty(&media));
    assert_eq!(media.features.len(), 4);
    assert_eq!(media.features[0].minimum, Some(2));
    assert_eq!(media.features[0].maximum, Some(6));
    assert_eq!(media.features[1].platforms, ["Xbox"]);
    assert_eq!(media.features[2].platforms, ["PC"]);
    assert_eq!(media.features[3].minimum, None);
    assert_eq!(media.release_date.as_deref(), Some("2021-11-09T00:00:00Z"));
    assert_eq!(media.age_rating.as_deref(), Some("ESRB T"));
    assert_eq!(media.warnings, ["Vio", "UseInt", "InGamPur"]);
}

#[test]
fn incomplete_ratings_fall_back_without_implying_an_all_ages_rating() {
    let product = json!({"MarketProperties":[{"MinimumUserAge":0,"ContentRatings":[
        {"RatingSystem":"ESRB","RatingId":null},
        {"RatingSystem":"PEGI","RatingId":"PEGI:12","RatingDescriptors":["PEGI:Vio"]}
    ]}]});
    let media = parse(&product, "en-US");
    assert_eq!(media.age_rating.as_deref(), Some("PEGI 12"));
    assert_eq!(media.warnings, ["Vio"]);
    let mut product = json!({"MarketProperties":[{"MinimumUserAge":16}]});
    assert_eq!(parse(&product, "en-US").age_rating.as_deref(), Some("16+"));
    product["MarketProperties"][0]["MinimumUserAge"] = json!(0);
    assert!(empty(&parse(&product, "en-US")));
}

#[test]
fn official_websites_use_https_and_fall_back_past_invalid_localized_links() {
    let product = json!({"LocalizedProperties":[
        {"Language":"zh-CN", "PublisherWebsiteUri":"javascript:alert(1)"},
        {"Language":"en-US", "PublisherWebsiteUri":" http://games.example.com/play?q=1#home "},
        {"Language":"neutral", "PublisherWebsiteUri":"https://other.example.com/"}
    ]});
    let media = parse(&product, "zh-CN");
    assert!(!empty(&media));
    assert_eq!(
        media.website.as_deref(),
        Some("https://games.example.com/play?q=1#home")
    );
    for site in ["//studio.example", "studio.example"] {
        assert_eq!(
            website(&json!(site)).as_deref(),
            Some("https://studio.example/")
        );
    }
    for bad in [
        "",
        "not a URL",
        "mailto:test@example.com",
        "file:///tmp/test",
        "data:text/html,test",
        "https://trusted.example@other.example",
        "https://localhost",
        "http://127.0.0.1/",
        "https://studio.example\\path",
        "https://bad\n.example",
        "/relative.example",
    ] {
        assert!(website(&json!(bad)).is_none(), "{bad}");
    }
}

#[test]
fn old_media_is_available_as_fallback_but_needs_a_website_refresh() {
    let old = r#"[123,{"description":"Offline","screenshots":[],"trailers":[]}]"#;
    let CachedMedia(_, media, version) = serde_json::from_str(old).unwrap();
    assert_ne!(version, MEDIA_VERSION);
    assert_eq!(media.description, "Offline");
    assert!(media.website.is_none());
    let CachedMedia(_, _, version) = serde_json::from_slice(&encode(123, &media).unwrap()).unwrap();
    assert_eq!(version, MEDIA_VERSION);
}

#[test]
fn simplified_chinese_selection_ignores_traditional_and_english_order() {
    let product = json!({"LocalizedProperties": [
        {"Language": "zh-TW", "ProductDescription": "繁體介紹"},
        {"Language": "en-US", "ProductDescription": "English description"},
        {"Language": "zh-Hans", "ProductDescription": "简体介绍"}
    ]});
    assert_eq!(parse(&product, "zh-CN").description, "简体介绍");

    let without_simplified = json!({"LocalizedProperties": [
        {"Language": "zh-TW", "ProductDescription": "繁體介紹"},
        {"Language": "en-US", "ProductDescription": "English description"}
    ]});
    assert_eq!(
        parse(&without_simplified, "zh-CN").description,
        "English description"
    );
}

#[test]
fn descriptions_preserve_lines_and_use_short_description_when_long_is_empty() {
    let product = json!({"LocalizedProperties": [{
        "Language": "zh-CN",
        "ProductDescription": "  第一行\r\n第二行\n第三行  ",
        "ShortDescription": "不应使用"
    }]});
    assert_eq!(
        parse(&product, "zh-CN").description,
        "第一行\n第二行\n第三行"
    );

    let short = json!({"LocalizedProperties": [{
        "Language": "zh-CN",
        "ProductDescription": "  ",
        "ShortDescription": "  简短介绍\r\n第二行  "
    }]});
    assert_eq!(parse(&short, "zh-CN").description, "简短介绍\n第二行");
}

#[test]
fn english_fallback_is_applied_independently_to_each_missing_field() {
    let product = json!({"LocalizedProperties": [
        {"Language": "zh-CN", "ProductDescription": "本地介绍", "CMSVideos": [
            {"VideoPurpose": "Trailer", "Uri": "https://xbox-mbr.xboxlive.com/local.mp4"}
        ]},
        {"Language": "en-US", "ProductDescription": "English description", "Images": [
            {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/english.png"}
        ], "CMSVideos": [
            {"VideoPurpose": "Trailer", "Uri": "https://xbox-mbr.xboxlive.com/english.mp4"}
        ]}
    ]});
    let media = parse(&product, "zh-CN");
    assert_eq!(media.description, "本地介绍");
    assert_eq!(media.screenshots, ["https://images.xbox.com/english.png"]);
    assert_eq!(media.trailers.len(), 1);
    assert_eq!(
        media.trailers[0].url,
        "https://xbox-mbr.xboxlive.com/local.mp4"
    );

    let missing_description = json!({"LocalizedProperties": [
        {"Language": "zh-CN", "Images": [
            {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/local.png"}
        ]},
        {"Language": "en-US", "ProductDescription": "English description", "Images": [
            {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/english.png"}
        ]}
    ]});
    let media = parse(&missing_description, "zh-CN");
    assert_eq!(media.description, "English description");
    assert_eq!(media.screenshots, ["https://images.xbox.com/local.png"]);
}

#[test]
fn screenshots_filter_purpose_duplicates_and_unsafe_urls() {
    let product = json!({"LocalizedProperties": [{"Language": "en-US", "Images": [
        {"ImagePurpose": "Screenshot", "Uri": "//store-images.s-microsoft.com/first.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://store-images.s-microsoft.com/first.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/second.png"},
        {"ImagePurpose": "BoxArt", "Uri": "https://images.xbox.com/cover.png"},
        {"ImagePurpose": "Screenshot", "Uri": "http://images.xbox.com/insecure.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://evil.example/image.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com.evil.example/image.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com@evil.example/image.png"},
        {"ImagePurpose": "Screenshot", "Uri": "https://images.xbox.com/space here.png"}
    ]}]});
    assert_eq!(
        parse(&product, "en-US").screenshots,
        [
            "https://store-images.s-microsoft.com/first.png",
            "https://images.xbox.com/second.png"
        ]
    );
}

#[test]
fn trailers_prefer_hls_then_dash_or_uri_and_accept_any_purpose() {
    let product = json!({"LocalizedProperties": [{"Language": "en-US", "CMSVideos": [
        {"VideoPurpose": "Trailer", "Caption": "  First  ",
         "HLS": "//xbox-mbr.xboxlive.com/hls.m3u8",
         "DASH": "https://xbox-mbr.xboxlive.com/unused.mpd"},
        {"VideoPurpose": "trailer", "Caption": "Second",
         "HLS": "http://xbox-mbr.xboxlive.com/insecure.m3u8",
         "DASH": "https://xbox-mbr.xboxlive.com/fallback.mpd"},
        {"VideoPurpose": "Gameplay", "HLS": "https://xbox-mbr.xboxlive.com/gameplay.m3u8"}
    ], "Videos": [
        {"VideoPurpose": "Trailer", "Uri": "https://xbox-mbr.xboxlive.com/hls.m3u8"},
        {"VideoPurpose": "Trailer", "Caption": "Third", "Uri": "https://xbox-mbr.xboxlive.com/third.mp4"},
        {"VideoPurpose": "Gameplay", "Uri": "https://xbox-mbr.xboxlive.com/ignored.mp4"},
        {"Uri": "https://xbox-mbr.xboxlive.com/no-purpose.mp4"},
        {"VideoPurpose": "Trailer", "Uri": "https://evil.example/unsafe.mp4"}
    ]}]});
    let media = parse(&product, "en-US");
    assert_eq!(
        media
            .trailers
            .iter()
            .map(|trailer| (trailer.caption.as_str(), trailer.url.as_str()))
            .collect::<Vec<_>>(),
        [
            ("First", "https://xbox-mbr.xboxlive.com/hls.m3u8"),
            ("Second", "https://xbox-mbr.xboxlive.com/fallback.mpd"),
            ("", "https://xbox-mbr.xboxlive.com/gameplay.m3u8"),
            ("Third", "https://xbox-mbr.xboxlive.com/third.mp4"),
            ("", "https://xbox-mbr.xboxlive.com/ignored.mp4"),
            ("", "https://xbox-mbr.xboxlive.com/no-purpose.mp4")
        ]
    );
}

#[test]
fn trailer_posters_allow_trusted_https_and_preserve_trailers_without_posters() {
    let product = json!({"LocalizedProperties": [{"Language": "en-US", "CMSVideos": [
        {"VideoPurpose": "Trailer", "Caption": "Protocol relative", "Uri": "https://xbox-mbr.xboxlive.com/first.mp4",
         "PreviewImage": {"Uri": "//store-images.s-microsoft.com/first.jpg"}},
        {"VideoPurpose": "Trailer", "Caption": "Insecure", "Uri": "https://xbox-mbr.xboxlive.com/second.mp4",
         "PreviewImage": {"Uri": "http://store-images.s-microsoft.com/insecure.jpg"}},
        {"VideoPurpose": "Trailer", "Caption": "Untrusted", "Uri": "https://xbox-mbr.xboxlive.com/third.mp4",
         "PreviewImage": {"Uri": "https://store-images.s-microsoft.com.evil.example/image.jpg"}},
        {"VideoPurpose": "Trailer", "Caption": "Missing", "Uri": "https://xbox-mbr.xboxlive.com/fourth.mp4"}
    ], "Videos": [
        {"VideoPurpose": "Trailer", "Caption": "HTTPS", "Uri": "https://xbox-mbr.xboxlive.com/fifth.mp4",
         "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/fifth.jpg"}}
    ]}]});
    let media = parse(&product, "en-US");
    assert_eq!(
        media
            .trailers
            .iter()
            .map(|trailer| (
                trailer.caption.as_str(),
                trailer.url.as_str(),
                trailer.poster.as_deref()
            ))
            .collect::<Vec<_>>(),
        [
            (
                "Protocol relative",
                "https://xbox-mbr.xboxlive.com/first.mp4",
                Some("https://store-images.s-microsoft.com/first.jpg")
            ),
            ("Insecure", "https://xbox-mbr.xboxlive.com/second.mp4", None),
            ("Untrusted", "https://xbox-mbr.xboxlive.com/third.mp4", None),
            ("Missing", "https://xbox-mbr.xboxlive.com/fourth.mp4", None),
            (
                "HTTPS",
                "https://xbox-mbr.xboxlive.com/fifth.mp4",
                Some("https://store-images.s-microsoft.com/fifth.jpg")
            )
        ]
    );
}

#[test]
fn later_video_duplicates_fill_only_missing_posters() {
    let product = json!({"LocalizedProperties": [{"Language": "zh-CN", "CMSVideos": [
        {"VideoPurpose": "Trailer", "Caption": "本地标题", "HLS": "//xbox-mbr.xboxlive.com/first.m3u8"},
        {"VideoPurpose": "Trailer", "Caption": "已有海报", "Uri": "https://xbox-mbr.xboxlive.com/second.mp4",
         "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/original.jpg"}}
    ], "Videos": [
        {"VideoPurpose": "Trailer", "Caption": "不替换标题", "Uri": "https://xbox-mbr.xboxlive.com/first.m3u8",
         "PreviewImage": {"Uri": "//store-images.s-microsoft.com/filled.jpg"}},
        {"VideoPurpose": "Trailer", "Caption": "不替换海报", "Uri": "https://xbox-mbr.xboxlive.com/second.mp4",
         "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/replacement.jpg"}}
    ]}]});
    let media = parse(&product, "zh-CN");
    assert_eq!(media.trailers.len(), 2);
    assert_eq!(media.trailers[0].caption, "本地标题");
    assert_eq!(
        media.trailers[0].url,
        "https://xbox-mbr.xboxlive.com/first.m3u8"
    );
    assert_eq!(
        media.trailers[0].poster.as_deref(),
        Some("https://store-images.s-microsoft.com/filled.jpg")
    );
    assert_eq!(media.trailers[1].caption, "已有海报");
    assert_eq!(
        media.trailers[1].url,
        "https://xbox-mbr.xboxlive.com/second.mp4"
    );
    assert_eq!(
        media.trailers[1].poster.as_deref(),
        Some("https://store-images.s-microsoft.com/original.jpg")
    );
}

#[test]
fn english_fallback_fills_matching_missing_poster_without_adding_or_replacing_trailers() {
    let product = json!({"LocalizedProperties": [
        {"Language": "zh-CN", "CMSVideos": [
            {"VideoPurpose": "Trailer", "Caption": "本地标题", "Uri": "https://xbox-mbr.xboxlive.com/first.mp4",
             "PreviewImage": {"Uri": "https://evil.example/invalid.jpg"}},
            {"VideoPurpose": "Trailer", "Caption": "本地已有海报", "Uri": "https://xbox-mbr.xboxlive.com/second.mp4",
             "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/local.jpg"}}
        ]},
        {"Language": "en-US", "Videos": [
            {"VideoPurpose": "Trailer", "Caption": "English title", "Uri": "https://xbox-mbr.xboxlive.com/first.mp4",
             "PreviewImage": {"Uri": "//store-images.s-microsoft.com/english.jpg"}},
            {"VideoPurpose": "Trailer", "Caption": "Different title", "Uri": "https://xbox-mbr.xboxlive.com/second.mp4",
             "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/other.jpg"}},
            {"VideoPurpose": "Trailer", "Caption": "English only", "Uri": "https://xbox-mbr.xboxlive.com/third.mp4",
             "PreviewImage": {"Uri": "https://store-images.s-microsoft.com/third.jpg"}}
        ]}
    ]});
    let media = parse(&product, "zh-CN");
    assert_eq!(media.trailers.len(), 2);
    assert_eq!(media.trailers[0].caption, "本地标题");
    assert_eq!(
        media.trailers[0].url,
        "https://xbox-mbr.xboxlive.com/first.mp4"
    );
    assert_eq!(
        media.trailers[0].poster.as_deref(),
        Some("https://store-images.s-microsoft.com/english.jpg")
    );
    assert_eq!(media.trailers[1].caption, "本地已有海报");
    assert_eq!(
        media.trailers[1].url,
        "https://xbox-mbr.xboxlive.com/second.mp4"
    );
    assert_eq!(
        media.trailers[1].poster.as_deref(),
        Some("https://store-images.s-microsoft.com/local.jpg")
    );
}

#[test]
fn dynamic_media_keeps_original_hls_and_dash_urls_for_on_demand_probing() {
    let product = json!({"LocalizedProperties": [{"Language": "en-US", "CMSVideos": [{
        "VideoPurpose": "Trailer",
        "Caption": "Preview",
        "HLS": "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/preview/master.m3u8?token=a%2Fb&quality=high",
        "DASH": "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/preview/stream.mpd?token=c%2Fd&quality=high"
    }]}]});
    let media = parse(&product, "en-US");
    assert_eq!(media.trailers.len(), 1);
    assert_eq!(media.trailers[0].caption, "Preview");
    assert_eq!(
        media.trailers[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/preview/master.m3u8?token=a%2Fb&quality=high"
    );
    assert_eq!(
        media.trailers[0].dash.as_deref(),
        Some(
            "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/preview/stream.mpd?token=c%2Fd&quality=high"
        )
    );
}

#[test]
fn dash_requires_a_distinct_safe_alternative_to_hls() {
    let product = json!({"LocalizedProperties": [{"Language": "en-US", "CMSVideos": [
        {"VideoPurpose": "Trailer", "Caption": "Duplicate",
         "HLS": "//xbox-mbr.xboxlive.com/same.m3u8", "DASH": "https://xbox-mbr.xboxlive.com/same.m3u8"},
        {"VideoPurpose": "Trailer", "Caption": "Untrusted",
         "HLS": "https://xbox-mbr.xboxlive.com/untrusted.m3u8", "DASH": "https://evil.example/stream.mpd"},
        {"VideoPurpose": "Trailer", "Caption": "Insecure",
         "HLS": "https://xbox-mbr.xboxlive.com/insecure.m3u8", "DASH": "http://xbox-mbr.xboxlive.com/insecure.mpd"},
        {"VideoPurpose": "Trailer", "Caption": "DASH only",
         "DASH": "https://xbox-mbr.xboxlive.com/only.mpd"},
        {"VideoPurpose": "Trailer", "Caption": "Invalid HLS",
         "HLS": "https://evil.example/master.m3u8", "DASH": "https://xbox-mbr.xboxlive.com/fallback.mpd"}
    ]}]});
    let media = parse(&product, "en-US");
    assert_eq!(
        media
            .trailers
            .iter()
            .map(|trailer| (
                trailer.caption.as_str(),
                trailer.url.as_str(),
                trailer.dash.as_deref()
            ))
            .collect::<Vec<_>>(),
        [
            ("Duplicate", "https://xbox-mbr.xboxlive.com/same.m3u8", None),
            (
                "Untrusted",
                "https://xbox-mbr.xboxlive.com/untrusted.m3u8",
                None
            ),
            (
                "Insecure",
                "https://xbox-mbr.xboxlive.com/insecure.m3u8",
                None
            ),
            ("DASH only", "https://xbox-mbr.xboxlive.com/only.mpd", None),
            (
                "Invalid HLS",
                "https://xbox-mbr.xboxlive.com/fallback.mpd",
                None
            )
        ]
    );
}

#[test]
fn hero_trailers_are_collected_with_localized_captions() {
    let product = json!({"LocalizedProperties": [
        {"Language": "zh-CN", "CMSVideos": [
            {"VideoPurpose": "HeroTrailer", "Caption": "战役预告",
             "HLS": "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/campaign.m3u8"},
            {"VideoPurpose": "trailer", "Caption": "多人预告",
             "HLS": "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/multi.m3u8"}
        ]}
    ]});
    let media = parse(&product, "zh-CN");
    assert_eq!(
        media
            .trailers
            .iter()
            .map(|t| (t.caption.as_str(), t.url.as_str()))
            .collect::<Vec<_>>(),
        [
            (
                "战役预告",
                "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/campaign.m3u8"
            ),
            (
                "多人预告",
                "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/multi.m3u8"
            )
        ]
    );
}

#[test]
fn screenshots_and_trailers_fall_back_to_nearby_locale_before_english() {
    let shot = |name: &str| json!({"ImagePurpose": "Screenshot", "Uri": format!("//store-images.s-microsoft.com/{name}.png")});
    let video = |name: &str| {
        json!({"VideoPurpose": "HeroTrailer",
               "HLS": format!("https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/{name}.m3u8")})
    };
    let mut product = json!({"LocalizedProperties": [
        {"Language": "zh-Hans", "ProductDescription": "简体介绍",
         "Images": [shot("local")], "CMSVideos": []},
        {"Language": "zh-Hant", "ProductDescription": "繁體介紹",
         "Images": [shot("nearby")], "CMSVideos": [video("nearby")]},
        {"Language": "en-US", "ProductDescription": "English",
         "Images": [shot("english")], "CMSVideos": [video("english")]}
    ]});
    let media = parse(&product, "zh-CN");
    assert_eq!(media.description, "简体介绍");
    assert_eq!(
        media.screenshots,
        ["https://store-images.s-microsoft.com/local.png"]
    );
    assert_eq!(media.trailers.len(), 1);
    assert_eq!(
        media.trailers[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/nearby.m3u8"
    );

    // Without a nearby trailer, fall through to English.
    product["LocalizedProperties"][1]["CMSVideos"] = json!([]);
    let media = parse(&product, "zh-CN");
    assert_eq!(
        media.screenshots,
        ["https://store-images.s-microsoft.com/local.png"]
    );
    assert_eq!(media.trailers.len(), 1);
    assert_eq!(
        media.trailers[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/english.m3u8"
    );

    // Without local screenshots, take the nearby screenshots first.
    product["LocalizedProperties"][0]["Images"] = json!([]);
    let media = parse(&product, "zh-CN");
    assert_eq!(
        media.screenshots,
        ["https://store-images.s-microsoft.com/nearby.png"]
    );
    assert_eq!(
        media.trailers[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/english.m3u8"
    );
}

#[test]
fn media_fallback_covers_each_nearby_locale() {
    let shot = |name: &str| json!({"ImagePurpose": "Screenshot", "Uri": format!("//store-images.s-microsoft.com/{name}.png")});
    let product = json!({"LocalizedProperties": [
        {"Language": "en-US", "Images": [shot("english")]},
        {"Language": "pt-PT", "Images": [shot("nearby")]},
        {"Language": "es-MX", "Images": [shot("nearby")]},
        {"Language": "fr-CA", "Images": [shot("nearby")]},
        {"Language": "zh-CN", "Images": [shot("nearby")]}
    ]});
    for locale in ["pt-BR", "es-ES", "fr-FR", "zh-TW"] {
        assert_eq!(
            parse(&product, locale).screenshots,
            ["https://store-images.s-microsoft.com/nearby.png"],
            "{locale}"
        );
    }
}

#[test]
fn missing_media_detects_each_locale_in_the_fallback_chain() {
    let shot =
        json!({"ImagePurpose": "Screenshot", "Uri": "//store-images.s-microsoft.com/one.png"});
    let video = json!({"VideoPurpose": "HeroTrailer",
                       "HLS": "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/one.m3u8"});
    let cover =
        json!({"ImagePurpose": "BoxArt", "Uri": "//store-images.s-microsoft.com/cover.png"});
    let mut product = json!({"LocalizedProperties": [
        {"Language": "zh-Hans", "Images": [cover, shot], "CMSVideos": [video.clone()]}
    ]});
    assert!(!missing_media(
        product["LocalizedProperties"].as_array().unwrap(),
        "zh-CN"
    ));
    product["LocalizedProperties"][0]["CMSVideos"] = json!([]);
    assert!(missing_media(
        product["LocalizedProperties"].as_array().unwrap(),
        "zh-CN"
    ));
    product["LocalizedProperties"]
        .as_array_mut()
        .unwrap()
        .push(json!({"Language": "zh-Hant", "CMSVideos": [video]}));
    assert!(!missing_media(
        product["LocalizedProperties"].as_array().unwrap(),
        "zh-CN"
    ));
}
