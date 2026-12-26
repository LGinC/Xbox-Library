use std::{cmp::Reverse, collections::HashMap, time::Duration};

use nsh_core::prelude::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};
use url::Url;

mod dash;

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
fn attr<'a>(mut fields: &'a str, name: &str) -> Option<&'a str> {
    while let Some((key, rest)) = fields.split_once('=') {
        let (value, tail) = if let Some(quoted) = rest.strip_prefix('"') {
            let (value, tail) = quoted.split_once('"')?;
            (value, tail.strip_prefix(',').unwrap_or_default())
        } else {
            rest.split_once(',').unwrap_or((rest, ""))
        };
        if key == name {
            return Some(value);
        }
        fields = tail;
    }
    None
}

fn hls(base: &Url, text: &str) -> Vec<Variant> {
    if text.matches("#EXT-X-STREAM-INF:").count() > 64
        || text.lines().any(|line| line.contains(['\r', '\0']))
    {
        return vec![];
    }
    let mut audio = HashMap::<&str, String>::new();
    for line in text.lines().filter_map(|s| s.strip_prefix("#EXT-X-MEDIA:")) {
        if attr(line, "TYPE") == Some("AUDIO")
            && let Some(group) = attr(line, "GROUP-ID")
            && let Some(uri) = attr(line, "URI")
            && let Some(url) = trusted(base, uri)
            && line.matches("URI=").count() == 1
            && let Some((before, after)) = line.split_once(&format!("URI=\"{uri}\""))
        {
            audio
                .entry(group)
                .or_default()
                .push_str(&format!("#EXT-X-MEDIA:{before}URI=\"{url}\"{after}\n"));
        }
    }
    let mut variants = Vec::new();
    let mut lines = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .peekable();
    while let Some(line) = lines.next() {
        let Some(fields) = line.strip_prefix("#EXT-X-STREAM-INF:") else {
            continue;
        };
        let Some((w, h)) = attr(fields, "RESOLUTION").and_then(|s| s.split_once('x')) else {
            continue;
        };
        let (Ok(width), Ok(height)) = (w.parse(), h.parse()) else {
            continue;
        };
        let Some(url) = lines.peek().and_then(|s| trusted(base, s)) else {
            continue;
        };
        let manifest = if let Some(group) = attr(fields, "AUDIO") {
            let Some(media) = audio.get(group) else {
                continue;
            };
            Some(format!("#EXTM3U\n#EXT-X-VERSION:6\n{media}{line}\n{url}\n"))
        } else {
            None
        };
        variants.push(Variant {
            width,
            height,
            bandwidth: attr(fields, "BANDWIDTH")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            url,
            manifest,
        });
    }
    variants
}

fn is_dash(url: &str) -> bool {
    url.split('?')
        .next()
        .is_some_and(|s| s.to_ascii_lowercase().ends_with(".mpd"))
}

fn variants(url: &str, text: &str) -> Vec<Variant> {
    let Ok(base) = Url::parse(url) else {
        return vec![];
    };
    if trusted(&base, url).is_none() || text.len() > 256 * 1024 {
        return vec![];
    }
    let mut tracks = if is_dash(url) {
        dash::parse(&base, text)
    } else if text.trim_start().starts_with("#EXTM3U") {
        hls(&base, text)
    } else {
        vec![]
    };
    tracks.retain(|v| v.width > 0 && v.height > 0);
    tracks.sort_by_key(|v| Reverse((v.height, v.width, v.bandwidth)));
    tracks.dedup_by_key(|v| v.height);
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
        variants(&url, &text)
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

    /// Parse a Store manifest. Dispose the result when changing or closing a trailer.
    pub async fn open(url: String, text: String) -> Result<Self, String> {
        let variants = variants(&url, &text);
        let mut tracks = Vec::new();
        let mut files = Vec::new();
        let (extension, mime) = if is_dash(&url) {
            ("mpd", "application/dash+xml")
        } else {
            ("m3u8", "application/vnd.apple.mpegurl")
        };
        let listener = if variants.iter().any(|v| v.manifest.is_some()) {
            Some(
                TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .map_err(|e| e.to_string())?,
            )
        } else {
            None
        };
        let nonce = getrandom::u64().map_err(|e| e.to_string())?;
        for v in variants {
            let source = if let (Some(socket), Some(body)) = (&listener, v.manifest) {
                let address = socket.local_addr().map_err(|e| e.to_string())?;
                let path = format!("/trailer/{nonce:x}/{}.{extension}", v.height);
                let src = format!("http://{address}{path}");
                files.push((path, body));
                src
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
        Ok(Self { tracks, server })
    }

    /// One per resolution, highest first. Copy the CDN URL and play the source.
    pub fn tracks(&self) -> Vec<TrailerQuality> {
        self.tracks.clone()
    }
}

#[cfg(test)]
#[path = "../tests/unit/playlist.rs"]
mod tests;
