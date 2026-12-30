use super::*;

#[test]
fn localizes_and_encodes_queries_without_allowing_extra_parameters() {
    let xbox = url(" 极限 & #1 ", "zh-CN", "Xbox", "HK").unwrap();
    assert!(xbox.contains("languages=zh-cn&market=HK&platformdependencyname=Windows.Xbox"));
    assert!(xbox.contains("query=%E6%9E%81%E9%99%90%20%26%20%231&"));
    let pc = url("Halo", "de", "PC", "JP").unwrap();
    assert!(pc.contains("languages=de-de&market=JP&platformdependencyname=Windows.Desktop"));
    assert!(url("Halo", "en", "PC&query=x", "US").is_err());
    assert!(url(" ", "en", "Xbox", "US").is_err());
    assert!(url("Halo", "en", "Xbox", "US&query=x").is_err());
}

#[test]
fn preserves_editions_but_deduplicates_ids_and_discards_untrusted_images() {
    let data = json!({"Results":[
        {"Products":[
            {"Type":"Game","ProductId":"9nKX70BBCDRN","Title":" Forza ","Icon":"//store-images.s-microsoft.com/cover"},
            {"Type":"Game","ProductId":"9NKX70BBCDRN","Title":"Duplicate"},
            {"Type":"Game","ProductId":"invalid","Title":"Bad ID"}
        ]},
        {"Products":[
            {"Type":"Application","ProductId":"9P1HX37NMJLT","Title":"Not a game"},
            {"Type":"Game","ProductId":"9P1HX37NMJLT","Title":"Forza","Icon":"//store-images.microsoft.com.evil.example/cover"}
        ]}
    ]});
    let games = suggestions(&data, "PC").unwrap();
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].id, "9NKX70BBCDRN");
    assert_eq!(games[0].title, "Forza");
    assert_eq!(
        games[0].image.as_deref(),
        Some("https://store-images.s-microsoft.com/cover")
    );
    assert_eq!(games[1].title, "Forza");
    assert!(games[1].image.is_none());
    assert!(
        suggestions(&json!({"Results":[]}), "PC")
            .unwrap()
            .is_empty()
    );
    assert!(suggestions(&json!({}), "PC").is_err());
}
