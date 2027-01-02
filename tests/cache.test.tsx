import { expect, test } from "nsh/test";
import { open } from "./openApp";
import chinese from "../locales/zh-CN.json";
import { catalog, productId } from "./fixtures/xbox";

test("clearing the cache preserves the library and reloads game details", async () => {
  const id = "p:" + productId;
  let calls = 0;
  const start = Date.UTC(2026, 0, 1);
  const app = await open("../App.tsx", {
    width: 1220, height: 800, clock: { time: start }, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({
      lang: "zh-CN", settings: { online: true },
      games: [{ id, name: "Racing", productId, source: "xbox", localized: { "zh-CN": { name: "赛车", nameVerified: true } } }],
      marks: { [id]: { note: "保留的笔记" } },
      mc: { [id]: { status: "ok", genres: [], ts: start } }, hltb: { [id]: { status: "ok", ts: start } },
    }) },
    network: { [catalog]: () => ({ delay: ++calls === 2 ? 1000 : 0, body: { Products: [{ ProductId: productId, LocalizedProperties: [
      { Language: "zh-CN", ProductDescription: "游戏介绍",
        Images: [
          { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
          { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
        ],
        CMSVideos: [{ VideoPurpose: "trailer",
          HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/preview.m3u8" }] },
    ] }] } }) },
  });

  await app.press("id:game-" + id);
  await app.waitFor("游戏介绍");
  expect(calls).toBe(1);
  await app.press("id:close");
  await app.press("id:settings");
  await app.waitFor("id:clear-cache");
  const nonzero = () => app.texts().some(text => text.startsWith(chinese["cache.size"].split("%{size}")[0]) &&
    /[1-9][\d.]* (?:B|KiB|MiB)$/.test(text));
  await app.waitUntil(nonzero);

  app.onDialog(dialog => dialog.buttons[0]);
  await app.press("id:clear-cache");
  expect(app.shows("id:settings-panel")).toBe(true);
  await app.waitUntil(nonzero);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("游戏介绍");
  expect(calls).toBe(1);
  await app.press("id:close");

  // A refresh already in flight must not refill the cache after the user clears it.
  app.clock!.pause();
  app.clock!.setSystemTime(start + 8 * 86400000);
  await app.press("id:game-" + id);
  await app.waitUntil(() => calls === 2);
  await app.press("id:close");
  await app.press("id:settings");
  await app.waitUntil(nonzero);
  app.onDialog(dialog => dialog.buttons[1]);
  await app.press("id:clear-cache");
  await app.waitFor(chinese["cache.size"].replace("%{size}", "0 B"));
  expect(app.enabled("id:clear-cache")).toBe(false);
  expect(app.shows("id:settings-panel")).toBe(true);
  const saved = JSON.parse(app.storage().testLibrary);
  expect(saved.games[0].id).toBe(id);
  expect(saved.marks[id].note).toBe("保留的笔记");

  await app.clock!.runFor(1100);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("游戏介绍");
  expect(calls).toBe(3);
});
