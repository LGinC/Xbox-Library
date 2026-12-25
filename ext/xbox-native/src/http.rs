use std::{
    future::{Future, poll_fn},
    pin::pin,
    task::Poll,
    time::Duration,
};

use nsh_core::{
    platform::HttpCache,
    prelude::{HttpRequest, fetch, timer},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;

use crate::urls::HLTB_REFERER;

pub(crate) fn encode(input: &str) -> String {
    const ESCAPE: &percent_encoding::AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');
    utf8_percent_encode(input, ESCAPE).to_string()
}

pub(crate) async fn send(mut request: HttpRequest) -> Result<(u16, Value), String> {
    request.cache = HttpCache::NoStore;
    request.follow_redirects = false;
    let mut response = pin!(fetch(request));
    let mut timeout = pin!(timer(Duration::from_secs(15)));
    let response = poll_fn(|cx| {
        if let Poll::Ready(result) = response.as_mut().poll(cx) {
            return Poll::Ready(result);
        }
        timeout
            .as_mut()
            .poll(cx)
            .map(|_| Err("Request timed out".to_owned()))
    })
    .await?;
    let data = match serde_json::from_slice(&response.body) {
        Ok(value) => value,
        Err(_) if !response.ok() => Value::Null,
        Err(_) => return Err("Invalid JSON response".to_owned()),
    };
    Ok((response.status(), data))
}

pub(crate) async fn json(request: HttpRequest) -> Result<Value, String> {
    for attempt in 1..=3 {
        match send(request.clone()).await {
            Ok((206, _)) => return Err("HTTP 206".into()),
            Ok((200..=299, data)) => return Ok(data),
            Ok((429 | 500..=599, _)) | Err(_)
                if attempt < 3 && !request.url.starts_with(HLTB_REFERER) =>
            {
                timer(Duration::from_secs(attempt)).await;
            }
            Ok((status, _)) => return Err(format!("HTTP {status}")),
            Err(reason) => return Err(reason),
        }
    }
    unreachable!()
}

#[cfg(test)]
#[path = "../tests/unit/http.rs"]
mod tests;
