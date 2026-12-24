use std::{collections::VecDeque, time::Duration};

use futures_util::{StreamExt, stream::FuturesUnordered};
use nsh_core::{prelude::*, time::unix_ms};
use serde_json::{Value, json};

use crate::{lengths, library, matching};

const DAY: i64 = 86_400_000;
const WORKERS: usize = 5;

#[derive(JsObject)]
pub struct ScoreProgress {
    mc: usize,
    mc_total: usize,
    hl: usize,
    hl_total: usize,
    denied: bool,
}

#[derive(JsObject)]
pub struct ScoreResult {
    stopped: bool,
    denied: bool,
    errors: usize,
}

struct Job {
    id: String,
    name: String,
    scores: bool,
    lengths: bool,
}

fn stale(entry: &Value, now: i64, days: i64) -> bool {
    entry.is_null()
        || entry["status"] == "error"
        || now.saturating_sub(entry["ts"].as_i64().unwrap_or(0)) > days * DAY
}

fn plan(data: &Value, force: bool, selected: Option<&str>, now: i64) -> Vec<Job> {
    data["games"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|game| {
            let id = game["id"].as_str()?;
            if selected.is_some_and(|only| id != only)
                || (!game["type"].is_null() && game["type"] != "Game")
            {
                return None;
            }
            let mc = &data["mc"][id];
            let h = &data["hltb"][id];
            let scores =
                force || stale(mc, now, 14) || (mc["status"] == "ok" && !mc["genres"].is_array());
            let lengths = h["manual"] != true && (force || stale(h, now, 30));
            (scores || lengths).then_some(Job {
                id: id.to_owned(),
                name: game["name"].as_str()?.to_owned(),
                scores,
                lengths,
            })
        })
        .collect()
}

async fn fetch_game(job: Job, metadata: Value, stagger: bool) -> (Job, Result<Value, String>) {
    let result = if job.scores {
        if stagger {
            timer(Duration::from_millis(150)).await;
        }
        if lengths::cancelled() {
            return (job, Err("sync.stopped".into()));
        }
        matching::lookup(&job.name, metadata.as_str().map(str::to_owned)).await
    } else {
        matching::hltb_lookup(&job.name, &metadata).await
    };
    (job, result)
}

fn update(previous: &mut Value, result: Result<Value, String>) {
    match result {
        Ok(entry) if entry["status"] == "ok" || previous["status"] != "ok" => *previous = entry,
        Err(error) if previous["status"] != "ok" => {
            *previous = json!({"status":"error", "error":error, "ts":unix_ms() as i64});
        }
        _ => {}
    }
}

#[derive(Clone, Default)]
struct Run(u64);

pub(crate) fn invalidate() {
    global::<Run>().update(|r| r.0 = r.0.wrapping_add(1));
    lengths::cancel(true);
}

/// Background metadata refresh. Only Rust holds the network queues and their rate limits.
#[module]
pub struct Scores;

#[module]
impl Scores {
    /// Stop taking jobs and interrupt pending rate-limit waits.
    pub async fn stop() {
        lengths::cancel(true);
    }

    /// Refresh stale entries or force one game or the whole library. Checkpoint every 15 results.
    pub async fn refresh(
        force: bool,
        selected: Option<String>,
        progress: Callback<ScoreProgress>,
    ) -> Result<Option<ScoreResult>, String> {
        let mut data = library::snapshot();
        if !force && data["settings"]["online"] == false {
            return Ok(None);
        }
        let jobs = plan(&data, force, selected.as_deref(), unix_ms() as i64);
        if jobs.is_empty() {
            return Ok(None);
        }
        invalidate();
        let generation = global::<Run>().with(|r| r.0);
        lengths::cancel(false);
        let ids: Vec<_> = jobs.iter().map(|job| job.id.clone()).collect();
        let mc_total = jobs.iter().filter(|job| job.scores).count();
        let h_total = jobs.iter().filter(|job| job.lengths).count();
        let (mut mc, mut hl): (VecDeque<_>, VecDeque<_>) =
            jobs.into_iter().partition(|job| job.scores);
        let (mut done, mut timed, mut active) = (0, 0, 0);
        let (mut denied, mut timing) = (false, false);
        let mut tasks = FuturesUnordered::new();
        loop {
            progress.post(ScoreProgress {
                mc: done,
                mc_total,
                hl: timed,
                hl_total: h_total,
                denied,
            });
            if lengths::cancelled() {
                break;
            }
            while active < WORKERS {
                let Some(job) = mc.pop_front() else { break };
                let slug = data["overrides"][&job.id].clone();
                tasks.push(fetch_game(job, slug, done > 0));
                active += 1;
            }
            if !timing
                && !denied
                && let Some(job) = hl.pop_front()
            {
                let entry = data["mc"][&job.id].clone();
                tasks.push(fetch_game(job, entry, false));
                timing = true;
            }
            let Some((mut job, result)) = tasks.next().await else {
                break;
            };
            if lengths::cancelled() || global::<Run>().with(|r| r.0 != generation) {
                break;
            }
            let field = if job.scores {
                active -= 1;
                done += 1;
                "mc"
            } else {
                denied = result.as_ref().is_err_and(|error| error == "HTTP 403");
                timing = false;
                timed += 1;
                "hltb"
            };
            let entry = &mut data[field][&job.id];
            update(entry, result);
            if job.scores && job.lengths && !denied {
                job.scores = false;
                hl.push_back(job);
            }
            if (done + timed) % 15 == 0 {
                library::patch(json!({"mc":data["mc"],"hltb":data["hltb"]}))?;
            }
        }
        if global::<Run>().with(|r| r.0 != generation) {
            return Ok(None);
        }
        let stopped = lengths::cancelled();
        data["sync"] = library::snapshot()["sync"].take();
        if !stopped && force && selected.is_none() {
            data["sync"]["fetchAt"] = json!(unix_ms() as i64);
        }
        let errors = ids
            .iter()
            .filter(|id| {
                data["mc"][*id]["status"] == "error" || data["hltb"][*id]["status"] == "error"
            })
            .count();
        let changes = json!({"mc":data["mc"],"hltb":data["hltb"],"sync":data["sync"]});
        library::patch(changes)?;
        Ok(Some(ScoreResult {
            stopped,
            denied,
            errors,
        }))
    }
}

#[cfg(test)]
#[path = "../tests/unit/scores.rs"]
mod tests;
