//! Native operations shared by the Xbox Library screens.
mod achievements;
mod activity;
mod auth;
mod awards;
mod backcompat;
mod backup;
mod browse;
mod calendar;
mod database;
mod discovery;
mod editions;
mod edits;
mod enrich;
mod exchange;
mod export;
mod gamepass;
mod history;
mod home;
mod http;
mod hunter;
mod igdb;
mod image_cache;
mod index;
mod installs;
mod lengths;
mod library;
mod localize;
mod markets;
mod matching;
mod media;
mod merge;
mod model;
mod money;
mod oauth;
mod orders;
mod pass_value;
mod personal;
mod playlist;
mod products;
mod profile;
mod ratings;
mod recap;
mod scores;
mod search;
mod series;
mod social;
mod spending;
mod storefront;
mod stream_input;
mod stream_presets;
mod streaming;
mod summary;
mod sync;
mod trends;
mod urls;
mod vault;
mod wish_sync;
mod wishlist;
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
        .module::<gamepass::Catalog>()
        .module::<discovery::Discovery>()
        .module::<editions::Editions>()
        .module::<markets::Markets>()
        .module::<pass_value::PassValue>()
        .module::<enrich::Enrich>()
        .module::<installs::Installs>()
        .module::<search::Search>()
        .module::<series::Series>()
        .module::<social::Social>()
        .module::<storefront::Storefront>()
        .module::<streaming::Streaming>()
        .module::<stream_presets::StreamPresets>()
        .module::<scores::Scores>()
        .class::<playlist::TrailerPlaylist>()
        .class::<stream_input::StreamController>()
        .class::<index::GameIndex>();
}
