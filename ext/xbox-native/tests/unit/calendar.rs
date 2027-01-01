use super::*;

fn boundary(year: i32, month: u32, offset: i64) -> Result<f64, String> {
    let date = time::Date::from_calendar_date(year, (month as u8).try_into().unwrap(), 1).unwrap();
    Ok((date.midnight().assume_utc().unix_timestamp() * 1000 - offset) as f64)
}

#[test]
fn local_months_use_exclusive_utc_boundaries_in_both_directions() {
    for offset in [8 * 3_600_000, -5 * 3_600_000] {
        let start = boundary(2027, 1, offset).unwrap() as i64;
        let mut calendar = Calendar::new(|year, month| boundary(year, month, offset));
        assert_eq!(calendar.period(start - 1).unwrap(), Some((2026, 12)));
        assert_eq!(calendar.period(start).unwrap(), Some((2027, 1)));
        let end = boundary(2027, 2, offset).unwrap() as i64;
        assert_eq!(calendar.period(end - 1).unwrap(), Some((2027, 1)));
        assert_eq!(calendar.period(end).unwrap(), Some((2027, 2)));
    }
}

#[test]
fn boundaries_follow_each_months_dst_offset_and_propagate_errors() {
    let mut calls = 0;
    let mut calendar = Calendar::new(|year, month| {
        calls += 1;
        boundary(
            year,
            month,
            if month <= 3 {
                -5 * 3_600_000
            } else {
                -4 * 3_600_000
            },
        )
    });
    let april = boundary(2027, 4, -4 * 3_600_000).unwrap() as i64;
    assert_eq!(calendar.period(april - 1).unwrap(), Some((2027, 3)));
    assert_eq!(calendar.period(april).unwrap(), Some((2027, 4)));
    assert_eq!(calls, 2);
    assert_eq!(
        Calendar::new(|_, _| Err("timezone".into()))
            .period(april)
            .unwrap_err(),
        "timezone"
    );
    assert!(Calendar::new(|_, _| Ok(f64::NAN)).period(april).is_err());
    assert!(Calendar::new(|_, _| Ok(0.0)).period(april).is_err());
    assert_eq!(
        Calendar::new(|_, _| panic!("invalid timestamp"))
            .period(i64::MAX)
            .unwrap(),
        None
    );
}
