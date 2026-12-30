use super::*;

fn cue(start: f64, end: f64, text: &str) -> TrailerCue {
    TrailerCue {
        start,
        end,
        text: text.into(),
    }
}

#[test]
fn webvtt_keeps_lines_decodes_markup_and_indexes_overlapping_voices() {
    let mut timeline = Timeline::default();
    timeline.append("\u{feff}WEBVTT\r\n\r\nintro\r\n00:01.000 --> 00:03.500 align:start\r\n<v Guide>Hello &amp; welcome</v>\r\n第二行\r\n\r\n00:02.000 --> 00:04.000\r\n<i>Music</i>", None, 0.0).unwrap();
    assert_eq!(
        timeline.spans().unwrap(),
        [
            cue(1.0, 2.0, "Hello & welcome\n第二行"),
            cue(2.0, 3.5, "Hello & welcome\n第二行\nMusic"),
            cue(3.5, 4.0, "Music"),
        ]
    );
}

#[test]
fn local_timestamps_are_relative_to_the_first_mapping_in_playlist_order() {
    let mut timeline = Timeline::default();
    timeline.append("WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000\n\n00:00:01.000 --> 00:00:02.000\nFirst", None, 0.0).unwrap();
    timeline.append("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1440000,LOCAL:00:00:00.000\n\n00:00:00.500 --> 00:00:01.500\nSecond", None, 6.0).unwrap();
    assert_eq!(
        timeline.spans().unwrap(),
        [cue(1.0, 2.0, "First"), cue(6.5, 7.5, "Second")]
    );
}

#[test]
fn mapped_segments_unwrap_the_mpeg_clock_and_deduplicate_boundary_cues() {
    let mut timeline = Timeline::default();
    let header = "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:8589844592,LOCAL:00:00:00.000\n";
    timeline
        .append("00:02.000 --> 00:03.000\nShared", Some(header), 4.0)
        .unwrap();
    timeline.append("WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:01.000,MPEGTS:90000\n\n00:01.000 --> 00:02.000\nShared\n\n00:02.000 --> 00:03.000\nNext", None, 6.0).unwrap();
    assert_eq!(
        timeline.spans().unwrap(),
        [cue(6.0, 7.0, "Shared"), cue(7.0, 8.0, "Next")]
    );
}

#[test]
fn only_finite_trusted_unencrypted_vtt_playlists_are_accepted() {
    let base = Url::parse("https://cdn.trailers.xboxservices.com/movie/captions.m3u8").unwrap();
    let manifest = "#EXTM3U\n#EXT-X-MAP:URI=\"header.vtt\"\n#EXTINF:6,\n0.vtt\n#EXTINF:6,\n1.webvtt?track=1\n#EXT-X-ENDLIST";
    let files = segments(&base, manifest).unwrap();
    assert_eq!(
        files[0].url,
        "https://cdn.trailers.xboxservices.com/movie/0.vtt"
    );
    assert_eq!(files[1].start, 6.0);
    assert_eq!(
        files[1].map.as_deref(),
        Some("https://cdn.trailers.xboxservices.com/movie/header.vtt")
    );
    for bad in [
        "https://cdn.trailers.xboxservices.com.evil.test/steal.vtt",
        "//evil.test/cc.vtt",
        "a.vtt#fragment",
        "track.mp4",
        "#EXT-X-KEY:METHOD=AES-128\nx.vtt",
        "#EXT-X-BYTERANGE:22\nx.vtt",
    ] {
        assert!(segments(&base, &manifest.replace("0.vtt", bad)).is_err());
    }
    assert!(
        segments(
            &base,
            &manifest.replace("header.vtt", "//evil.test/header.vtt")
        )
        .is_err()
    );
    assert!(segments(&base, &manifest.replace("#EXT-X-ENDLIST", "")).is_err());
    assert!(
        segments(
            &base,
            &format!(
                "#EXTM3U\n{}#EXT-X-ENDLIST",
                "#EXTINF:1,\nx.vtt\n".repeat(513)
            )
        )
        .is_err()
    );
}
