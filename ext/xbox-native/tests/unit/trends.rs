use super::*;

#[test]
fn spearman_averages_tied_ranks_and_rejects_constant_values() {
    assert_eq!(rank(&[10.0, 10.0, 20.0, 30.0]), vec![1.5, 1.5, 3.0, 4.0]);
    assert_eq!(
        spearman(&[1.0, 1.0, 2.0, 3.0], &[4.0, 4.0, 2.0, 1.0]),
        Some(-1.0)
    );
    assert_eq!(spearman(&[1.0, 1.0, 1.0], &[1.0, 2.0, 3.0]), None);
}

#[test]
fn correlations_require_eight_matching_rows_and_skip_missing_values() {
    let mut rows: Vec<_> = (1..=8)
        .map(|index| json!({"played":true,"hasMin":true,"user":index,"hrs":9-index}))
        .collect();
    rows.push(json!({"played":true,"hasMin":true,"hrs":3}));
    let result = correlations(&rows);
    assert_eq!(result.as_array().unwrap().len(), 1);
    assert_eq!(result[0]["key"], "stats.userScoreHours");
    assert_eq!(result[0]["count"], 8);
    assert_eq!(result[0]["r"], -1.0);
    assert_eq!(correlations(&rows[..7]), json!([]));
    assert_eq!(correlations(&[]), json!([]));
}

#[test]
fn franchises_group_shared_prefixes_and_order_by_hours() {
    let rows = vec![
        json!({"name":"halo Infinite","hrs":10}),
        json!({"name":"Halo 3","hrs":7}),
        json!({"name":"Call of Duty: Modern Warfare","hrs":12}),
        json!({"name":"Call of Duty: Black Ops","hrs":10}),
        json!({"name":"Call of Juarez","hrs":3}),
        json!({"name":"Hades","hrs":5}),
        json!({"hrs":20}),
    ];
    assert_eq!(
        franchises(&rows),
        json!([
            {"name":"Call of Duty","count":2,"hours":22.0},
            {"name":"Halo","count":2,"hours":17.0}
        ])
    );
    assert_eq!(franchises(&[]), json!([]));
}
