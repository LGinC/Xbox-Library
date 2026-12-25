use std::ops::Range;

use roxmltree::{Document, Node};
use url::Url;

use super::{Variant, trusted};

const DASH: &str = "urn:mpeg:dash:schema:mpd:2011";

fn children<'a, 'input>(node: Node<'a, 'input>, name: &str) -> Vec<Node<'a, 'input>> {
    node.children()
        .filter(|child| child.is_element() && child.tag_name().name() == name)
        .collect()
}

fn base_text<'a, 'input>(node: Node<'a, 'input>) -> Option<(&'a str, Range<usize>)> {
    let mut texts = node.children().filter(Node::is_text);
    let text = texts.next()?;
    if texts.next().is_some() || node.children().any(|child| child.is_element()) {
        return None;
    }
    Some((text.text()?.trim(), text.range()))
}

fn absolute(base: &Url, node: Node<'_, '_>) -> Option<String> {
    let mut current = base.clone();
    let mut ancestors: Vec<_> = node
        .parent()?
        .ancestors()
        .filter(Node::is_element)
        .collect();
    ancestors.reverse();
    for ancestor in ancestors {
        for candidate in children(ancestor, "BaseURL") {
            if candidate.id() != node.id() {
                current = Url::parse(&trusted(&current, base_text(candidate)?.0)?).ok()?;
            }
        }
    }
    trusted(&current, base_text(node)?.0)
}

fn kind<'a, 'input>(node: Node<'a, 'input>) -> Option<&'a str> {
    node.attribute("contentType")
        .or_else(|| {
            node.attribute("mimeType")
                .and_then(|mime| mime.split('/').next())
        })
        .or_else(|| {
            node.children().filter(Node::is_element).find_map(|child| {
                child
                    .attribute("mimeType")
                    .and_then(|mime| mime.split('/').next())
            })
        })
}

pub(super) fn parse(base: &Url, text: &str) -> Vec<Variant> {
    parse_inner(base, text).unwrap_or_default()
}

// A local MPD must only refer to the original Xbox CDN, including its audio tracks.
fn normalized(base: &Url, text: &str) -> Option<String> {
    let document = Document::parse(text).ok()?;
    let root = document.root_element();
    if root.tag_name().name() != "MPD"
        || root.tag_name().namespace() != Some(DASH)
        || root.attribute("type") != Some("static")
        || document.descendants().any(|node| node.is_pi())
    {
        return None;
    }

    let mut replacements = Vec::new();
    for node in document.descendants().filter(Node::is_element) {
        if node.tag_name().namespace() != Some(DASH) {
            return None;
        }
        let parent = node
            .parent()
            .filter(Node::is_element)
            .map(|node| node.tag_name().name());
        match (node.tag_name().name(), parent) {
            ("MPD", None)
            | ("Period", Some("MPD"))
            | ("AdaptationSet", Some("Period"))
            | ("Representation", Some("AdaptationSet"))
            | ("SegmentBase", Some("Representation"))
            | ("Initialization", Some("SegmentBase"))
            | ("BaseURL", Some("MPD" | "Period" | "AdaptationSet" | "Representation"))
            | ("AudioChannelConfiguration", Some("AdaptationSet" | "Representation"))
            | ("Role" | "Accessibility" | "Label", Some("AdaptationSet"))
            | ("ProgramInformation", Some("MPD"))
            | ("Title" | "Source" | "Copyright", Some("ProgramInformation")) => {}
            _ => return None,
        }
        for attribute in node.attributes() {
            if attribute.namespace() == Some("http://www.w3.org/2001/XMLSchema-instance")
                && attribute.name() == "schemaLocation"
            {
                replacements.push((attribute.range(), String::new()));
            } else if attribute.namespace().is_some()
                || matches!(
                    attribute.name(),
                    "href" | "sourceURL" | "media" | "index" | "url"
                )
            {
                return None;
            }
        }
        if children(node, "BaseURL").len() > 1 {
            return None;
        }
        if node.tag_name().name() == "BaseURL" {
            let url = absolute(base, node)?;
            let (_, range) = base_text(node)?;
            replacements.push((range, url.replace('&', "&amp;").replace('<', "&lt;")));
        }
    }
    let mut result = text.to_owned();
    for (range, replacement) in replacements.into_iter().rev() {
        result.replace_range(range, &replacement);
    }
    Some(result)
}

fn parse_inner(base: &Url, text: &str) -> Option<Vec<Variant>> {
    // shortcut: supports static SegmentBase DASH, extend for other profiles when needed.
    let text = normalized(base, text)?;
    let document = Document::parse(&text).ok()?;
    let periods = children(document.root_element(), "Period");
    let [period] = periods.as_slice() else {
        return None;
    };
    let sets = children(*period, "AdaptationSet");
    let mut videos = Vec::new();
    let mut has_audio = false;
    for set in sets {
        let media = kind(set)?;
        if media != "video" && media != "audio" {
            return None;
        }
        has_audio |= media == "audio";
        let representations = children(set, "Representation");
        if representations.is_empty() || (media == "video" && !videos.is_empty()) {
            return None;
        }
        for representation in representations {
            let bases = children(representation, "BaseURL");
            let segments = children(representation, "SegmentBase");
            if bases.len() != 1 || segments.len() > 1 {
                return None;
            }
            if let Some(segment) = segments.first() {
                let initialization = children(*segment, "Initialization");
                if segment.attribute("indexRange").is_none()
                    || initialization.len() != 1
                    || initialization[0].attribute("range").is_none()
                {
                    return None;
                }
            }
            if media == "video" {
                let width: u32 = representation.attribute("width")?.parse().ok()?;
                let height: u32 = representation.attribute("height")?.parse().ok()?;
                let bandwidth: u64 = representation.attribute("bandwidth")?.parse().ok()?;
                if width == 0 || height == 0 || bandwidth == 0 {
                    return None;
                }
                videos.push((representation, width, height, bandwidth, bases[0].text()?));
            }
        }
    }
    if videos.is_empty() || videos.len() > 128 {
        return None;
    }

    let mut variants = Vec::new();
    for &(selected, width, height, bandwidth, url) in &videos {
        let manifest = has_audio.then(|| {
            let mut mpd = text.clone();
            for (node, ..) in videos.iter().rev() {
                if *node != selected {
                    mpd.replace_range(node.range(), "");
                }
            }
            mpd
        });
        variants.push(Variant {
            width,
            height,
            bandwidth,
            url: url.to_owned(),
            manifest,
        });
    }
    Some(variants)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MPD: &str = r#"<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="https://example.test/schema" type="static">
  <BaseURL>assets/</BaseURL><Period>
    <AdaptationSet contentType="video">
      <Representation width="640" height="360" bandwidth="600"><SegmentBase indexRange="10-20"><Initialization range="0-9"/></SegmentBase><BaseURL>low.mp4?a=1&amp;b=2</BaseURL></Representation>
      <Representation width="1280" height="720" bandwidth="3000"><SegmentBase indexRange="10-20"><Initialization range="0-9"/></SegmentBase><BaseURL>high.mp4</BaseURL></Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio"><Representation bandwidth="128"><SegmentBase indexRange="10-20"><Initialization range="0-9"/></SegmentBase><BaseURL>audio.mp4</BaseURL></Representation></AdaptationSet>
  </Period></MPD>"#;

    #[test]
    fn retains_one_video_and_audio_with_absolute_trusted_urls() {
        let base = Url::parse("https://cdn.trailers.xboxservices.com/movie/master.mpd").unwrap();
        let variants = parse(&base, MPD);
        assert_eq!(variants.len(), 2);
        assert_eq!(
            (variants[0].width, variants[0].height, variants[0].bandwidth),
            (640, 360, 600)
        );
        assert_eq!(
            variants[0].url,
            "https://cdn.trailers.xboxservices.com/movie/assets/low.mp4?a=1&b=2"
        );
        for (variant, absent) in variants.iter().zip(["high.mp4", "low.mp4"]) {
            let manifest = variant.manifest.as_deref().unwrap();
            assert!(!manifest.contains(absent));
            assert!(!manifest.contains("schemaLocation"));
            let document = Document::parse(manifest).unwrap();
            assert_eq!(
                document
                    .descendants()
                    .filter(|node| node.has_tag_name((DASH, "Representation")))
                    .count(),
                2
            );
            assert!(
                manifest.contains("https://cdn.trailers.xboxservices.com/movie/assets/audio.mp4")
            );
        }
    }

    #[test]
    fn rejects_untrusted_urls_and_unsupported_segment_types() {
        let base = Url::parse("https://cdn.trailers.xboxservices.com/movie/master.mpd").unwrap();
        assert!(
            parse(
                &base,
                &MPD.replace(
                    "audio.mp4",
                    "https://cdn.trailers.xboxservices.com.evil.test/a.mp4"
                )
            )
            .is_empty()
        );
        assert!(
            parse(
                &base,
                &MPD.replace("<SegmentBase", "<SegmentTemplate")
                    .replace("</SegmentBase>", "</SegmentTemplate>")
            )
            .is_empty()
        );
    }

    #[test]
    fn accepts_direct_video_without_a_separate_audio_set() {
        let base = Url::parse("https://cdn.trailers.xboxservices.com/movie/master.mpd").unwrap();
        let mpd = r#"<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static"><Period><AdaptationSet mimeType="video/mp4"><Representation width="640" height="360" bandwidth="600"><BaseURL>movie.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>"#;
        let variants = parse(&base, mpd);
        assert_eq!(variants.len(), 1);
        assert_eq!(
            variants[0].url,
            "https://cdn.trailers.xboxservices.com/movie/movie.mp4"
        );
        assert!(variants[0].manifest.is_none());
    }
}
