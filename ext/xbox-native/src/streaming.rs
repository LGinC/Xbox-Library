use std::{
    future::{Future, poll_fn},
    pin::pin,
    task::Poll,
    time::Duration,
};

use futures_util::{StreamExt, future::Abortable, stream};
use nsh_core::{
    element::{CallbackRet, JsIn, PropError, TsTypes},
    prelude::*,
};
use url::Url;

use crate::{library, sync::AbortSignal};

#[derive(Clone, JsObject)]
pub struct StreamEndpoint {
    name: String,
    base_uri: String,
}

#[derive(Clone, JsObject)]
pub struct StreamLatency {
    name: String,
    latency: Option<f64>,
}

pub struct Sample(Option<f64>);

impl CallbackRet for Sample {
    fn ts_type(_: &mut TsTypes) -> String {
        "number | null | Promise<number | null>".into()
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        <Option<f64> as JsValue>::from_js(value).map(Self)
    }
}

fn endpoints(regions: Vec<StreamEndpoint>) -> Result<Vec<StreamEndpoint>, String> {
    if regions.len() > 64 {
        return Err("Invalid streaming regions".into());
    }
    let mut names = std::collections::HashSet::new();
    regions
        .into_iter()
        .map(|region| {
            let name = &region.name;
            if name.is_empty()
                || name.len() > 64
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
                || !names.insert(name.to_ascii_uppercase())
                || region.base_uri.len() > 256
            {
                return Err("Invalid streaming region".into());
            }
            let raw_authority = region
                .base_uri
                .split_once("://")
                .map(|(_, rest)| rest.split(['/', '?', '#', '\\']).next().unwrap_or_default())
                .ok_or("Invalid streaming endpoint")?;
            let url = Url::parse(&region.base_uri).map_err(|_| "Invalid streaming endpoint")?;
            let host = url.host_str().ok_or("Invalid streaming endpoint")?;
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || raw_authority.contains('@')
                || url.port().is_some()
                || !host.ends_with(".gssv-play-prod.xboxlive.com")
            {
                return Err("Invalid streaming endpoint".into());
            }
            Ok(StreamEndpoint {
                name: region.name,
                base_uri: format!("https://{host}/"),
            })
        })
        .collect()
}

fn sort(results: &mut [StreamLatency]) {
    results.sort_by(|left, right| {
        match (left.latency, right.latency) {
            (Some(left), Some(right)) => left.total_cmp(&right),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => std::cmp::Ordering::Equal,
        }
        .then_with(|| left.name.cmp(&right.name))
    });
}

fn valid_sample(sample: Option<f64>) -> Option<f64> {
    sample.filter(|value| value.is_finite() && (0.0..=30_000.0).contains(value))
}

async fn probe(
    region: StreamEndpoint,
    sample: Callback<String, Sample>,
) -> Result<StreamLatency, String> {
    let mut samples = [0.0; 3];
    for slot in &mut samples {
        library::require_online()?;
        let mut request = pin!(sample.call_async(region.base_uri.clone()));
        // Let the browser's 4s timeout and bridge cleanup release a slot first.
        let mut timeout = pin!(timer(Duration::from_secs(5)));
        let response = poll_fn(|context| {
            if let Poll::Ready(result) = request.as_mut().poll(context) {
                return Poll::Ready(Some(result));
            }
            timeout.as_mut().poll(context).map(|_| None)
        })
        .await;
        let Some(value) = response
            .and_then(Result::ok)
            .and_then(|value| valid_sample(value.0))
        else {
            return Ok(StreamLatency {
                name: region.name,
                latency: None,
            });
        };
        *slot = value;
    }
    samples.sort_by(f64::total_cmp);
    Ok(StreamLatency {
        name: region.name,
        latency: Some(samples[1]),
    })
}

async fn measure_all<F, Fut, P>(
    regions: Vec<StreamEndpoint>,
    probe: F,
    mut progress: P,
) -> Result<Vec<StreamLatency>, String>
where
    F: Fn(StreamEndpoint) -> Fut,
    Fut: Future<Output = Result<StreamLatency, String>>,
    P: FnMut(Vec<StreamLatency>),
{
    let mut pending = stream::iter(regions.into_iter().map(probe)).buffer_unordered(4);
    let mut results = Vec::new();
    while let Some(result) = pending.next().await {
        results.push(result?);
        sort(&mut results);
        progress(results.clone());
    }
    Ok(results)
}

/// Measures the response times of Xbox streaming regions.
#[module]
pub struct Streaming;

#[module]
impl Streaming {
    /// Probe regions with an anonymous browser request and return sorted results.
    pub async fn measure(
        regions: Vec<StreamEndpoint>,
        sample: Callback<String, Sample>,
        progress: Callback<Vec<StreamLatency>>,
        signal: AbortSignal,
    ) -> Result<Vec<StreamLatency>, String> {
        let regions = endpoints(regions)?;
        library::require_online()?;
        Abortable::new(
            measure_all(
                regions,
                |region| probe(region, sample.clone()),
                |results| progress.post(results),
            ),
            signal.0,
        )
        .await
        .map_err(|_| "stream.cancelled".to_string())?
    }
}

#[cfg(test)]
#[path = "../tests/unit/streaming.rs"]
mod tests;
