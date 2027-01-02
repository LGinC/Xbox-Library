import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { catalog, game, productId } from "./fixtures/xbox";

const localizedGame = {
  ...game,
  LocalizedProperties: game.LocalizedProperties.map(entry => ({ ...entry,
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
    CMSVideos: [{ VideoPurpose: "trailer",
      HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/preview.m3u8" }],
  })),
};

test("offline startup keeps untranslated and cached titles without requesting localization", async () => {
  const games = [
    { id: "missing", productId, source: "xbox", name: "Forza" },
    { id: "cached", productId: "9NBL00000001", source: "xbox", name: "Other",
      localized: { "zh-CN": { name: "已缓存的名称", nameVerified: true } } },
  ];
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: {},
    storage: { testLibrary: JSON.stringify({ lang: "zh-CN", settings: { online: false }, games }) },
    network: { [catalog]: { body: { Products: [localizedGame] } } } });
  await app.waitFor("id:game-missing");
  await app.clock!.runFor(2000);
  expect(app.requests().filter(request => request.url.includes("displaycatalog.")).length).toBe(0);
  expect(app.shows("部分游戏资料加载失败，可从 Xbox 刷新后重试。")).toBe(false);
  const saved = JSON.parse(app.storage().testLibrary).games;
  expect(saved[0].localized).toBe(undefined);
  expect(saved[1].localized["zh-CN"].name).toBe("已缓存的名称");
});

test("turning offline cancels pending localization before another batch", async () => {
  const start = Date.UTC(2026, 0, 1);
  const games = Array.from({ length: 21 }, (_, i) => ({
    id: "g" + i, name: "Game " + i, source: "xbox", productId: "9NBL" + String(i).padStart(8, "0"),
  }));
  const mc = Object.fromEntries(games.map(game => [game.id, { status: "ok", genres: [], ts: start }]));
  const hltb = Object.fromEntries(games.map(game => [game.id, { manual: true, main: 1 }]));
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start }, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "zh-CN", settings: { online: true }, games, mc, hltb }) },
    network: { [catalog]: { delay: 5000, body: { Products: [] } } } });
  app.clock!.pause();
  const requests = () => app.requests().filter(request => request.url.includes("displaycatalog."));
  await app.waitUntil(() => requests().length === 1);
  await app.press("id:settings");
  await app.press("联网查询 Xbox、商店、评分、时长和汇率");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.online === false);
  await app.clock!.runFor(6000);
  expect(requests().length).toBe(1);
  expect(JSON.parse(app.storage().testLibrary).games[0].localized).toBe(undefined);
});

const freshScores = (games: { id: string }[]) => {
  const ts = Date.now();
  return {
    mc: Object.fromEntries(games.map(game => [game.id, { status: "ok", genres: [], ts }])),
    hltb: Object.fromEntries(games.map(game => [game.id, { status: "ok", ts }])),
  };
};

test("a short desktop list already has the next wheel movement rendered during localization", async () => {
  const games = Array.from({ length: 1729 }, (_, i) => ({
    id: "g" + i, name: "Game " + i, source: "xbox",
    productId: i < 1446 ? "9NBL" + String(i).padStart(8, "0") : undefined,
  }));
  const testLibrary = JSON.stringify({ games, ...freshScores(games), settings: { online: true }, sort: { key: "user", dir: "desc" } });
  let requests = 0;
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 540, clock: {}, storage: { testLibrary },
    network: { [catalog]: () => ({ delay: ++requests === 20 ? 5000 : 200, body: { Products: [] } }) },
  });
  app.clock!.pause();
  await app.waitFor("id:games");
  const viewport = app.layout("id:games")!;
  const row = app.layout("id:game-g1")!.y - viewport.y;
  const last = Math.floor(viewport.height / row);
  await app.wheel("id:games", { y: 30 * row });
  let first = 30;
  for (const step of [6, 6, -6, 10, -10]) {
    await app.clock!.runFor(230);
    // Windows can move the native viewport before the next JS update.
    first += step;
    for (let i = 0; i <= last; i++) {
      expect(app.layout("id:game-g" + (first + i))?.y).toBe(viewport.y + (step + i) * row);
    }
    await app.wheel("id:games", { y: step * row });
    expect(app.layout("id:game-g" + first)?.y).toBe(viewport.y);
  }
  expect(requests >= 5).toBe(true);
  expect(JSON.parse(app.storage().testLibrary).games[0].localized).toBe(undefined);
  for (let i = 0; requests < 20 && i < 50; i++) await app.clock!.runFor(200);
  expect(requests).toBe(20);
  const saved = JSON.parse(app.storage().testLibrary).games;
  expect(saved[199].localized["zh-CN"]).toEqual({});
  expect(saved[379].localized).toBe(undefined);
  expect(app.layout("id:game-g" + first)?.y).toBe(viewport.y);
  await app.setViewport(1220, 950);
  expect(app.layout("id:game-g" + first)?.y).toBe(app.layout("id:games")!.y);
  await app.wheel("id:games", { y: row * games.length });
  expect(app.layout("id:game-g1728")?.clipped).toBe(false);
  await app.type("id:search", "1728");
  expect(app.layout("id:game-g1728")?.y).toBe(app.layout("id:games")!.y);
  await app.clear("id:search");
  await app.wheel("id:games", { y: -row * games.length });
  expect(app.layout("id:game-g0")?.y).toBe(app.layout("id:games")!.y);
});

test("fast scrolling fills a large library before applying background translations", async () => {
  const games = Array.from({ length: 1725 }, (_, i) => ({
    id: "g" + i, name: "Game " + i, source: "xbox",
    productId: i === 0 ? productId : "9NBL" + String(i).padStart(8, "0"),
    localized: i < 41 ? undefined : { "zh-CN": {} },
  }));
  const library = JSON.stringify({ games, ...freshScores(games), home: { collapsed: true }, settings: { online: true } });
  const app = await open("../App.tsx", {
    width: 1220, height: 800, reducedMotion: true, clock: {},
    storage: { testLibrary: library },
    network: { [catalog]: request => ({ delay: 90, body: { Products: request.url.includes(productId) ? [localizedGame] : [] } }) },
  });
  app.clock!.pause();
  await app.waitFor("id:games");
  const viewport = app.layout("id:games")!;
  const row = app.layout("id:game-g1")!.y - app.layout("id:game-g0")!.y;
  const last = Math.floor(viewport.height / row) - 1;
  for (let i = 1; i <= 6; i++) {
    await app.wheel("id:games", { y: row * 10 });
    await app.clock!.runFor(55);
    expect(app.layout("id:game-g" + i * 10)?.y).toBe(viewport.y);
    expect(app.layout("id:game-g" + (i * 10 + last))?.clipped).toBe(false);
  }
  expect(app.requests().length).toBe(3);
  const saved = () => JSON.parse(app.storage().testLibrary).games;
  expect(saved()[0].localized).toBe(undefined);
  await app.clock!.runFor(500);
  expect(saved()[0].localized["zh-CN"].name).toBe("极限竞速");
  expect(saved()[40].localized["zh-CN"]).toEqual({});
  expect(app.layout("id:game-g60")?.y).toBe(viewport.y);
});

test("stopping during a scroll saves completed scores without waiting for the list to settle", async () => {
  const games = Array.from({ length: 20 }, (_, i) => ({ id: "g" + i, name: "Game " + i, source: "manual" }));
  const hltb = Object.fromEntries(games.map(g => [g.id, { manual: true, main: 5 }]));
  const app = await open("../App.tsx", {
    width: 1000, height: 700, reducedMotion: true, clock: {},
    storage: { testLibrary: JSON.stringify({ games, hltb }) },
    network: { "GET https://backend.metacritic.com/*/search/*": { delay: 20, status: 404 } },
  });
  await app.waitFor("id:sync-progress");
  for (let i = 0; i < 8; i++) {
    await app.wheel("id:games", { y: 72 });
    await app.clock!.runFor(55);
  }
  const saved = () => Object.keys(JSON.parse(app.storage().testLibrary).mc || {}).length;
  expect(saved()).toBe(0);
  await app.press("停止");
  await app.waitFor("已停止。下次打开应用时将自动完成剩余任务。");
  expect(saved()).toBe(15);
});

async function refreshingLibrary() {
  const games = ["Halo", "Ori", "Doom", "Hades"].map(name => ({ id: name, name, source: "manual" }));
  const item = { typeId: 13, title: "Hades", slug: "hades", genres: ["Action"] };
  const app = await open("../App.tsx", {
    width: 1000, height: 700, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ games }) },
    network: {
      "GET https://backend.metacritic.com/*/search/*": {
        delay: 3500, body: { components: [{ meta: { componentName: "search" }, data: { items: [item] } }] },
      },
      "GET https://backend.metacritic.com/*/games/hades/web": { body: { components: [
        { meta: { componentName: "product" }, data: { item } },
        { meta: { componentName: "user-score-summary" }, data: { item: { score: 8.5, reviewCount: 900 } } },
      ] } },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitFor("id:sync-progress");
  async function finish() {
    expect(app.shows("id:sync-progress")).toBe(true);
    await app.waitUntil(() => !app.shows("id:sync-progress") && !!JSON.parse(app.storage().testLibrary).mc?.Halo);
    expect(Object.keys(JSON.parse(app.storage().testLibrary).mc).length).toBe(games.length);
  }
  return { app, finish };
}

test("filter drafts and validation survive background score updates", async () => {
  const { app, finish } = await refreshingLibrary();
  await app.press("id:filters");
  await app.press("仅显示有评分的游戏");
  await app.press("id:limit-maxHours");
  await app.press("自定义");
  await app.clear("id:custom-maxHours");
  await app.type("id:custom-maxHours", "8,");
  await finish();
  expect(app.value("id:custom-maxHours")).toBe("8,");
  expect(app.shows("最长通关时长需填写非负数。")).toBe(true);
  expect(app.enabled("id:apply")).toBe(false);
  await app.type("id:custom-maxHours", "5");
  await app.press("全部类型");
  await app.press("动作");
  await app.press("id:apply");
  const filters = JSON.parse(app.storage().testLibrary).filters;
  expect(filters.maxHours).toBe("8.5");
  expect(filters.hideNoScore).toBe(true);
  expect(filters.genre).toBe("Action");
});

test("an open filter menu remains usable when scores arrive", async () => {
  const { app, finish } = await refreshingLibrary();
  await app.press("id:filters");
  await app.press("id:limit-maxHours");
  await app.waitFor("自定义");
  await finish();
  await app.press("自定义");
  expect(app.shows("id:custom-maxHours")).toBe(true);
});

test("settings retain partially entered thresholds after a score refresh", async () => {
  const { app, finish } = await refreshingLibrary();
  await app.press("id:settings");
  await app.press("id:limit-minHours");
  await app.press("自定义");
  await app.clear("id:custom-minHours");
  await app.type("id:custom-minHours", "3.");
  await finish();
  expect(app.value("id:custom-minHours")).toBe("3.");
  await app.type("id:custom-minHours", "5");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.minHours === 3.5);
});

test("the selected report, grid and library search survive a score refresh", async () => {
  const { app, finish } = await refreshingLibrary();
  const height = () => app.layout("id:game-Hades")!.height;
  const rowHeight = height();
  await app.press("id:grid");
  await app.type("id:search", "Hades");
  expect(height() > rowHeight).toBe(true);
  await app.press("id:stats");
  await app.press("id:report-ratings");
  await finish();
  expect(app.shows("我的评分与玩家评分")).toBe(true);
  await app.press("id:library");
  expect(app.value("id:search")).toBe("Hades");
  expect(app.shows("id:game-Halo")).toBe(false);
  expect(app.shows("8.5")).toBe(true);
  expect(height() > rowHeight).toBe(true);
  await app.press("id:list");
  await app.waitUntil(() => height() === rowHeight);
  expect(height()).toBe(rowHeight);
});

test("the picker keeps the drawn game and opens its current details", async () => {
  const { app, finish } = await refreshingLibrary();
  await app.type("id:search", "Halo");
  await app.press("id:library-tools");
  await app.press("id:dice");
  await app.waitFor("id:next");
  await finish();
  await app.press("查看详情");
  expect(app.shows("id:note")).toBe(true);
  expect(app.shows("未找到对应的 Metacritic 页面。")).toBe(true);
});

test("home goal scrolling and the game menu survive background updates", async () => {
  const { app, finish } = await refreshingLibrary();
  for (const name of ["Halo", "Doom"]) {
    await app.press("id:more-" + name);
    await app.press("id:menu-played");
  }
  await app.waitFor("2 / 3");
  const goalY = () => app.layout("id:home-goal-minus")!.y;
  const top = goalY();
  await app.scroll("id:home-goal", 60);
  const scrolled = goalY();
  expect(scrolled < top).toBe(true);
  await app.press("id:more-Ori");
  await finish();
  expect(app.enabled("id:menu-refresh")).toBe(true);
  await app.press("id:close");
  expect(goalY()).toBe(scrolled);
});

test("manual input survives a background Xbox title translation", async () => {
  const games = [{ id: "p:" + productId, productId, source: "xbox", name: "Forza" }];
  const app = await open("../App.tsx", {
    width: 1000, height: 700,
    storage: { testLibrary: JSON.stringify({ games, ...freshScores(games), settings: { online: true } }) },
    network: { [catalog]: { delay: 2500, body: { Products: [localizedGame] } } },
  });
  await app.press("添加游戏");
  await app.type("id:titles", "Unfinished");
  expect(app.shows("极限竞速")).toBe(false);
  await app.waitFor("极限竞速");
  expect(app.value("id:titles")).toBe("Unfinished");
});
