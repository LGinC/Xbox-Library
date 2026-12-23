use std::time::Duration;

use nsh_core::{
    prelude::{global, timer},
    time::{Instant, now},
};
use serde_json::Value;

use crate::ratings;

#[derive(Clone, Default)]
struct Queue {
    token: Option<(String, Instant)>,
    next: Option<Instant>,
    cancelled: bool,
}

pub(crate) fn cancelled() -> bool {
    global::<Queue>().with(|q| q.cancelled)
}

pub(crate) fn cancel(value: bool) {
    global::<Queue>().update(|q| q.cancelled = value);
}

async fn wait_turn() -> Result<(), String> {
    let queue = global::<Queue>();
    loop {
        let state = queue.get();
        if state.cancelled {
            return Err("sync.stopped".into());
        }
        let delay = state
            .next
            .map(|t| t.saturating_duration_since(now()))
            .unwrap_or_default();
        if delay.is_zero() {
            queue.update(|q| q.next = Some(now() + Duration::from_millis(1300)));
            return Ok(());
        }
        timer(delay.min(Duration::from_millis(500))).await;
    }
}

pub(crate) async fn search(query: &str) -> Result<Value, String> {
    let queue = global::<Queue>();
    for attempt in 0..3 {
        wait_turn().await?;
        let token = queue.get().token.filter(|(_, until)| *until > now());
        let result = if let Some((token, _)) = token {
            ratings::hltb_search(query, &token).await
        } else {
            match ratings::hltb_init().await {
                Ok(token) => {
                    queue.update(|q| {
                        q.token = Some((token.clone(), now() + Duration::from_secs(900)))
                    });
                    wait_turn().await?;
                    ratings::hltb_search(query, &token).await
                }
                Err(error) => Err(error),
            }
        };
        match result.as_ref().map_err(String::as_str) {
            Err("HTTP 401") if attempt < 2 => queue.update(|q| q.token = None),
            Err("HTTP 429") if attempt < 2 => {
                queue.update(|q| q.next = Some(now() + Duration::from_secs(30)))
            }
            Err("HTTP 403") => return result,
            Err(_) if attempt < 2 => timer(Duration::from_secs(2)).await,
            _ => return result,
        }
    }
    unreachable!()
}
