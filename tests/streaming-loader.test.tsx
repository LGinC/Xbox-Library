import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";

test("a stale enhancement asset failure cannot replace a successful retry", async () => {
  const app = await open("./fixtures/streaming-asset-race.tsx", {
    width: 1220, height: 800, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: true }, games: [{ id: "m:hades", name: "Hades", source: "manual" }],
    }) },
    modules: { nsh: { "WebView.available": () => true } },
  });
  await app.waitFor("id:stream-setup");
  await app.waitUntil(() => app.enabled("id:stream-start"));
  await app.press("id:stream-start");
  await app.waitUntil(() => app.texts("id:fixture-requests").join("") === "1");
  await app.press("id:stream-retry");
  await app.waitUntil(() => app.texts("id:fixture-requests").join("") === "2");
  await app.press("id:fixture-resolve-second");
  await app.waitFor("id:stream-webview");
  await app.press("id:fixture-reject-first");
  await app.waitUntil(() => app.texts("id:fixture-rejected").join("") === "rejected");
  expect(app.shows(english["stream.enhancementFailed"])).toBe(false);
  await app.press("id:stream-finish");
  await app.waitFor("id:stream-setup");
});
