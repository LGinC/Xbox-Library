use std::{
    cell::Cell,
    collections::{BTreeSet, HashMap, HashSet},
    rc::Rc,
    sync::LazyLock,
};

use futures_util::{FutureExt, StreamExt, stream};
use nsh_core::prelude::*;
use regex::{Captures, Regex};
use url::Url;

use super::{TrailerRendition, attr, fields, trusted};
use crate::http::public_text;

const FILE_LIMIT: usize = 256 * 1024;
const TRACK_LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "Invalid captions";

#[derive(Debug, PartialEq, JsObject)]
pub struct TrailerCue {
    start: f64,
    end: f64,
    text: String,
}

#[derive(Default, JsObject)]
pub struct TrailerCaptions {
    track: Option<String>,
    invalid: Vec<String>,
    cues: Vec<TrailerCue>,
}

struct Segment {
    url: String,
    start: f64,
    map: Option<Rc<str>>,
}

fn vtt_url(url: &str) -> bool {
    url.split('?')
        .next()
        .unwrap()
        .rsplit_once('.')
        .is_some_and(|(_, ext)| {
            ext.eq_ignore_ascii_case("vtt") || ext.eq_ignore_ascii_case("webvtt")
        })
}

fn segments(base: &Url, manifest: &str) -> Result<Vec<Segment>, String> {
    let mut lines = manifest
        .trim_start_matches('\u{feff}')
        .split(['\n', '\r'])
        .map(str::trim);
    if lines.next() != Some("#EXTM3U") {
        return Err(INVALID.into());
    }
    let resolve = |raw| trusted(base, raw).filter(|url| vtt_url(url)).ok_or(INVALID);
    let mut files = Vec::new();
    let mut map = None;
    let mut duration = None;
    let mut start = 0.0;
    let mut ended = false;
    for line in lines {
        if line == "#EXT-X-ENDLIST" {
            ended = true;
        } else if line.starts_with("#EXT-X-BYTERANGE")
            || line.starts_with("#EXT-X-STREAM-INF")
            || line
                .strip_prefix("#EXT-X-KEY:")
                .is_some_and(|s| attr(s, "METHOD") != Some("NONE"))
        {
            return Err("Unsupported captions".into());
        } else if let Some(data) = line.strip_prefix("#EXT-X-MAP:") {
            if attr(data, "BYTERANGE").is_some() {
                return Err("Unsupported captions".into());
            }
            let mut uris = fields(data).filter_map(|field| field.strip_prefix("URI="));
            let raw = uris
                .next()
                .and_then(|value| value.strip_prefix('"')?.strip_suffix('"'))
                .ok_or(INVALID)?;
            if uris.next().is_some() {
                return Err(INVALID.into());
            }
            map = Some(Rc::from(resolve(raw)?));
        } else if let Some(data) = line.strip_prefix("#EXTINF:") {
            duration = data
                .split(',')
                .next()
                .unwrap()
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 0.0);
            if duration.is_none() {
                return Err(INVALID.into());
            }
        } else if !line.is_empty() && !line.starts_with('#') {
            if files.len() == 512 {
                return Err(INVALID.into());
            }
            files.push(Segment {
                url: resolve(line)?,
                start,
                map: map.clone(),
            });
            start += duration.take().ok_or(INVALID)?;
            if !start.is_finite() {
                return Err(INVALID.into());
            }
        }
    }
    if !ended {
        return Err(INVALID.into());
    }
    Ok(files)
}

fn time(value: &str) -> Option<f64> {
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:([0-9]{2,}):)?([0-5][0-9]):([0-5][0-9]\.[0-9]{3})$").unwrap()
    });
    let parts = TIME.captures(value)?;
    let hours = parts
        .get(1)
        .map_or("0", |s| s.as_str())
        .parse::<u64>()
        .ok()?;
    let minutes = parts[2].parse::<u32>().ok()?;
    Some(hours as f64 * 3600.0 + f64::from(minutes * 60) + parts[3].parse::<f64>().ok()?)
}

fn words(text: &str) -> String {
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"</?(?:c(?:\.[^ >]*)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|b|i|u|ruby|rt)>|<[0-9]{2}:[0-9]{2}(?::[0-9]{2})?\.[0-9]{3}>|&(?:amp|lt|gt|nbsp|lrm|rlm);"
    ).unwrap()
    });
    MARKUP
        .replace_all(text, |m: &Captures<'_>| match &m[0] {
            "&amp;" => "&",
            "&lt;" => "<",
            "&gt;" => ">",
            "&nbsp;" => "\u{a0}",
            "&lrm;" => "\u{200e}",
            "&rlm;" => "\u{200f}",
            _ => "",
        })
        .into_owned()
}

#[derive(Clone, Copy)]
struct Mapping {
    mpeg: f64,
    local: f64,
}

fn mapping(header: &str) -> Result<Option<Mapping>, String> {
    let Some(line) = header
        .lines()
        .find_map(|s| s.strip_prefix("X-TIMESTAMP-MAP"))
    else {
        return Ok(None);
    };
    let mut local = None;
    let mut mpeg = None;
    for field in line
        .trim_start()
        .strip_prefix('=')
        .ok_or(INVALID)?
        .split(',')
        .map(str::trim)
    {
        if let Some(value) = field.strip_prefix("LOCAL:") {
            local = time(value);
        } else if let Some(value) = field.strip_prefix("MPEGTS:") {
            mpeg = value.parse::<u64>().ok().map(|n| n as f64 / 90000.0);
        }
    }
    Ok(Some(Mapping {
        local: local.ok_or(INVALID)?,
        mpeg: mpeg.ok_or(INVALID)?,
    }))
}

#[derive(Default)]
struct Timeline {
    origin: Option<(Mapping, f64)>,
    cues: Vec<TrailerCue>,
}

impl Timeline {
    fn append(&mut self, source: &str, init: Option<&str>, start: f64) -> Result<(), String> {
        static BREAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r\n?").unwrap());
        static BLANK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n[ \t]*\n").unwrap());
        let source = BREAK.replace_all(source.trim_start_matches('\u{feff}'), "\n");
        let mut blocks = BLANK.split(&source);
        let header = if source.starts_with("WEBVTT") {
            blocks.next().ok_or(INVALID)?
        } else {
            init.ok_or(INVALID)?.trim_start_matches('\u{feff}')
        };
        let signature = header.lines().next().unwrap_or_default();
        if signature != "WEBVTT"
            && !signature.starts_with("WEBVTT ")
            && !signature.starts_with("WEBVTT\t")
        {
            return Err(INVALID.into());
        }
        let mut offset = 0.0;
        if let Some(map) = mapping(header)? {
            let (origin, first) = *self.origin.get_or_insert((map, start));
            // The MPEG clock wraps at 33 bits. Use the nearest epoch to the first mapped segment.
            const PERIOD: f64 = (1u64 << 33) as f64 / 90000.0;
            let mut delta = map.mpeg - origin.mpeg;
            if delta < -PERIOD / 2.0 {
                delta += PERIOD;
            } else if delta > PERIOD / 2.0 {
                delta -= PERIOD;
            }
            offset = delta - map.local + origin.local + first;
        }
        let shifted = |value: &str| time(value).map(|n| ((n + offset) * 1000.0).round() / 1000.0);
        for block in blocks {
            let first = block.lines().next().unwrap_or_default();
            if matches!(first, "STYLE" | "REGION")
                || first.split_whitespace().next() == Some("NOTE")
            {
                continue;
            }
            let mut text = block;
            let timing = loop {
                let Some((line, rest)) = text.split_once('\n') else {
                    break "";
                };
                text = rest;
                if line.contains("-->") {
                    break line;
                }
            };
            let mut fields = timing.split_whitespace();
            let Some(start) = fields.next().and_then(shifted) else {
                continue;
            };
            if fields.next() != Some("-->") {
                continue;
            }
            let Some(end) = fields.next().and_then(shifted) else {
                continue;
            };
            if end <= start || !end.is_finite() {
                continue;
            }
            let text = words(text);
            if !text.trim().is_empty() {
                self.cues.push(TrailerCue { start, end, text });
            }
        }
        Ok(())
    }

    // A single binary search at playback time, including seeks and overlapping voices.
    fn spans(mut self) -> Result<Vec<TrailerCue>, String> {
        self.cues.sort_by(|a, b| {
            a.start
                .total_cmp(&b.start)
                .then_with(|| a.end.total_cmp(&b.end))
        });
        if self.cues.windows(2).all(|p| p[0].end <= p[1].start) {
            return Ok(self.cues);
        }
        let mut events = Vec::with_capacity(self.cues.len() * 2);
        let mut seen = HashSet::new();
        for (i, cue) in self.cues.iter().enumerate() {
            if seen.insert((cue.start.to_bits(), cue.end.to_bits(), &cue.text)) {
                events.push((cue.start, i, true));
                events.push((cue.end, i, false));
            }
        }
        events.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        let mut spans = Vec::new();
        let mut active = BTreeSet::<usize>::new();
        let mut start = 0.0;
        let mut bytes = 0;
        for (end, index, opening) in events {
            if start < end && !active.is_empty() {
                let mut text = String::new();
                for &i in &active {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(&self.cues[i].text);
                }
                // Bound expansion too: nested cues can otherwise repeat the same text quadratically.
                bytes += text.len();
                if bytes > TRACK_LIMIT {
                    return Err(INVALID.into());
                }
                spans.push(TrailerCue { start, end, text });
            }
            if opening {
                active.insert(index);
            } else {
                active.remove(&index);
            }
            start = end;
        }
        Ok(spans)
    }
}

async fn part(url: &str, total: &Cell<usize>) -> Result<String, String> {
    let text = public_text(url, FILE_LIMIT).await?;
    let size = total.get() + text.len();
    if size > TRACK_LIMIT {
        return Err(INVALID.into());
    }
    total.set(size);
    Ok(text)
}

async fn track(url: &str) -> Result<Vec<TrailerCue>, String> {
    let base = Url::parse(url).map_err(|_| INVALID)?;
    let url = trusted(&base, url).ok_or(INVALID)?;
    if !vtt_url(&url)
        && !base
            .path()
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("m3u8"))
    {
        return Err(INVALID.into());
    }
    let source = public_text(&url, FILE_LIMIT).await?;
    let mut timeline = Timeline::default();
    if !source
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        timeline.append(&source, None, 0.0)?;
        return timeline.spans();
    }
    let files = segments(&base, &source)?;
    let total = &Cell::new(0);
    let mut maps = HashMap::new();
    // Share each initialization request and consume segments in playlist order, not network order.
    let mut parts = stream::iter(&files)
        .map(|file| {
            let header = file.map.as_deref().map(|url| {
                maps.entry(url)
                    .or_insert_with(|| async move { part(url, total).await.map(Rc::new) }.shared())
                    .clone()
            });
            async move {
                let header = match header {
                    Some(header) => Some(header.await?),
                    None => None,
                };
                let body = part(&file.url, total).await?;
                Ok::<_, String>((file.start, header, body))
            }
        })
        .buffered(8);
    while let Some(result) = parts.next().await {
        let (start, header, body) = result?;
        timeline.append(&body, header.as_deref().map(String::as_str), start)?;
    }
    timeline.spans()
}

pub(crate) async fn load(mut tracks: Vec<TrailerRendition>, selected: &str) -> TrailerCaptions {
    static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Script=Han}").unwrap());
    let mut result = TrailerCaptions::default();
    tracks.retain(|track| track.id == selected || track.priority.is_some());
    tracks.sort_by_key(|track| (track.id != selected, track.priority));
    for rendition in tracks {
        let Some(url) = rendition.url else { continue };
        let Ok(cues) = track(&url).await else {
            continue;
        };
        if cues.is_empty() {
            continue;
        }
        if rendition.language.split('-').next() == Some("zh")
            && !cues.iter().any(|cue| HAN.is_match(&cue.text))
        {
            result.invalid.push(url);
            continue;
        }
        result.track = Some(rendition.id);
        result.cues = cues;
        break;
    }
    result
}

#[cfg(test)]
#[path = "../../tests/unit/captions.rs"]
mod tests;
