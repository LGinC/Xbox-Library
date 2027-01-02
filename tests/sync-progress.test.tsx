import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, owned, catalog, collections, orders, productId, titleHistory } from "./fixtures/xbox";

const desktop = {
  width: 1000,
  height: 740,
  storage: {
    testLibrary: JSON.stringify({ lang: "en", settings: { online: false } }),
  },
};

test("settings can refresh Xbox while a score lookup is pending and keep completed results", async () => {
  const app = await open("../App.tsx", {
    ...desktop,
    network: {
      ...auth, ...owned,
      "GET https://backend.metacritic.com/*/search/*": { status: 404 },
      "GET https://howlongtobeat.com/*": { delay: 8000, status: 403 },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:settings");
  await app.press("Refresh scores");
  await app.waitFor("Metacritic 1/1 · HowLongToBeat 0/1");
  await app.press("id:settings");
  await app.waitFor("Refresh from Xbox");
  expect(app.enabled("Refresh from Xbox")).toBe(true);
  expect(app.enabled("Refresh scores")).toBe(false);
  const saved = () => JSON.parse(app.storage().testLibrary);
  const before = saved().sync.libAt;
  await app.press("Refresh from Xbox");
  await app.waitUntil(() => saved().sync.libAt > before && !app.shows("id:sync-progress"), { timeout: 3000 });
  expect(saved().mc["p:" + productId].status).toBe("notfound");
  expect(saved().hltb?.["p:" + productId]).toBe(undefined);
  expect(saved().sync.fetchAt == null).toBe(true);
});

test("orders refresh interrupts an in-flight Xbox sync and keeps the new result", async () => {
  let attempts = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    network: {
      ...auth, ...owned,
      [collections]: () => ++attempts === 1
        ? { delay: 3500, body: { items: [] } }
        : { ...owned[collections], delay: 500 },
      [titleHistory]: { ...owned[titleHistory], delay: 3500 },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("Loading Xbox inventory… (page 1)");
  await app.press("id:orders");
  expect(app.enabled("id:orders-sync")).toBe(true);
  await app.press("id:orders-sync");
  await app.waitFor("Loading play history… (page 1)", { timeout: 2500 });
  expect(app.accessibility("id:sync-progress")?.name).toBe("Loading play history… (page 1)");
  await app.waitUntil(() => !app.shows("id:sync-progress"), { timeout: 10000 });
  expect(attempts).toBe(2);
  expect(app.requests().filter(request => request.url.includes("titlehub.xboxlive.com")).length).toBe(1);
  expect(JSON.parse(app.storage().testLibrary).games.map((item: { productId: string }) => item.productId)).toEqual([productId]);
});

test("refresh cancels a pending translation before starting the next sync", async () => {
  let translations = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { testLibrary: '{"lang":"zh-CN","settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [catalog]: request => request.url.includes("languages=zh-cn") && ++translations === 1
        ? { delay: 8000, status: 400 } : owned[catalog],
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("正在加载本地化资料…（0 / 1）");
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitFor("极限竞速", { timeout: 3000 });
  expect(translations).toBe(2);
  await app.waitUntil(() => !app.shows("id:sync-progress"));
});

test("sync labels each inventory page and restarts numbering for play history and orders", async () => {
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { testLibrary: '{"lang":"zh-CN","settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [collections]: request => ({
        delay: 500,
        body: JSON.parse(request.body!).continuationToken ? owned[collections].body : { items: [], continuationToken: "next" },
      }),
      [titleHistory]: { ...owned[titleHistory], delay: 500 },
      [orders]: { ...owned[orders], delay: 500 },
    },
  });
  await app.press("连接 Xbox");
  for (const label of [
    "正在加载 Xbox 游戏库…（第 1 页）",
    "正在加载 Xbox 游戏库…（第 2 页）",
    "正在加载游玩记录…（第 1 页）",
    "正在加载订单…（第 1 页）",
  ]) {
    await app.waitFor(label);
    expect(app.accessibility("id:sync-progress")?.name).toBe(label);
  }
});

for (const request of [
  { name: "collections", route: collections, host: "collections.mp.microsoft.com", body: owned[collections].body },
  { name: "catalog", route: catalog, host: "displaycatalog.mp.microsoft.com", body: owned[catalog].body },
]) {
  test(`sync shows accessible progress while reading ${request.name} and clears it on success`, async () => {
    const app = await open("../App.tsx", {
      ...desktop,
      network: { ...auth, ...owned, [request.route]: { delay: 2000, body: request.body } },
    });
    await app.press("Connect with Xbox");
    await app.waitUntil(() => app.requests().some(item => item.url.includes(request.host)) && app.shows("id:sync-progress"), { timeout: 10000 });
    const progress = app.accessibility("id:sync-progress");
    expect(progress?.role).toBe("progressbar");
    expect(!!progress?.name).toBe(true);
    await app.waitFor("id:game-p:" + productId, { timeout: 10000 });
    await app.waitUntil(() => !app.shows("id:sync-progress"), { timeout: 10000 });
  });
}

test("sync clears accessible progress when the Collections request fails", async () => {
  const app = await open("../App.tsx", {
    ...desktop,
    network: { ...auth, ...owned, [collections]: { delay: 2000, status: 400 } },
  });
  await app.press("Connect with Xbox");
  await app.waitUntil(() => app.requests().some(item => item.url.includes("collections.mp.microsoft.com")) && app.shows("id:sync-progress"), { timeout: 10000 });
  const progress = app.accessibility("id:sync-progress");
  expect(progress?.role).toBe("progressbar");
  expect(!!progress?.name).toBe(true);
  await app.waitUntil(() => {
    const name = app.accessibility("role:status")?.name;
    return !app.shows("id:sync-progress") && !!name && name !== progress?.name;
  }, { timeout: 10000 });
  expect(app.shows("id:game-p:" + productId)).toBe(false);
});
