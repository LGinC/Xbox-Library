use std::ops::Range;

use roxmltree::{Document, Node};
use url::Url;

use super::{Manifest, Selection, TrailerRendition, Variant, audio, trusted};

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

fn is_caption(node: Node<'_, '_>) -> bool {
    matches!(kind(node), Some("text" | "subtitle"))
        || node.descendants().filter(Node::is_element).any(|child| {
            matches!(child.attribute("mimeType"), Some("application/ttml+xml"))
                || child
                    .attribute("codecs")
                    .is_some_and(|codecs| codecs.starts_with("wvtt") || codecs.starts_with("stpp"))
        })
}

fn track_name<'a, 'input>(set: Node<'a, 'input>) -> &'a str {
    children(set, "Label")
        .iter()
        .find_map(Node::text)
        .or_else(|| set.attribute("id"))
        .or_else(|| {
            children(set, "Representation")
                .iter()
                .find_map(|node| node.attribute("id"))
        })
        .unwrap_or_default()
}

fn default_flag(name: &str) -> bool {
    matches!(name, "dm-isDefault" | "isDefault")
}

fn captions(base: &Url, set: Node<'_, '_>, tracks: &mut Vec<TrailerRendition>) {
    let name = track_name(set);
    let language = name
        .strip_prefix("CC ")
        .or_else(|| set.attribute("lang"))
        .unwrap_or_default();
    // Segmented MP4/TTML captions can use the matching HLS WebVTT rendition.
    for node in set
        .descendants()
        .filter(|node| node.has_tag_name((DASH, "BaseURL")))
    {
        let parent = node.parent().unwrap();
        if parent
            .children()
            .filter(Node::is_element)
            .any(|child| child.tag_name().name().starts_with("Segment"))
            || set
                .children()
                .filter(Node::is_element)
                .any(|child| child.tag_name().name().starts_with("Segment"))
        {
            continue;
        }
        if let Some(url) = absolute(base, node)
            && (url
                .split('?')
                .next()
                .is_some_and(|path| path.to_ascii_lowercase().ends_with(".vtt"))
                || parent
                    .attribute("mimeType")
                    .or_else(|| set.attribute("mimeType"))
                    == Some("text/vtt"))
        {
            TrailerRendition::new(language, false, false, Some(url)).push(tracks);
        }
    }
}

pub(super) fn parse(base: &Url, text: &str, selection: Selection<'_>) -> Manifest {
    parse_inner(base, text, selection).unwrap_or_default()
}

// A local MPD must only refer to the original Xbox CDN, including its audio tracks.
fn normalized(base: &Url, text: &str, tracks: &mut Vec<TrailerRendition>) -> Option<String> {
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
    let mut skipped_until = 0;
    for node in document.descendants().filter(Node::is_element) {
        let range = node.range();
        if range.start < skipped_until {
            continue;
        }
        if node.has_tag_name((DASH, "AdaptationSet")) && is_caption(node) {
            captions(base, node, tracks);
            skipped_until = range.end;
            replacements.push((range, String::new()));
            continue;
        }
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

fn parse_inner(base: &Url, text: &str, selection: Selection<'_>) -> Option<Manifest> {
    // shortcut: supports static SegmentBase DASH, extend for other profiles when needed.
    let mut result = Manifest::default();
    let text = normalized(base, text, &mut result.captions)?;
    let document = Document::parse(&text).ok()?;
    let periods = children(document.root_element(), "Period");
    let [period] = periods.as_slice() else {
        return None;
    };
    let sets = children(*period, "AdaptationSet");
    let mut videos = Vec::new();
    let mut audio_sets = Vec::new();
    for set in sets {
        let media = kind(set)?;
        if media != "video" && media != "audio" {
            return None;
        }
        if media == "audio" {
            let name = track_name(set);
            let ad = name.strip_prefix("AD ");
            let description = ad.is_some()
                || children(set, "Accessibility")
                    .iter()
                    .any(|node| node.attribute("value") == Some("description"));
            let original = name == "[Original]"
                || (!description
                    && (children(set, "Role")
                        .iter()
                        .any(|node| node.attribute("value") == Some("main"))
                        || set.descendants().flat_map(|node| node.attributes()).any(
                            |attribute| {
                                default_flag(attribute.name()) && attribute.value() == "true"
                            },
                        )));
            let language = ad.or_else(|| set.attribute("lang")).unwrap_or_default();
            let track = TrailerRendition::new(language, description, original, None);
            audio_sets.push((set, track.id.clone()));
            track.push(&mut result.audio);
        }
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

    let selected_audio = audio(&result.audio, selection);
    let selected_set = selected_audio
        .and_then(|track| audio_sets.iter().find(|(_, id)| *id == track.id))
        .or_else(|| audio_sets.first())
        .map(|(set, _)| *set);
    result.selected_audio = selected_audio.map(|track| track.id.clone());
    let render = |video: Option<Node<'_, '_>>| {
        let mut mpd = text.clone();
        let mut changes: Vec<_> = audio_sets
            .iter()
            .filter(|(node, _)| Some(*node) != selected_set)
            .map(|(node, _)| (node.range(), ""))
            .collect();
        if let Some(set) = selected_set
            && audio_sets.len() > 1
        {
            changes.extend(
                children(set, "Role")
                    .iter()
                    .filter_map(|node| node.attribute_node("value"))
                    .map(|value| (value.range_value(), "main")),
            );
            changes.extend(
                set.descendants()
                    .flat_map(|node| node.attributes())
                    .filter(|attribute| default_flag(attribute.name()))
                    .map(|attribute| (attribute.range_value(), "true")),
            );
        }
        if let Some(video) = video {
            changes.extend(
                videos
                    .iter()
                    .filter(|(node, ..)| *node != video)
                    .map(|(node, ..)| (node.range(), "")),
            );
        }
        changes.sort_unstable_by_key(|(range, _)| range.start);
        for (range, replacement) in changes.into_iter().rev() {
            mpd.replace_range(range, replacement);
        }
        mpd
    };
    if audio_sets.len() > 1 || !result.captions.is_empty() {
        result.auto = Some(render(None));
    }
    for &(selected, width, height, bandwidth, url) in &videos {
        result.variants.push(Variant {
            width,
            height,
            bandwidth,
            url: url.to_owned(),
            manifest: selected_set.map(|_| render(Some(selected))),
        });
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(base: &Url, text: &str) -> Vec<Variant> {
        super::parse(
            base,
            text,
            Selection {
                locale: "en",
                audio: "",
            },
        )
        .variants
    }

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
    fn selects_store_description_and_extracts_vtt_using_dash_labels() {
        let base = Url::parse("https://cdn.trailers.xboxservices.com/movie/master.mpd").unwrap();
        let text = MPD.replace("<AdaptationSet contentType=\"audio\">", r#"<AdaptationSet contentType="audio" lang="eng">"#)
            .replace(r#"<Representation bandwidth="128">"#, r#"<Representation bandwidth="128" id="[Original]" dm-isDefault="true">"#)
            .replace("</Period>", r#"
    <AdaptationSet contentType="audio" lang="zho">
      <Representation bandwidth="128" id="AD zh-hans" dm-isDefault="false"><BaseURL>zh-audio.mp4</BaseURL></Representation>
      <Role value="alternate"/><Label>AD zh-hans</Label><Accessibility value="description"/>
    </AdaptationSet>
    <AdaptationSet contentType="text" lang="zho" mimeType="text/vtt">
      <Representation bandwidth="256" id="CC zh-hans"><BaseURL>captions.vtt?x=1</BaseURL></Representation>
      <Label>CC zh-hans</Label><Accessibility value="caption"/>
    </AdaptationSet></Period>"#);
        let default = super::parse(
            &base,
            &text,
            Selection {
                locale: "zh-CN",
                audio: "",
            },
        );
        assert_eq!(default.selected_audio.as_deref(), Some("original"));
        let default_source = default.variants[0].manifest.as_deref().unwrap();
        assert!(default_source.contains("[Original]") && !default_source.contains("zh-audio.mp4"));
        let manifest = super::parse(
            &base,
            &text,
            Selection {
                locale: "zh-CN",
                audio: "ad:zh-hans",
            },
        );
        assert_eq!(manifest.selected_audio.as_deref(), Some("ad:zh-hans"));
        assert_eq!(manifest.audio.len(), 2);
        assert_eq!(manifest.captions[0].id, "zh-hans");
        assert_eq!(
            manifest.captions[0].url.as_deref(),
            Some("https://cdn.trailers.xboxservices.com/movie/assets/captions.vtt?x=1")
        );
        let auto = manifest.auto.unwrap();
        assert!(auto.contains("low.mp4") && auto.contains("high.mp4"));
        assert!(auto.contains(r#"id="AD zh-hans" dm-isDefault="true""#));
        assert!(auto.contains(r#"<Role value="main"/>"#));
        assert!(!auto.contains("[Original]") && !auto.contains("captions.vtt"));
        assert_eq!(manifest.variants.len(), 2);
        assert!(
            manifest.variants[0]
                .manifest
                .as_deref()
                .unwrap()
                .contains("zh-audio.mp4")
        );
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
