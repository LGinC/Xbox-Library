use super::*;

const MASTER: &str = "https://cdn.trailers.xboxservices.com/game/main.m3u8?packagedStreaming=true";
const DYNAMIC_MASTER: &str = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/main.m3u8?packagedStreaming=true";
const HLS: &str = r#"#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="English, stereo",DEFAULT=YES,URI="../audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=900,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="main"
best.mp4.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=300,RESOLUTION=1920x1080,AUDIO="main"
other.mp4.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=320x180,AUDIO="main"
small.mp4.m3u8
"#;

#[test]
fn only_trusted_and_complete_audio_groups_are_used() {
    for bad in [
        "http://cdn.trailers.xboxservices.com/a",
        "//other.example/b",
        "https://cdn.trailers.xboxservices.com@other.example/c",
    ] {
        assert!(variants(MASTER, &HLS.replace("../audio.m3u8", bad)).is_empty());
        assert!(
            variants(MASTER, &HLS.replace("best.mp4.m3u8", bad))[0]
                .url
                .ends_with("other.mp4.m3u8")
        );
    }
    assert!(variants(MASTER, "#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360\n").is_empty());
    assert!(
        variants(
            MASTER,
            &HLS.replace("GROUP-ID=\"main\"", "GROUP-ID=\"missing\"")
        )
        .is_empty()
    );
}

#[test]
fn dynamic_media_playlists_keep_trusted_relative_video_and_audio() {
    let tracks = variants(DYNAMIC_MASTER, HLS);
    assert_eq!(tracks.len(), 2);
    assert_eq!(
        tracks[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/best.mp4.m3u8"
    );
    assert!(tracks[0].manifest.as_deref().unwrap().contains(
        "URI=\"https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/audio.m3u8\""
    ));
    assert_eq!(
        TrailerPlaylist::preview(DYNAMIC_MASTER.into(), HLS.into()),
        Some(tracks[1].url.clone())
    );

    let mpd = r#"<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static"><Period>
      <AdaptationSet contentType="video"><Representation width="640" height="360" bandwidth="600"><BaseURL>video.mp4</BaseURL></Representation></AdaptationSet>
      <AdaptationSet contentType="audio"><Representation bandwidth="128"><BaseURL>audio.mp4</BaseURL></Representation></AdaptationSet>
    </Period></MPD>"#;
    let tracks = variants(
        &DYNAMIC_MASTER.replace(".m3u8?packagedStreaming=true", ".mpd"),
        mpd,
    );
    assert_eq!(tracks.len(), 1);
    assert_eq!(
        tracks[0].url,
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/video.mp4"
    );
    assert!(tracks[0].manifest.as_deref().unwrap().contains(
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/game/audio.mp4"
    ));
}

#[test]
fn dynamic_media_playlists_reject_untrusted_hosts_and_paths() {
    for bad in [
        "http://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/a.m3u8",
        "https://cdn-dynmedia-1.microsoft.com.evil.example/is/content/microsoftassets/a.m3u8",
        "https://cdn-dynmedia-1.microsoft.com@evil.example/is/content/microsoftassets/a.m3u8",
        "https://cdn-dynmedia-1.microsoft.com:8443/is/content/microsoftassets/a.m3u8",
        "https://cdn-dynmedia-1.microsoft.com/is/content/other/a.m3u8",
        "../../other/a.m3u8",
        "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/a.m3u8#fragment",
    ] {
        assert!(variants(bad, HLS).is_empty());
        assert!(variants(DYNAMIC_MASTER, &HLS.replace("../audio.m3u8", bad)).is_empty());
    }
    assert!(variants(MASTER, &HLS.replace("../audio.m3u8", DYNAMIC_MASTER)).is_empty());
}

#[tokio::test]
async fn player_gets_one_video_with_audio_and_disposing_closes_the_listener() {
    let playlist = TrailerPlaylist::open(MASTER.into(), HLS.into())
        .await
        .unwrap();
    let tracks = playlist.tracks();
    assert_eq!(tracks.len(), 2);
    assert_eq!(tracks[0].height, 1080);
    assert_eq!(
        tracks[0].url,
        "https://cdn.trailers.xboxservices.com/game/best.mp4.m3u8"
    );
    assert_eq!(
        TrailerPlaylist::preview(MASTER.into(), HLS.into()),
        Some(tracks[1].url.clone())
    );
    let url = Url::parse(&tracks[0].source).unwrap();
    let addr = ("127.0.0.1", url.port().unwrap());
    for (method, path) in [
        ("GET", url.path()),
        ("HEAD", url.path()),
        ("GET", "/unknown"),
    ] {
        let mut socket = TcpStream::connect(addr).await.unwrap();
        let request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).await.unwrap();
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        if path == "/unknown" {
            assert!(headers.contains("404"));
        } else if method == "HEAD" {
            assert!(headers.contains("200 OK") && body.is_empty());
        } else {
            assert!(body.contains("URI=\"https://cdn.trailers.xboxservices.com/audio.m3u8\""));
            assert!(body.contains(&tracks[0].url));
            assert_eq!(body.matches("#EXT-X-STREAM-INF:").count(), 1);
        }
    }
    drop(playlist);
    tokio::task::yield_now().await;
    assert!(TcpStream::connect(addr).await.is_err());
}
