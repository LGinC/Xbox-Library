use std::{cell::Cell, collections::VecDeque, time::Duration};

use futures_channel::oneshot;
use futures_util::{
    StreamExt,
    future::{Either, select},
    stream::FuturesUnordered,
};
use nsh_core::{prelude::*, time::unix_ms};
use serde_json::{Value, json};

use crate::{database::Patch, index::GameIndex, library, matching};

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

fn plan(index: &GameIndex, force: bool, selected: Option<&str>, now: i64) -> Vec<Job> {
    let job = |record: &crate::index::Record| {
        let game = &record.game;
        let id = game["id"].as_str()?;
        if !game["type"].is_null() && game["type"] != "Game" {
            return None;
        }
        let mc = &record.fields["mc"];
        let h = &record.fields["hltb"];
        let scores =
            force || stale(mc, now, 14) || (mc["status"] == "ok" && !mc["genres"].is_array());
        let lengths = h["manual"] != true && (force || stale(h, now, 30));
        (scores || lengths).then_some(Job {
            id: id.to_owned(),
            name: game["name"].as_str()?.to_owned(),
            scores,
            lengths,
        })
    };
    if let Some(id) = selected {
        return index
            .get(id)
            .and_then(|(_, record)| job(record))
            .into_iter()
            .collect();
    }
    index
        .records
        .iter()
        .filter_map(|record| job(record))
        .collect()
}

fn field(key: &'static str, id: &str) -> Value {
    library::read(|index| index.get(id).map(|(_, r)| r.fields[key].clone()))
        .flatten()
        .unwrap_or_default()
}

async fn fetch_game(job: Job, metadata: Value, stagger: bool) -> (Job, Result<Value, String>) {
    let result = if job.scores {
        if stagger {
            timer(Duration::from_millis(150)).await;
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

#[derive(Default)]
struct Run {
    generation: Cell<u64>,
    pending: Cell<Option<oneshot::Sender<()>>>,
}

pub(crate) fn invalidate() {
    global::<Run>().with(|run| {
        run.generation.set(run.generation.get().wrapping_add(1));
        run.pending.take();
    });
}

async fn stopped_during_scroll(stop: &mut oneshot::Receiver<()>) -> bool {
    matches!(
        select(stop, std::pin::pin!(library::after_scroll())).await,
        Either::Left(_)
    )
}

/// Background metadata refresh. Only Rust holds the network queues and their rate limits.
#[module]
pub struct Scores;

#[module]
impl Scores {
    /// Drop pending lookups and rate-limit waits, keeping completed results.
    pub async fn stop() {
        global::<Run>().with(|run| run.pending.take());
    }

    /// Refresh stale entries or force one game or the whole library. Checkpoint every 15 results.
    pub async fn refresh(
        force: bool,
        selected: Option<String>,
        progress: Callback<ScoreProgress>,
    ) -> Result<Option<ScoreResult>, String> {
        let jobs = library::read(|index| {
            if !force && index.meta["settings"]["online"] == false {
                return Vec::new();
            }
            plan(index, force, selected.as_deref(), unix_ms() as i64)
        })
        .unwrap_or_default();
        let mut patch = Patch::default();
        if jobs.is_empty() {
            return Ok(None);
        }
        invalidate();
        let (tx, mut stop) = oneshot::channel();
        let generation = global::<Run>().with(|run| {
            run.pending.set(Some(tx));
            run.generation.get()
        });
        let ids: Vec<_> = jobs.iter().map(|job| job.id.clone()).collect();
        let mc_total = jobs.iter().filter(|job| job.scores).count();
        let h_total = jobs.iter().filter(|job| job.lengths).count();
        let (mut mc, mut hl): (VecDeque<_>, VecDeque<_>) =
            jobs.into_iter().partition(|job| job.scores);
        let (mut done, mut timed, mut active) = (0, 0, 0);
        let (mut denied, mut timing) = (false, false);
        let mut tasks = FuturesUnordered::new();
        let stopped = loop {
            progress.post(ScoreProgress {
                mc: done,
                mc_total,
                hl: timed,
                hl_total: h_total,
                denied,
            });
            while active < WORKERS {
                let Some(job) = mc.pop_front() else { break };
                let slug = field("overrides", &job.id);
                tasks.push(fetch_game(job, slug, done > 0));
                active += 1;
            }
            if !timing
                && !denied
                && let Some(job) = hl.pop_front()
            {
                let entry = patch
                    .fields
                    .get(&("mc", job.id.clone()))
                    .and_then(Clone::clone)
                    .unwrap_or_else(|| field("mc", &job.id));
                tasks.push(fetch_game(job, entry, false));
                timing = true;
            }
            let (mut job, result) = match select(&mut stop, tasks.next()).await {
                Either::Left(_) => break true,
                Either::Right((None, _)) => break stopped_during_scroll(&mut stop).await,
                Either::Right((Some(done), _)) => done,
            };
            let key = if job.scores {
                active -= 1;
                done += 1;
                "mc"
            } else {
                denied = result.as_ref().is_err_and(|error| error == "HTTP 403");
                timing = false;
                timed += 1;
                "hltb"
            };
            let previous = field(key, &job.id);
            let mut entry = previous.clone();
            update(&mut entry, result);
            if entry != previous {
                patch.fields.insert((key, job.id.clone()), Some(entry));
            }
            if job.scores && job.lengths && !denied {
                job.scores = false;
                hl.push_back(job);
            }
            if (done + timed) % 15 == 0 && (!tasks.is_empty() || !mc.is_empty() || !hl.is_empty()) {
                if stopped_during_scroll(&mut stop).await {
                    break true;
                }
                let write = library::lock().await;
                if global::<Run>().with(|run| run.generation.get() != generation) {
                    return Ok(None);
                }
                library::apply(write, std::mem::take(&mut patch)).await?;
            }
        };
        let write = library::lock().await;
        if global::<Run>().with(|run| run.generation.get() != generation) {
            return Ok(None);
        }
        if !stopped && force && selected.is_none() {
            let mut sync =
                library::read(|index| index.meta["sync"].clone()).ok_or("storage.failed")?;
            sync["fetchAt"] = json!(unix_ms() as i64);
            patch.meta.insert("sync".into(), sync);
        }
        library::apply(write, patch).await?;
        let errors = library::read(|index| {
            ids.iter()
                .filter(|id| {
                    index.get(id).is_some_and(|(_, r)| {
                        r.fields["mc"]["status"] == "error" || r.fields["hltb"]["status"] == "error"
                    })
                })
                .count()
        })
        .unwrap_or_default();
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
