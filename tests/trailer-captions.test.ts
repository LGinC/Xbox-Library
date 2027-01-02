import { expect, test, type StubResponse } from "nsh/test";
import { open } from "./openApp";
import { Xbox } from "xbox-native";
import { trailerCaptionText } from "../src/services/trailer-captions";
import { catalog, game, productId } from "./fixtures/xbox";

const base = "https://cdn.trailers.xboxservices.com/movie/";

test("caption display follows half-open spans, gaps and backward seeks", () => {
  const cues = [
    { start: 1, end: 2, text: "Hello & welcome\n第二行" },
    { start: 2, end: 3.5, text: "Hello & welcome\n第二行\nMusic" },
    { start: 3.5, end: 4, text: "Music" },
    { start: 6.5, end: 7.5, text: "Second" },
  ];
  expect(trailerCaptionText(cues, 0)).toBe("");
  expect(trailerCaptionText(cues, 2)).toBe("Hello & welcome\n第二行\nMusic");
  expect(trailerCaptionText(cues, 3.5)).toBe("Music");
  expect(trailerCaptionText(cues, 4)).toBe("");
  expect(trailerCaptionText(cues, 7)).toBe("Second");
  expect(trailerCaptionText(cues, 1)).toBe("Hello & welcome\n第二行");
});

test("canceled and untrusted caption requests return no track", async () => {
  const track = { id: "en", language: "en", description: false, original: false, url: base + "captions.vtt" };
  const controller = new AbortController();
  controller.abort();
  expect((await Xbox.trailerCaptions([track], "en", controller.signal)).cues).toEqual([]);
  const url = "https://cdn.trailers.xboxservices.com.evil.test/captions.vtt";
  expect((await Xbox.trailerCaptions([{ ...track, url }], "en", new AbortController().signal)).cues).toEqual([]);
});

test("switching captions cancels HLS loading; invalid playlists and redirects never fetch their targets", async () => {
  const id = "p:" + productId;
  const master = base + "master.m3u8";
  const subtitle = base + "captions.m3u8";
  const body = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC en-us",LANGUAGE="eng",URI="captions.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,SUBTITLES="s"',
    "high.mp4.m3u8",
  ].join("\n");
  const manifest = '#EXTM3U\n#EXT-X-MAP:URI="header.vtt"\n#EXTINF:6,\n0.vtt\n#EXTINF:6,\n1.vtt\n#EXT-X-ENDLIST';
  let attempt = 0;
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, reducedMotion: true, clock: {},
    storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: true }, games: [{ id, productId, name: "Forza", source: "xbox" }],
      mc: { [id]: { status: "ok", genres: [], ts: Date.now() } }, hltb: { [id]: { status: "ok", ts: Date.now() } },
    }) },
    network: {
      [catalog]: { body: { Products: [{ ...game, LocalizedProperties: [{ Language: "en-US", CMSVideos: [{ VideoPurpose: "trailer", HLS: master }] }] }] } },
      [master]: { body },
      [subtitle]: (): StubResponse => {
        attempt++;
        if (attempt === 1) return { body: manifest, delay: 300 };
        if (attempt === 2) return { body: manifest.replace("1.vtt", "https://cdn.trailers.xboxservices.com.evil.test/steal.vtt") };
        if (attempt === 3) return { status: 302, headers: { location: base + "redirect.vtt" } };
        if (attempt === 4) return { body: manifest, headers: { "content-length": "262145" } };
        return { body: manifest };
      },
      [base + "header.vtt"]: { body: "WEBVTT\n" },
      [base + "0.vtt"]: { body: "00:01.000 --> 00:02.000\nFirst" },
      [base + "1.vtt"]: { body: "00:06.500 --> 00:07.500\nSecond" },
    },
  });
  await app.waitFor("id:game-" + id);
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  const cc = "id:trailer-cc-toggle";
  await app.waitUntil(() => attempt === 1 && app.accessibility(cc)?.selected === true);
  await app.press(cc);
  await app.wait(350);
  for (const n of [2, 3, 4]) {
    await app.press(cc);
    await app.waitUntil(() => attempt === n && app.accessibility(cc)?.selected === false);
  }
  await app.press(cc);
  await app.waitUntil(() => app.requests().some(r => r.url === base + "1.vtt"));
  const requests = app.requests().filter(r => r.url.includes("cdn.trailers.xboxservices.com") && r.url !== master);
  expect(requests.map(r => r.url)).toEqual([subtitle, subtitle, subtitle, subtitle, subtitle, base + "header.vtt", base + "0.vtt", base + "1.vtt"]);
  expect(requests.every(r => !Object.keys(r.headers).some(k => k.toLowerCase() === "authorization"))).toBe(true);
  expect(app.accessibility(cc)?.selected).toBe(true);
});
