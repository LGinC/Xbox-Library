use super::*;

fn preset() -> Value {
    json!({
        "mapping": {"0": ["Space", "KeyE"], "100": ["KeyW", null], "102": ["KeyA"]},
        "mouse": {"mapTo": 2, "sensitivityX": 100, "sensitivityY": 100, "deadzoneCounterweight": 20}
    })
}

fn controller() -> StreamController {
    StreamController::create(StreamController::normalize(preset()).unwrap(), 2).unwrap()
}

fn close(actual: &Value, expected: f64) {
    assert!((actual.as_f64().unwrap() - expected).abs() < 0.0000001);
}

#[test]
fn preset_conversion_and_new_controller_are_neutral() {
    let converted = StreamController::normalize(preset()).unwrap();
    assert_eq!(
        converted["mapping"],
        json!({"Space": 0, "KeyE": 0, "KeyW": 100, "KeyA": 102})
    );
    close(&converted["mouse"]["sensitivityX"], 0.1);
    close(&converted["mouse"]["deadzoneCounterweight"], 0.2);
    let frame = StreamController::create(converted, 2).unwrap().frame();
    assert_eq!(frame["GamepadIndex"], 2);
    assert_eq!(frame["Dirty"], true);
    assert_eq!(frame["Virtual"], false);
    for field in BUTTON_FIELDS {
        assert_eq!(frame[field], 0);
    }
    for field in [
        "LeftThumbXAxis",
        "LeftThumbYAxis",
        "RightThumbXAxis",
        "RightThumbYAxis",
    ] {
        close(&frame[field], 0.0);
    }
}

#[test]
fn latest_direction_wins_and_releases_restore_prior_direction() {
    let frames = controller()
        .apply(json!([
            {"button":102,"pressed":true}, {"button":103,"pressed":true},
            {"button":103,"pressed":true}, {"button":103,"pressed":false},
            {"button":103,"pressed":false}, {"button":102,"pressed":false},
            {"button":100,"pressed":true}, {"button":101,"pressed":true},
            {"button":101,"pressed":false}, {"button":100,"pressed":false}
        ]))
        .unwrap();
    for (frame, expected) in frames.iter().zip([-1.0, 1.0, 1.0, -1.0, -1.0, 0.0]) {
        close(&frame["LeftThumbXAxis"], expected);
    }
    for (frame, expected) in frames[6..].iter().zip([1.0, -1.0, 1.0, 0.0]) {
        close(&frame["LeftThumbYAxis"], expected);
    }
}

#[test]
fn mouse_uses_deadzone_cap_inverted_y_and_returns_to_neutral() {
    let frames = controller()
        .apply(json!([
            {"x": 0.5, "y": 0}, {"x": 3, "y": -4},
            {"x": 100, "y": 100}, {"x": 0, "y": 0}
        ]))
        .unwrap();
    close(&frames[0]["RightThumbXAxis"], 0.2);
    close(&frames[1]["RightThumbXAxis"], 0.3);
    close(&frames[1]["RightThumbYAxis"], 0.4);
    close(&frames[2]["RightThumbXAxis"], 1.1 / 2.0_f64.sqrt());
    close(&frames[2]["RightThumbYAxis"], -1.1 / 2.0_f64.sqrt());
    close(&frames[3]["RightThumbXAxis"], 0.0);
    close(&frames[3]["RightThumbYAxis"], 0.0);
}

#[test]
fn invalid_batches_do_not_change_state_and_preset_bounds_are_checked() {
    let mut controller = controller();
    assert!(
        controller
            .apply(json!([{"button":0,"pressed":true},{"button":104,"pressed":true}]))
            .is_err()
    );
    assert_eq!(controller.frame()["A"], 0);
    assert!(controller.apply(json!([])).is_err());
    assert!(controller.apply(json!([{"x":1,"y":2,"button":0}])).is_err());
    assert!(StreamController::create(StreamController::normalize(preset()).unwrap(), 4).is_err());
    let mut invalid = preset();
    invalid["mouse"]["sensitivityX"] = json!(301);
    assert!(StreamController::normalize(invalid).is_err());
    let mut invalid = preset();
    invalid["mouse"]["deadzoneCounterweight"] = json!(0);
    assert!(StreamController::normalize(invalid).is_err());
    let mut invalid = StreamController::normalize(preset()).unwrap();
    invalid["mouse"]["mapTo"] = json!(3);
    assert!(StreamController::create(invalid, 0).is_err());
}
