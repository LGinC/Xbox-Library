import { afterEach, expect, test } from "nsh/test";
import { loadTrailerCaptions, trailerCaptionText } from "../src/services/trailer-captions";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const base = "https://cdn.trailers.xboxservices.com/movie/";

test("standalone WebVTT captions retain lines, decode text and follow playback time", async () => {
  globalThis.fetch = async () => new Response("\uFEFFWEBVTT\r\n\r\nintro\r\n00:01.000 --> 00:03.500 align:start\r\n<v Guide>Hello &amp; welcome</v>\r\n第二行\r\n\r\n00:02.000 --> 00:04.000\r\n<i>Music</i>");
  const cues = await loadTrailerCaptions(base + "captions.vtt", new AbortController().signal);
  expect(cues).toEqual([
    { start: 1, end: 3.5, text: "Hello & welcome\n第二行" },
    { start: 2, end: 4, text: "Music" },
  ]);
  expect(trailerCaptionText(cues, 0)).toBe("");
  expect(trailerCaptionText(cues, 2)).toBe("Hello & welcome\n第二行\nMusic");
  expect(trailerCaptionText(cues, 4)).toBe("");
});

test("HLS subtitle segments map local timestamps to the video timeline", async () => {
  const requests: [string, string | undefined][] = [];
  const responses: Record<string, string> = {
    [base + "captions.m3u8"]: "#EXTM3U\n#EXTINF:6,\n0.vtt\n#EXTINF:6,\n1.vtt\n#EXT-X-ENDLIST",
    [base + "0.vtt"]: "WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000\n\n00:00:01.000 --> 00:00:02.000\nFirst",
    [base + "1.vtt"]: "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1440000,LOCAL:00:00:00.000\n\n00:00:00.500 --> 00:00:01.500\nSecond",
  };
  globalThis.fetch = async (input, options) => {
    requests.push([String(input), options?.redirect]);
    return new Response(responses[String(input)], { status: responses[String(input)] ? 200 : 404 });
  };
  const cues = await loadTrailerCaptions(base + "captions.m3u8", new AbortController().signal);
  expect(cues).toEqual([
    { start: 1, end: 2, text: "First" },
    { start: 6.5, end: 7.5, text: "Second" },
  ]);
  expect(requests).toEqual([[base + "captions.m3u8", "error"], [base + "0.vtt", "error"], [base + "1.vtt", "error"]]);
});

test("caption loading rejects untrusted segment URLs and canceled requests", async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return new Response("#EXTM3U\n#EXTINF:6,\nhttps://cdn.trailers.xboxservices.com.evil.test/steal.vtt\n#EXT-X-ENDLIST");
  };
  await expect(loadTrailerCaptions(base + "captions.m3u8", new AbortController().signal)).rejects.toThrow();
  expect(requests).toBe(1);
  expect(await loadTrailerCaptions("https://cdn.trailers.xboxservices.com.evil.test/captions.vtt", new AbortController().signal)).toEqual([]);
  const controller = new AbortController();
  controller.abort();
  expect(await loadTrailerCaptions(base + "captions.vtt", controller.signal)).toEqual([]);
  expect(requests).toBe(1);
});
