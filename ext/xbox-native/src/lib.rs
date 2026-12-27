//! Native operations shared by the Xbox Library screens.
mod achievements;
mod activity;
mod auth;
mod awards;
mod backcompat;
mod backup;
mod browse;
mod database;
mod edits;
mod exchange;
mod export;
mod history;
mod http;
mod igdb;
mod image_cache;
mod index;
mod lengths;
mod library;
mod localize;
mod matching;
mod media;
mod merge;
mod model;
mod oauth;
mod personal;
mod playlist;
mod profile;
mod ratings;
mod scores;
mod summary;
mod sync;
mod trends;
mod urls;
mod vault;
mod xbox;

use nsh_core::prelude::*;
use serde_json::Value;

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().is_some_and(|value| value != 0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

#[native_module("xbox-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<library::Library>()
        .module::<sync::Xbox>()
        .module::<scores::Scores>()
        .class::<playlist::TrailerPlaylist>()
        .class::<index::GameIndex>();
}
