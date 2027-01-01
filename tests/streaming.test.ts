import { expect, test } from "nsh/test";
import { sortedStreamRegions, streamMessage, streamPage, streamUrl } from "../src/services/streaming";

test("server list sorts measured latency ascending with zero valid and unmeasurable servers last", () => {
  const regions = [{ name: "JapanEast", latency: 81 }, { name: "KoreaCentral", latency: 32 },
    { name: "WestUS", latency: null }, { name: "Europe" }, { name: "Local", latency: 0 }];
  expect(sortedStreamRegions(regions).map(region => region.name)).toEqual(["Local", "KoreaCentral", "JapanEast", "Europe", "WestUS"]);
  expect(regions[0].name).toBe("JapanEast");
});

test("native messages and entry links cannot supply arbitrary navigation or native commands", () => {
  expect(streamUrl("cloud", "9NBLGGH5R558")).toBe("https://www.xbox.com/play/games/9NBLGGH5R558");
  expect(streamUrl("cloud", "../remoteplay")).toBe("https://www.xbox.com/play");
  expect(streamUrl("console", "9NBLGGH5R558")).toBe("https://play.xbox.com/remoteplay");
  expect(streamPage("https://www.xbox.com/en-US/play")).toBe(true);
  for (const url of ["https://play.xbox.com.evil.example", "https://login.live.com/", "http://play.xbox.com/", "https://user@play.xbox.com/", "https://www.xbox.com/store"]) {
    expect(streamPage(url)).toBe(false);
  }
  for (const raw of ["null", "not json", "x".repeat(32769),
    JSON.stringify({ channel: "xbox-library-stream", type: "openUrl", url: "https://evil.example" }),
    JSON.stringify({ channel: "xbox-library-stream", type: "server", region: "https://evil.example" }),
    JSON.stringify({ channel: "xbox-library-stream", type: "regions", regions: Array(65).fill("JapanEast") })]) {
    expect(streamMessage(raw)).toBe(undefined);
  }
});

test("region messages normalize trusted origins and reject unsafe endpoints", () => {
  const message = (baseUri: unknown) => JSON.stringify({ channel: "xbox-library-stream", type: "regions", regions: [{
    name: "JapanEast", baseUri,
  }] });
  const origin = "https://japaneast.gssv-play-prod.xboxlive.com";
  expect(streamMessage(message(origin + "/private?token=secret#fragment"))).toEqual({ type: "regions", regions: [
    { name: "JapanEast", baseUri: origin + "/" },
  ] });
  for (const invalid of [null, "", "https://gssv-play-prod.xboxlive.com/", "http://japaneast.gssv-play-prod.xboxlive.com/",
    "https://user:secret@japaneast.gssv-play-prod.xboxlive.com/", origin + ":444/",
    "https://japaneast.gssv-play-prod.xboxlive.com.evil.example/", origin + "/" + "x".repeat(256)]) {
    expect(streamMessage(message(invalid))).toBe(undefined);
  }
});
