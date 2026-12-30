use std::{cmp::Reverse, collections::HashMap, time::Duration};

use nsh_core::prelude::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};
use url::Url;

pub(crate) mod captions;
mod dash;

use crate::{localize, xbox};

struct Variant {
    width: u32,
    height: u32,
    bandwidth: u64,
    url: String,
    manifest: Option<String>,
}

#[derive(Clone, JsObject)]
pub struct TrailerQuality {
    height: u32,
    url: String,
    source: String,
}

#[derive(Clone, JsObject)]
pub struct TrailerRendition {
    id: String,
    language: String,
    description: bool,
    original: bool,
    url: Option<String>,
    /// Exact and same-script matches for each locale in the fallback chain.
    priority: Option<u32>,
}

impl TrailerRendition {
    fn new(language: &str, description: bool, original: bool, url: Option<String>) -> Self {
        let language = language.to_ascii_lowercase();
        let language = match language.as_str() {
            "eng" => "en".to_owned(),
            _ if xbox::locale_parts(&language).is_some() => language,
            _ => String::new(),
        };
        let id = if original {
            "original".into()
        } else if description {
            format!("ad:{language}")
        } else {
            language.clone()
        };
        Self {
            id,
            language,
            description,
            original,
            url,
            priority: None,
        }
    }

    fn push(self, tracks: &mut Vec<Self>) {
        if (self.original || !self.language.is_empty())
            && !tracks.iter().any(|track| track.id == self.id)
        {
            tracks.push(self);
        }
    }
}

#[derive(Default)]
struct Manifest {
    variants: Vec<Variant>,
    auto: Option<String>,
    audio: Vec<TrailerRendition>,
    captions: Vec<TrailerRendition>,
    selected_audio: Option<String>,
}

#[derive(Clone, Copy)]
struct Selection<'a> {
    locale: &'a str,
    audio: &'a str,
}

fn priority(track: &TrailerRendition, locale: &str) -> Option<u32> {
    let locale = localize::region(locale).unwrap_or(locale);
    let language = xbox::locale_parts(&track.language)?;
    xbox::media_locales(locale)
        .iter()
        .filter(|tag| tag.as_str() != "neutral")
        .enumerate()
        .find_map(|(index, fallback)| {
            if xbox::locale_parts(fallback).as_ref() != Some(&language) {
                return None;
            }
            // The English fallback uses the original when it is available in English.
            let score = if fallback == "en-US" && index > 0 && track.original {
                0
            } else if track.language.eq_ignore_ascii_case(fallback) {
                1
            } else {
                2
            };
            Some(index as u32 * 3 + score)
        })
}

fn audio<'a>(
    tracks: &'a [TrailerRendition],
    selection: Selection<'_>,
) -> Option<&'a TrailerRendition> {
    let regular = || tracks.iter().filter(|track| !track.description);
    tracks
        .iter()
        .find(|track| track.id == selection.audio)
        .or_else(|| {
            regular()
                .filter_map(|track| Some((priority(track, selection.locale)?, track)))
                .min_by_key(|(rank, _)| *rank)
                .map(|(_, track)| track)
        })
        .or_else(|| regular().find(|track| track.original))
        .or_else(|| regular().next())
        .or_else(|| tracks.first())
}

fn trusted(base: &Url, raw: &str) -> Option<String> {
    if raw.is_empty() || raw.contains(['\\', '"', '@']) || raw.chars().any(char::is_whitespace) {
        return None;
    }
    let url = base.join(raw).ok()?;
    const DYNAMIC_MEDIA: &str = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/";
    let allowed = url
        .as_str()
        .starts_with("https://cdn.trailers.xboxservices.com/")
        || (base.as_str().starts_with(DYNAMIC_MEDIA) && url.as_str().starts_with(DYNAMIC_MEDIA));
    (allowed && url.fragment().is_none()).then(|| url.into())
}

// CODECS and audio names can contain quoted commas.
fn fields(line: &str) -> impl Iterator<Item = &str> {
    let mut quoted = false;
    line.split(move |ch| {
        if ch == '"' {
            quoted = !quoted;
        }
        ch == ',' && !quoted
    })
}

fn attr<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    fields(line)
        .filter_map(|field| field.split_once('='))
        .find_map(|(key, value)| {
            (key == name).then(|| {
                value
                    .strip_prefix('"')
                    .and_then(|s| s.strip_suffix('"'))
                    .unwrap_or(value)
            })
        })
}

fn hls(base: &Url, text: &str, selection: Selection<'_>) -> Manifest {
    if text.matches("#EXT-X-STREAM-INF:").count() > 64
        || text.lines().any(|line| line.contains(['\r', '\0']))
    {
        return Manifest::default();
    }
    let mut result = Manifest::default();
    let mut audio_groups = HashMap::<&str, Vec<(TrailerRendition, String)>>::new();
    let mut caption_groups = HashMap::<&str, Vec<TrailerRendition>>::new();
    for line in text.lines().filter_map(|s| s.strip_prefix("#EXT-X-MEDIA:")) {
        if let Some(group) = attr(line, "GROUP-ID")
            && let Some(uri) = attr(line, "URI")
            && let Some(url) = trusted(base, uri)
            && fields(line)
                .filter(|field| field.starts_with("URI="))
                .count()
                == 1
        {
            let name = attr(line, "NAME").unwrap_or_default();
            let language = attr(line, "LANGUAGE").unwrap_or_default();
            match attr(line, "TYPE") {
                Some("AUDIO") => {
                    let ad = name.strip_prefix("AD ");
                    let description = ad.is_some()
                        || attr(line, "CHARACTERISTICS").is_some_and(|value| {
                            value
                                .split(',')
                                .any(|item| item == "public.accessibility.describes-video")
                        });
                    let original = name == "[Original]"
                        || (!description && attr(line, "DEFAULT") == Some("YES"));
                    let track =
                        TrailerRendition::new(ad.unwrap_or(language), description, original, None);
                    let attributes = fields(line)
                        .filter(|field| {
                            !["URI=", "DEFAULT=", "AUTOSELECT="]
                                .iter()
                                .any(|name| field.starts_with(name))
                        })
                        .collect::<Vec<_>>()
                        .join(",");
                    audio_groups.entry(group).or_default().push((
                        track,
                        format!(
                            "#EXT-X-MEDIA:{attributes},DEFAULT=YES,AUTOSELECT=YES,URI=\"{url}\"\n"
                        ),
                    ));
                }
                Some("SUBTITLES") => {
                    TrailerRendition::new(
                        name.strip_prefix("CC ").unwrap_or(language),
                        false,
                        false,
                        Some(url),
                    )
                    .push(caption_groups.entry(group).or_default());
                }
                _ => {}
            }
        }
    }
    let header = if text
        .lines()
        .any(|line| line == "#EXT-X-INDEPENDENT-SEGMENTS")
    {
        "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n"
    } else {
        "#EXTM3U\n#EXT-X-VERSION:6\n"
    };
    let mut master = header.to_owned();
    let mut rendered_groups = HashMap::new();
    let mut lines = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .peekable();
    while let Some(line) = lines.next() {
        let Some(stream) = line.strip_prefix("#EXT-X-STREAM-INF:") else {
            continue;
        };
        let Some((w, h)) = attr(stream, "RESOLUTION").and_then(|s| s.split_once('x')) else {
            continue;
        };
        let (Ok(width), Ok(height)) = (w.parse(), h.parse()) else {
            continue;
        };
        if width == 0 || height == 0 {
            continue;
        }
        let Some(url) = lines.peek().and_then(|s| trusted(base, s)) else {
            continue;
        };
        let rendition = if let Some(group) = attr(stream, "AUDIO") {
            let Some(media) = audio_groups.get(group) else {
                continue;
            };
            Some(*rendered_groups.entry(group).or_insert_with(|| {
                let mut tracks = Vec::new();
                for (track, _) in media {
                    track.clone().push(&mut tracks);
                }
                let selected = audio(&tracks, selection);
                if result.audio.is_empty() {
                    result.audio = tracks.clone();
                    result.selected_audio = selected.map(|track| track.id.clone());
                }
                let (track, entry) = selected
                    .and_then(|selected| media.iter().find(|(track, _)| track.id == selected.id))
                    .unwrap_or(&media[0]);
                master.push_str(entry);
                (entry, !track.original && media.len() > 1)
            }))
        } else {
            None
        };
        if let Some(captions) =
            attr(stream, "SUBTITLES").and_then(|group| caption_groups.get(group))
        {
            for track in captions {
                track.clone().push(&mut result.captions);
            }
        }
        let stream_info = fields(stream)
            .filter(|field| {
                // The master may only advertise the original track's codec.
                !(field.starts_with("SUBTITLES=")
                    || field.starts_with("CLOSED-CAPTIONS=")
                    || field.starts_with("CODECS=")
                        && rendition.is_some_and(|(_, alternate)| alternate))
            })
            .collect::<Vec<_>>()
            .join(",");
        let video = format!("#EXT-X-STREAM-INF:{stream_info}\n{url}\n");
        master.push_str(&video);
        result.variants.push(Variant {
            width,
            height,
            bandwidth: attr(stream, "BANDWIDTH")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            url,
            manifest: rendition.map(|(audio, _)| format!("{header}{audio}{video}")),
        });
    }
    if result.audio.len() > 1 || !result.captions.is_empty() {
        result.auto = Some(master);
    }
    result
}

fn is_dash(url: &str) -> bool {
    url.split('?')
        .next()
        .is_some_and(|s| s.to_ascii_lowercase().ends_with(".mpd"))
}

fn parse(url: &str, text: &str, selection: Selection<'_>) -> Manifest {
    let Ok(base) = Url::parse(url) else {
        return Manifest::default();
    };
    if trusted(&base, url).is_none() || text.len() > 256 * 1024 {
        return Manifest::default();
    }
    let mut tracks = if is_dash(url) {
        dash::parse(&base, text, selection)
    } else if text.trim_start().starts_with("#EXTM3U") {
        hls(&base, text, selection)
    } else {
        Manifest::default()
    };
    tracks
        .variants
        .sort_by_key(|v| Reverse((v.height, v.width, v.bandwidth)));
    tracks.variants.dedup_by_key(|v| v.height);
    for track in &mut tracks.captions {
        track.priority = priority(track, selection.locale);
    }
    tracks
}

// Media Foundation needs an HTTP master to pair the chosen video with its audio.
// Only the in-memory playlists are served here.
async fn respond(
    mut socket: TcpStream,
    files: &[(String, String)],
    mime: &str,
) -> std::io::Result<()> {
    let mut request = [0; 8192];
    let mut len = 0;
    while !request[..len].ends_with(b"\r\n\r\n") {
        if len == request.len() {
            return Ok(());
        }
        let n = socket.read(&mut request[len..]).await?;
        if n == 0 {
            return Ok(());
        }
        len += n;
    }
    let mut words = std::str::from_utf8(&request[..len])
        .unwrap_or_default()
        .split_ascii_whitespace();
    let method = words.next();
    let path = words.next();
    let Some((_, body)) = files
        .iter()
        .find(|(p, _)| Some(p.as_str()) == path && matches!(method, Some("GET" | "HEAD")))
    else {
        return socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            .await;
    };
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    socket.write_all(header.as_bytes()).await?;
    if method == Some("GET") {
        socket.write_all(body.as_bytes()).await?;
    }
    Ok(())
}

/// The active trailer's quality choices and temporary audio/video playlists.
#[class]
pub struct TrailerPlaylist {
    tracks: Vec<TrailerQuality>,
    automatic: Option<String>,
    audio: Vec<TrailerRendition>,
    captions: Vec<TrailerRendition>,
    selected_audio: Option<String>,
    server: Option<JoinHandle<()>>,
}

impl Drop for TrailerPlaylist {
    fn drop(&mut self) {
        if let Some(task) = &self.server {
            task.abort();
        }
    }
}

#[class]
impl TrailerPlaylist {
    /// Small video-only track for a paused preview.
    pub fn preview(url: String, text: String) -> Option<String> {
        parse(
            &url,
            &text,
            Selection {
                locale: "en",
                audio: "original",
            },
        )
        .variants
        .into_iter()
        .rev()
        .find(|v| {
            v.width <= 640
                && v.manifest.is_some()
                && v.url
                    .split('?')
                    .next()
                    .is_some_and(|path| path.ends_with(".mp4.m3u8"))
        })
        .map(|v| v.url)
    }

    /// Read captions from the matching HLS or DASH master without starting a player.
    pub fn caption_tracks(url: String, text: String, locale: String) -> Vec<TrailerRendition> {
        parse(
            &url,
            &text,
            Selection {
                locale: &locale,
                audio: "",
            },
        )
        .captions
    }

    /// Parse a Store manifest. Dispose the result when changing or closing a trailer.
    pub async fn open(
        url: String,
        text: String,
        locale: String,
        audio: String,
    ) -> Result<Self, String> {
        let Manifest {
            variants,
            auto,
            audio,
            captions,
            selected_audio,
        } = parse(
            &url,
            &text,
            Selection {
                locale: &locale,
                audio: &audio,
            },
        );
        let mut tracks = Vec::new();
        let mut files = Vec::new();
        let (extension, mime) = if is_dash(&url) {
            ("mpd", "application/dash+xml")
        } else {
            ("m3u8", "application/vnd.apple.mpegurl")
        };
        let listener = if auto.is_some() || variants.iter().any(|v| v.manifest.is_some()) {
            Some(
                TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .map_err(|e| e.to_string())?,
            )
        } else {
            None
        };
        let nonce = getrandom::u64().map_err(|e| e.to_string())?;
        let mut serve = |name: &str, body: String| -> Result<Option<String>, String> {
            let Some(socket) = &listener else {
                return Ok(None);
            };
            let address = socket.local_addr().map_err(|e| e.to_string())?;
            let path = format!("/trailer/{nonce:x}/{name}.{extension}");
            let src = format!("http://{address}{path}");
            files.push((path, body));
            Ok(Some(src))
        };
        let automatic = match auto {
            Some(body) => serve("auto", body)?,
            None => None,
        };
        for v in variants {
            let source = if let Some(body) = v.manifest {
                serve(&v.height.to_string(), body)?.unwrap_or_else(|| v.url.clone())
            } else {
                v.url.clone()
            };
            tracks.push(TrailerQuality {
                height: v.height,
                url: v.url,
                source,
            });
        }
        let server = listener.map(|listener| {
            tokio::spawn(async move {
                while let Ok((socket, _)) = listener.accept().await {
                    let _ =
                        tokio::time::timeout(Duration::from_secs(2), respond(socket, &files, mime))
                            .await;
                }
            })
        });
        Ok(Self {
            tracks,
            automatic,
            audio,
            captions,
            selected_audio,
            server,
        })
    }

    /// One per resolution, highest first. Copy the CDN URL and play the source.
    pub fn tracks(&self) -> Vec<TrailerQuality> {
        self.tracks.clone()
    }

    /// Adaptive playback source with the selected audio.
    pub fn automatic(&self) -> Option<String> {
        self.automatic.clone()
    }

    /// Available audio renditions, including the original.
    pub fn audio_tracks(&self) -> Vec<TrailerRendition> {
        self.audio.clone()
    }

    /// The audio rendition used by the local playlists.
    pub fn selected_audio(&self) -> Option<String> {
        self.selected_audio.clone()
    }

    /// Caption renditions available independently of the video player.
    pub fn captions(&self) -> Vec<TrailerRendition> {
        self.captions.clone()
    }
}

#[cfg(test)]
#[path = "../tests/unit/playlist.rs"]
mod tests;
