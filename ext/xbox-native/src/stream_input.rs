use nsh_core::prelude::*;
use serde_json::{Map, Value, json};

// Input mapping follows Better xCloud 6.7.14-beta (MIT; see THIRD_PARTY_NOTICES.txt).
const INVALID: &str = "stream.invalidInput";
const BUTTON_FIELDS: [&str; 18] = [
    "A",
    "B",
    "X",
    "Y",
    "LeftShoulder",
    "RightShoulder",
    "LeftTrigger",
    "RightTrigger",
    "View",
    "Menu",
    "LeftThumb",
    "RightThumb",
    "DPadUp",
    "DPadDown",
    "DPadLeft",
    "DPadRight",
    "Nexus",
    "Share",
];

#[derive(Clone, Copy)]
struct MouseSettings {
    map_to: u64,
    sensitivity_x: f64,
    sensitivity_y: f64,
    deadzone: f64,
}

enum Event {
    Button(u32, bool),
    Mouse(f64, f64),
}

fn valid_button(button: u64) -> bool {
    button <= 17 || (100..=103).contains(&button) || (200..=203).contains(&button)
}

fn input_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && !name.chars().any(char::is_control)
}

fn number(value: &Value, min: f64, max: f64) -> Result<f64, String> {
    value
        .as_f64()
        .filter(|number| number.is_finite() && (min..=max).contains(number))
        .ok_or_else(|| INVALID.into())
}

fn mouse_settings(value: &Value, normalized: bool) -> Result<MouseSettings, String> {
    let mouse = value
        .as_object()
        .filter(|mouse| mouse.len() == 4)
        .ok_or(INVALID)?;
    let map_to = mouse
        .get("mapTo")
        .and_then(Value::as_u64)
        .filter(|map_to| *map_to <= 2)
        .ok_or(INVALID)?;
    let (sensitivity_min, sensitivity_max, deadzone_min, deadzone_max) = if normalized {
        (0.001, 0.3, 0.01, 0.5)
    } else {
        (1.0, 300.0, 1.0, 50.0)
    };
    Ok(MouseSettings {
        map_to,
        sensitivity_x: number(
            mouse.get("sensitivityX").ok_or(INVALID)?,
            sensitivity_min,
            sensitivity_max,
        )?,
        sensitivity_y: number(
            mouse.get("sensitivityY").ok_or(INVALID)?,
            sensitivity_min,
            sensitivity_max,
        )?,
        deadzone: number(
            mouse.get("deadzoneCounterweight").ok_or(INVALID)?,
            deadzone_min,
            deadzone_max,
        )?,
    })
}

fn preset_parts(value: &Value) -> Result<(&Map<String, Value>, &Value), String> {
    let preset = value
        .as_object()
        .filter(|preset| preset.len() == 2)
        .ok_or(INVALID)?;
    let mapping = preset
        .get("mapping")
        .and_then(Value::as_object)
        .ok_or(INVALID)?;
    Ok((mapping, preset.get("mouse").ok_or(INVALID)?))
}

fn parse_events(value: Value) -> Result<Vec<Event>, String> {
    let events = value
        .as_array()
        .filter(|events| (1..=128).contains(&events.len()))
        .ok_or(INVALID)?;
    events
        .iter()
        .map(|value| {
            let event = value
                .as_object()
                .filter(|event| event.len() == 2)
                .ok_or(INVALID)?;
            if let (Some(button), Some(pressed)) = (event.get("button"), event.get("pressed")) {
                let button = button
                    .as_u64()
                    .filter(|button| valid_button(*button))
                    .ok_or(INVALID)?;
                return Ok(Event::Button(
                    button as u32,
                    pressed.as_bool().ok_or(INVALID)?,
                ));
            }
            if let (Some(x), Some(y)) = (event.get("x"), event.get("y")) {
                return Ok(Event::Mouse(
                    number(x, -f64::MAX, f64::MAX)?,
                    number(y, -f64::MAX, f64::MAX)?,
                ));
            }
            Err(INVALID.into())
        })
        .collect()
}

#[class]
/// Per-connection virtual controller state; disposing discards all held input.
pub struct StreamController {
    index: u32,
    mouse: MouseSettings,
    buttons: [u8; 18],
    axes: [f64; 4],
    directions: [Vec<u32>; 4],
}

impl StreamController {
    fn frame(&self) -> Value {
        let mut frame = Map::new();
        for (name, value) in BUTTON_FIELDS.iter().zip(self.buttons) {
            frame.insert((*name).into(), json!(value));
        }
        for (name, value) in [
            "LeftThumbXAxis",
            "LeftThumbYAxis",
            "RightThumbXAxis",
            "RightThumbYAxis",
        ]
        .iter()
        .zip(self.axes)
        {
            frame.insert((*name).into(), json!(value));
        }
        frame.insert("GamepadIndex".into(), json!(self.index));
        frame.insert("PhysicalPhysicality".into(), json!(0));
        frame.insert("VirtualPhysicality".into(), json!(0));
        frame.insert("Dirty".into(), json!(true));
        frame.insert("Virtual".into(), json!(false));
        Value::Object(frame)
    }
}

#[class]
impl StreamController {
    /// Validate a Better xCloud preset and convert its bindings and mouse scales.
    pub fn normalize(preset: Value) -> Result<Value, String> {
        let (mapping, mouse) = preset_parts(&preset)?;
        if mapping.len() > 26 {
            return Err(INVALID.into());
        }
        let mouse = mouse_settings(mouse, false)?;
        let mut bindings = Vec::with_capacity(mapping.len());
        for (key, value) in mapping {
            let button = key.parse::<u64>().map_err(|_| INVALID)?;
            if !valid_button(button) || key != &button.to_string() {
                return Err(INVALID.into());
            }
            let names = value
                .as_array()
                .filter(|names| names.len() <= 2)
                .ok_or(INVALID)?;
            for name in names {
                if !name.is_null() && !name.as_str().is_some_and(input_name) {
                    return Err(INVALID.into());
                }
            }
            bindings.push((button, names));
        }
        bindings.sort_by_key(|(button, _)| *button);
        let mut converted = Map::new();
        for (button, names) in bindings {
            for name in names.iter().filter_map(Value::as_str) {
                converted.insert(name.into(), json!(button));
            }
        }
        Ok(json!({"mapping": converted, "mouse": {
            "mapTo": mouse.map_to, "sensitivityX": mouse.sensitivity_x * 0.001,
            "sensitivityY": mouse.sensitivity_y * 0.001, "deadzoneCounterweight": mouse.deadzone * 0.01
        }}))
    }

    /// Start with a neutral frame in the selected controller slot.
    pub fn create(preset: Value, index: u32) -> Result<Self, String> {
        if index > 3 {
            return Err(INVALID.into());
        }
        let (mapping, mouse) = preset_parts(&preset)?;
        if mapping.len() > 52
            || mapping.iter().any(|(name, button)| {
                !input_name(name) || !button.as_u64().is_some_and(valid_button)
            })
        {
            return Err(INVALID.into());
        }
        Ok(Self {
            index,
            mouse: mouse_settings(mouse, true)?,
            buttons: [0; 18],
            axes: [0.0; 4],
            directions: std::array::from_fn(|_| Vec::new()),
        })
    }

    /// Validate an ordered input batch before producing frames for the stream.
    pub fn apply(&mut self, events: Value) -> Result<Vec<Value>, String> {
        let events = parse_events(events)?;
        let mut frames = Vec::with_capacity(events.len());
        for event in events {
            match event {
                Event::Button(button, pressed) if button < 18 => {
                    self.buttons[button as usize] = u8::from(pressed)
                }
                Event::Button(button, pressed) => {
                    let (base, offset) = if button < 200 {
                        (0, button - 100)
                    } else {
                        (2, button - 200)
                    };
                    let axis = base + usize::from(offset < 2);
                    let directions = &mut self.directions[axis];
                    directions.retain(|item| *item != button);
                    if pressed {
                        directions.push(button);
                    }
                    self.axes[axis] = directions.last().map_or(0.0, |last| {
                        let position = if *last < 200 {
                            *last - 100
                        } else {
                            *last - 200
                        };
                        if position == 0 || position == 3 {
                            1.0
                        } else {
                            -1.0
                        }
                    });
                }
                Event::Mouse(x, y) if self.mouse.map_to != 0 => {
                    let mut x = x * self.mouse.sensitivity_x;
                    let mut y = y * self.mouse.sensitivity_y;
                    let length = x.hypot(y);
                    if length != 0.0 && length < self.mouse.deadzone {
                        x = x / length * self.mouse.deadzone;
                        y = y / length * self.mouse.deadzone;
                    } else if length > 1.1 {
                        x = x / length * 1.1;
                        y = y / length * 1.1;
                    }
                    let axis = if self.mouse.map_to == 1 { 0 } else { 2 };
                    self.axes[axis] = x;
                    self.axes[axis + 1] = -y;
                }
                Event::Mouse(_, _) => {}
            }
            frames.push(self.frame());
        }
        Ok(frames)
    }
}

#[cfg(test)]
#[path = "../tests/unit/stream_input.rs"]
mod tests;
