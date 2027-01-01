import { expect, open, test } from "nsh/test";

test("production Play reports enhancements or current-site incompatibility without signing in", async () => {
  const app = await open("../../App.tsx", { width: 1220, height: 800, network: "live", storage: {
    testLibrary: JSON.stringify({ lang: "en", settings: { online: true }, games: [{ id: "m:fixture", name: "Fixture", source: "manual" }] }),
  } });
  await app.waitFor("id:play");
  await app.press("id:play");
  for (const mode of ["cloud", "console"]) {
    await app.press("id:stream-" + mode);
    await app.waitFor("id:stream-start");
    await app.waitUntil(() => app.enabled("id:stream-start"));
    await app.press("id:stream-start");
    await app.waitUntil(() => app.enabled("id:stream-enhancements") || app.shows("id:stream-enhancement-unavailable") ||
      app.shows("id:stream-enhancement-failed"), { timeout: 45000 });
    expect(app.shows("id:stream-enhancement-failed")).toBe(false);
    console.log("unsigned production page", mode, app.enabled("id:stream-enhancements") ? "enhancements ready" : "new Xbox site reported as unsupported");
    await app.press("id:stream-finish");
    await app.waitFor("id:stream-setup");
    expect(app.shows("id:stream-webview")).toBe(false);
  }
}, 120000);
