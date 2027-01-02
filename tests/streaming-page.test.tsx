import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { catalog, game, productId } from "./fixtures/xbox";

const desktop = { width: 1220, height: 800, reducedMotion: true };
const storage = (online: boolean) => ({ testLibrary: JSON.stringify({
  lang: "en", settings: { online }, games: [{ id: "m:hades", name: "Hades", source: "manual" }],
}) });

test("the header opens Play and its back button returns without running library shortcuts", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: storage(false) });
  await app.waitFor("id:game-m:hades");
  await app.press("id:play");
  await app.waitFor("id:stream-setup");
  expect(app.shows("id:play")).toBe(false);
  await app.keyboard.press("r");
  await app.keyboard.press("s");
  await app.press("id:stream-back");
  await app.waitFor("id:game-m:hades");
  expect(app.shows("id:next")).toBe(false);
  await app.keyboard.press("r");
  await app.waitFor("id:next");
});

test("offline mode disables both ways to start playing", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: storage(false) });
  await app.press("id:play");
  await app.waitFor(english["stream.offline"]);
  expect(app.enabled("id:stream-start")).toBe(false);
  expect(app.enabled("id:stream-browser")).toBe(false);
  await app.press("id:stream-console");
  expect(app.enabled("id:stream-start")).toBe(false);
  expect(app.enabled("id:stream-browser")).toBe(false);
  expect(app.openedUrls()).toEqual([]);
});

test("Play setup controls fit a phone viewport in both modes", async () => {
  const app = await open("../App.tsx", { width: 360, height: 800, platform: "android",
    reducedMotion: true, storage: storage(false) });
  await app.press("id:play");
  for (const mode of ["cloud", "console"]) {
    await app.wheel("id:stream-setup-scroll", { y: -600 });
    await app.press("id:stream-" + mode);
    expect(app.accessibility("id:stream-" + mode)?.selected).toBe(true);
    for (const id of ["stream-back", "stream-cloud", "stream-console"]) {
      const frame = app.layout("id:" + id);
      expect(!!frame && frame.width > 0 && frame.height > 0 && !frame.hidden && !frame.clipped && frame.x >= 0 && frame.y >= 0 &&
        frame.x + frame.width <= 360 && frame.y + frame.height <= 800).toBe(true);
    }
    await app.wheel("id:stream-setup-scroll", { y: 400 });
    await app.wheel("id:stream-setup-scroll", { y: 400 });
    for (const id of ["stream-start", "stream-browser"]) {
      const frame = app.layout("id:" + id);
      expect(!!frame && !frame.hidden && !frame.clipped && frame.y + frame.height <= 800).toBe(true);
    }
    await app.wheel("id:stream-setup-scroll", { y: -400 });
    await app.wheel("id:stream-setup-scroll", { y: -400 });
    expect(app.shows("id:stream-" + mode)).toBe(true);
  }
});

test("browser fallback works without a WebView and failed launches can be retried", async () => {
  let probes = 0;
  const app = await open("../App.tsx", { ...desktop, storage: storage(true), modules: {
    nsh: { "WebView.available": () => { probes++; return false; } },
  } });
  await app.press("id:play");
  await app.waitFor(english["stream.unavailable"]);
  expect(probes > 0).toBe(true);
  expect(app.enabled("id:stream-start")).toBe(false);
  expect(app.enabled("id:stream-browser")).toBe(true);
  const cloud = "https://www.xbox.com/play";
  await app.press("id:stream-browser");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()[0]).toBe(cloud);
  await app.failOpenUrls(cloud);
  await app.press("id:stream-browser");
  await app.waitFor(english["stream.browserFailed"]);
  expect(app.enabled("id:stream-browser")).toBe(true);
  await app.press("id:stream-browser");
  await app.waitUntil(() => app.openedUrls().length === 3);
  expect(app.shows(english["stream.browserFailed"])).toBe(true);
  await app.press("id:stream-console");
  await app.press("id:stream-browser");
  await app.waitUntil(() => app.openedUrls().length === 4 && !app.shows(english["stream.browserFailed"]));
  expect(app.openedUrls()[3]).toBe("https://play.xbox.com/remoteplay");
});

test("the small desktop setup scrolls down and back with enlarged text", async () => {
  const app = await open("../App.tsx", { width: 640, height: 530, fontScale: 1.4, storage: storage(false) });
  await app.press("id:play");
  await app.waitFor("id:stream-setup-scroll");
  for (let i = 0; i < 6; i++) await app.wheel("id:stream-setup-scroll", { y: 120 });
  const start = app.layout("id:stream-start");
  expect(!!start && !start.clipped && !start.hidden && start.y + start.height <= 530).toBe(true);
  for (let i = 0; i < 6; i++) await app.wheel("id:stream-setup-scroll", { y: -120 });
  const cloud = app.layout("id:stream-cloud");
  expect(!!cloud && !cloud.clipped && !cloud.hidden && cloud.y >= 0).toBe(true);
  await app.press("id:stream-console");
  for (let i = 0; i < 6; i++) await app.wheel("id:stream-setup-scroll", { y: 120 });
  expect(app.texts("id:stream-start").join("")).toBe(english["stream.start"]);
});

test("a cloud-capable game's Play action retains its product link", async () => {
  const id = "p:" + productId;
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    lang: "en", settings: { online: true },
    games: [{ id, productId, name: "Forza", source: "xbox", owned: true, localized: { en: { name: "Forza" } } }],
  }) }, network: {
    [catalog]: { body: { Products: [game] } },
    "POST https://emerald.xboxservices.com/xboxcomfd/products*": {
      body: { productSummaries: [{ productId, availableOn: ["XCloud"] }] },
    },
  } });
  await app.press("id:game-" + id);
  await app.waitFor("id:store-play");
  await app.press("id:store-play");
  await app.waitFor("id:stream-setup");
  await app.press("id:stream-browser");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()[0]).toBe("https://www.xbox.com/play/games/" + productId);
  await app.press("id:stream-back");
  await app.waitFor("id:game-" + id);
});

