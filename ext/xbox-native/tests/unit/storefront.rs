use super::*;
use serde_json::json;

#[test]
fn partial_outage_is_not_a_healthy_status_even_if_overall_has_not_updated() {
    let xml = "<ServiceStatus><Status><Overall><State>None</State><LastUpdated>2026-12-29T12:00:00Z</LastUpdated></Overall></Status><CoreServices><Category><Name>Store &amp; subscriptions</Name><Status><Name>Limited</Name></Status></Category></CoreServices></ServiceStatus>";
    let report = health(xml).unwrap();
    assert!(!report.healthy);
    assert_eq!(report.services[0].name, "Store & subscriptions");
    assert_eq!(report.services[0].issue.as_deref(), Some("Limited"));
    let healthy = xml.replace("Limited", "None");
    assert!(health(&healthy).unwrap().healthy);
    let incident = healthy.replace("</Category>", "<Scenarios><Scenario><Name>Sign-in</Name><Status><Name>Limited</Name></Status></Scenario></Scenarios></Category>");
    let report = health(&incident).unwrap();
    assert!(!report.healthy);
    assert_eq!(report.services[0].issue.as_deref(), Some("Sign-in"));
    assert!(health("<ServiceStatus/>").is_err());
}

#[test]
fn star_filter_and_product_identity_must_match_the_response() {
    let id = "9NBFGKQLMV33";
    let data = json!({"totalReviews":1, "ratingsSummary":{"star1Count":2,"star2Count":1,"star3Count":4,"star4Count":6,"star5Count":10},
        "reviews":[{"productId":id,"rating":2,"reviewText":"Frame drops"}]});
    let list = reviews(&data, id, 2).unwrap();
    assert_eq!(list.reviews[0].body, "Frame drops");
    assert_eq!(list.stars, [2, 1, 4, 6, 10]);
    assert!(reviews(&data, id, 5).is_err());
    assert!(reviews(&data, "9NBLGGH4R315", 0).is_err());
    let links = json!({"ProductId":id, "AppWebsiteUrl":"javascript:alert(1)",
        "SupportUris":[{"Uri":"mailto:foo@example.test"},{"Uri":"https://support.example.test/help"}]});
    let info = support(&links, id).unwrap();
    assert!(info.website.is_none());
    assert_eq!(
        info.support.as_deref(),
        Some("https://support.example.test/help")
    );
}
