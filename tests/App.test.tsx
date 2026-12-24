import { expect, open, test } from "nsh/test";
import { PLAY } from "../src/core/urls";

const desktop = { width: 1220, height: 800 };
const library = JSON.stringify({
  games: [
    { id: "m:hades", name: "Hades", source: "manual" },
    { id: "m:ori", name: "Ori", source: "manual", minutes: 540 },
  ],
  settings: { online: false },
});

test("manual import works offline, deduplicates titles and keeps notes after reopening", async () => {
  const app = await open("../App.tsx", desktop);
  await app.press("查询 Metacritic 评分和 HowLongToBeat 时长");
  await app.type("id:titles", "Hades\nForza Horizon 5\nHades");
  await app.press("id:submit");
  await app.press("id:game-m:hades");
  await app.press("id:rate-9");
  await app.type("id:note", "try bow");
  await app.waitUntil(() => app.value("id:note") === "try bow" && JSON.parse(app.storage().library).marks["m:hades"].note === "try bow");
  await app.press("id:mark-later");
  await app.press("id:close");
  await app.press("id:tab-later");
  expect(app.shows("id:game-m:hades")).toBe(true);
  expect(app.shows("id:game-m:forza horizon 5")).toBe(false);
  expect(app.requests().length).toBe(0);
  const data = JSON.parse(app.storage().library);
  expect(data.games.length).toBe(2);
  expect(data.marks["m:hades"].rating).toBe(9);
  expect(data.marks["m:hades"].note).toBe("try bow");
  const reopened = await open("../App.tsx", { ...desktop, storage: app.storage() });
  await reopened.press("id:game-m:hades");
  expect(reopened.shows("try bow")).toBe(true);
});

test("search, grid, play state, hide, undo, picker and statistics work on a small desktop", async () => {
  const app = await open("../App.tsx", { width: 680, height: 620, storage: { library } });
  await app.type("id:search", "ori");
  expect(app.shows("id:game-m:hades")).toBe(false);
  await app.clear("id:search");
  await app.press("id:grid");
  await app.press("id:game-m:hades");
  await app.press("id:mark-played");
  await app.press("id:hide");
  expect(app.shows("id:game-m:hades")).toBe(false);
  await app.press("撤销");
  await app.press("id:tab-played");
  expect(app.shows("id:game-m:hades")).toBe(true);
  await app.press("id:dice");
  expect(app.shows("没有符合条件的游戏。请调整选择范围或筛选条件。")).toBe(true);
  await app.press("id:close");
  await app.press("id:stats");
  expect(app.shows("清库存计算器")).toBe(true);
  await app.press("id:report-personal");
  expect(app.shows("玩家成绩单")).toBe(true);
  await app.press("id:report-collection");
  expect(app.shows("游玩设备")).toBe(true);
  await app.press("id:report-ratings");
  expect(app.shows("用户评分分布")).toBe(true);
});

test("reset changes nothing on cancellation and removes data after confirmation", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: { library } });
  await app.press("id:settings");
  await app.press("重置所有数据…");
  expect(JSON.parse(app.storage().library).games.length).toBe(2);
  app.onDialog(() => "确认删除所有数据");
  await app.press("重置所有数据…");
  await app.waitFor("id:titles");
  expect(JSON.parse(app.storage().library).games).toEqual([]);
});

test("Xbox session tokens sync the library and stay protected across restarts", async () => {
  const network = {
    "GET https://titlehub.xboxlive.com/*": { body: { titles: [{ titleId: "55", name: "Forza", devices: ["PC"], achievement: { progressPercentage: 30 } }] } },
    "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [{ stats: [{ titleid: "55", value: "203" }] }] } },
    "POST https://collections.mp.microsoft.com/*": { body: { items: [{ productKind: "Game", productId: "P1", productTitleId: "55", status: "Active" }] } },
    "GET https://displaycatalog.mp.microsoft.com/*": { body: { Products: [{ ProductId: "P1", LocalizedProperties: [
      { Language: "en-US", ProductTitle: "Forza" }, { Language: "zh-Hans", ProductTitle: "极限竞速" },
    ] }] } },
  };
  const app = await open("./fixtures/Microsoft.tsx", { ...desktop, storage: { library: '{"settings":{"online":false}}' }, network });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  const data = JSON.parse(app.storage().library);
  expect(data.games.length).toBe(1);
  expect(data.games[0].minutes).toBe(203);
  expect(data.games[0].progress).toBe(30);
  expect(data.games[0].owned).toBe(true);
  expect(JSON.stringify(app.storage()).includes("live-token")).toBe(false);
  expect(!!app.storage()["xbox.xbl"]).toBe(true);
  const collection = app.requests().find(r => r.url.includes("collections.mp.microsoft.com"));
  expect(Object.values(collection!.headers)).toContain("XBL3.0 x=store;store-token");
  expect(Object.values(collection!.headers)).toContain(PLAY);
  expect(JSON.parse(collection!.body!)).toEqual({
    maxPageSize: 1000, excludeDuplicates: true, market: "US", validityType: "All",
    beneficiaries: [{ identityType: "xuid", identityValue: "456", localTicketReference: "xbox-metacritic" }],
  });

  const restored = await open("../App.tsx", { ...desktop, storage: app.storage(), network });
  await restored.press("id:settings");
  await restored.press("从 Xbox 刷新");
  await restored.waitUntil(() => restored.requests().some(r => r.url.includes("userstats.xboxlive.com")));
  expect(restored.shows("id:microsoft-login")).toBe(false);
  expect(Object.values(restored.requests()[0].headers)).toContain("XBL3.0 x=live;live-token");
  expect(JSON.stringify(restored.storage()).includes("live-token")).toBe(false);
  const saved = restored.storage();
  const offline = await open("../App.tsx", { ...desktop, storage: saved });
  await offline.press("id:settings");
  await offline.press("从 Xbox 刷新");
  await offline.waitFor("无法连接微软登录服务，请检查网络后重试。");
  expect(offline.storage()["xbox.xbl"]).toBe(saved["xbox.xbl"]);

  await restored.press("id:settings");
  await restored.press("退出登录");
  await restored.waitUntil(() => restored.storage()["xbox.xbl"] === undefined);
  expect(JSON.parse(restored.storage().library).games.length).toBe(1);

  const signedOut = await open("../App.tsx", { ...desktop, storage: restored.storage() });
  await signedOut.press("id:settings");
  await signedOut.waitFor("连接 Xbox");
  expect(signedOut.shows("退出登录")).toBe(false);
  expect(JSON.parse(signedOut.storage().library).games.length).toBe(1);
  await signedOut.press("连接 Xbox");
  await signedOut.waitFor("id:microsoft-login");
  await signedOut.press("id:close");
});


test("language, filters and manual lengths persist across views", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: { library } });
  await app.press("id:game-m:hades");
  await app.press("手动填写时长");
  await app.type("id:length-main", "5");
  await app.press("保存");
  await app.press("id:close");
  expect(JSON.parse(app.storage().library).hltb["m:hades"].main).toBe(5);
  await app.press("id:filters");
  await app.press("仅显示有评分的游戏");
  await app.press("id:apply");
  expect(app.shows("id:game-m:hades")).toBe(false);
  expect(JSON.parse(app.storage().library).filters.hideNoScore).toBe(true);
  await app.press("id:settings");
  await app.press("简体中文");
  await app.press("English");
  expect(JSON.parse(app.storage().library).lang).toBe("en");
  expect(app.shows("Settings")).toBe(true);
});

test("score sync matches a title and caches all three completion times", async () => {
  const item = { typeId: 13, title: "Hades", slug: "hades", premiereYear: 2020 };
  const component = (componentName: string, data: unknown) => ({ meta: { componentName }, data });
  const app = await open("../App.tsx", { ...desktop, network: {
    "GET https://backend.metacritic.com/*/search/*": { body: { components: [component("search", { items: [item] })] } },
    "GET https://backend.metacritic.com/*/games/hades/web": { body: { components: [
      component("product", { item }), component("user-score-summary", { item: { score: 8.5, reviewCount: 900 } }),
      component("critic-score-summary", { item: { score: 93 } }),
    ] } },
    "GET https://howlongtobeat.com/api/search/site/init*": { body: { token: "test" } },
    "POST https://howlongtobeat.com/api/search/site": { body: { data: [
      { game_name: "Hades", game_id: 5, release_world: 2020, comp_main: 79200, comp_plus: 144000, comp_100: 345600 },
    ] } },
  } });
  await app.type("id:titles", "Hades");
  await app.press("id:submit");
  await app.waitUntil(() => !!JSON.parse(app.storage().library || "{}").hltb?.["m:hades"]);
  const data = JSON.parse(app.storage().library);
  expect(data.mc["m:hades"].meta).toBe(93);
  expect(data.mc["m:hades"].user).toBe(8.5);
  const h = data.hltb["m:hades"];
  expect([h.main, h.plus, h.full]).toEqual([22, 40, 96]);
  const cached = await open("../App.tsx", { ...desktop, storage: app.storage() });
  expect(cached.requests().length).toBe(0);
});

test("the filter dialog stays open while Metacritic scores refresh", async () => {
  const names = ["Hades", "Ori", "Halo", "Forza", "Doom", "Celeste", "Gears", "Fable", "Grounded", "Psychonauts",
    "Pentiment", "Starfield", "Hi-Fi Rush", "Sea of Thieves", "State of Decay", "Forza Horizon", "Halo Infinite", "Ori 2", "Doom Eternal", "Hades 2"];
  let searches = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { library: JSON.stringify({ games: names.map(name => ({ id: "m:" + name.toLowerCase(), name, source: "manual" })) }) },
    network: {
      "GET https://backend.metacritic.com/*/search/*": () => {
        searches++;
        return { body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] } };
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitUntil(() => searches > 0);
  await app.press("id:filters");
  expect(app.shows("id:apply")).toBe(true);
  const saved = () => Object.keys(JSON.parse(app.storage().library || "{}").mc || {}).length;
  const before = saved();
  await app.waitUntil(() => saved() > before || app.texts().some(text => text.includes("HowLongToBeat")));
  expect(app.shows("id:apply")).toBe(true);
  await app.press("id:close");
  expect(app.shows("id:apply")).toBe(false);
});

test("the settings dialog stays open while Metacritic scores refresh", async () => {
  const names = ["Hades", "Ori", "Halo", "Forza", "Doom", "Celeste", "Gears", "Fable", "Grounded", "Psychonauts",
    "Pentiment", "Starfield", "Hi-Fi Rush", "Sea of Thieves", "State of Decay", "Forza Horizon", "Halo Infinite", "Ori 2", "Doom Eternal", "Hades 2"];
  let searches = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { library: JSON.stringify({ games: names.map(name => ({ id: "m:" + name.toLowerCase(), name, source: "manual" })) }) },
    network: {
      "GET https://backend.metacritic.com/*/search/*": () => {
        searches++;
        return { body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] } };
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitUntil(() => searches > 0);
  await app.press("id:settings");
  expect(app.shows("id:settings-panel")).toBe(true);
  const saved = () => Object.keys(JSON.parse(app.storage().library || "{}").mc || {}).length;
  const before = saved();
  await app.waitUntil(() => saved() > before || app.texts().some(text => text.includes("HowLongToBeat")));
  expect(app.shows("id:settings-panel")).toBe(true);
  await app.press("id:close");
  expect(app.shows("id:settings-panel")).toBe(false);
});

test("stats scroll stays while Metacritic scores refresh", async () => {
  const names = ["Hades", "Ori", "Halo", "Forza", "Doom", "Celeste", "Gears", "Fable", "Grounded", "Psychonauts",
    "Pentiment", "Starfield", "Hi-Fi Rush", "Sea of Thieves", "State of Decay", "Forza Horizon", "Halo Infinite", "Ori 2", "Doom Eternal", "Hades 2"];
  let searches = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { library: JSON.stringify({ games: names.map(name => ({ id: "m:" + name.toLowerCase(), name, source: "manual" })) }) },
    network: {
      "GET https://backend.metacritic.com/*/search/*": () => {
        searches++;
        return { body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] } };
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitUntil(() => searches > 0);
  await app.press("id:stats");
  await app.waitFor("id:stats-page");
  await app.scroll("id:stats-page", 420);
  const scrolled = app.layout("id:report-overview")!.y;
  const saved = () => Object.keys(JSON.parse(app.storage().library || "{}").mc || {}).length;
  const before = saved();
  await app.waitUntil(() => saved() > before || app.texts().some(text => text.includes("HowLongToBeat")));
  expect(app.layout("id:report-overview")!.y).toBe(scrolled);
});

test("library scroll stays while Metacritic scores refresh", async () => {
  const names = ["Hades", "Ori", "Halo", "Forza", "Doom", "Celeste", "Gears", "Fable", "Grounded", "Psychonauts",
    "Pentiment", "Starfield", "Hi-Fi Rush", "Sea of Thieves", "State of Decay", "Forza Horizon", "Halo Infinite", "Ori 2", "Doom Eternal", "Hades 2"];
  let searches = 0;
  const app = await open("../App.tsx", {
    ...desktop,
    storage: { library: JSON.stringify({ games: names.map(name => ({ id: "m:" + name.toLowerCase(), name, source: "manual" })) }) },
    network: {
      "GET https://backend.metacritic.com/*/search/*": () => {
        searches++;
        return { body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] } };
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitUntil(() => searches > 0);
  await app.scroll("id:games", 480);
  const scrolled = app.layout("id:game-m:hades")!.y;
  const saved = () => Object.keys(JSON.parse(app.storage().library || "{}").mc || {}).length;
  const before = saved();
  await app.waitUntil(() => saved() > before || app.texts().some(text => text.includes("HowLongToBeat")));
  expect(app.layout("id:game-m:hades")!.y).toBe(scrolled);
});

test("details length editor stays open while Metacritic scores refresh", async () => {
  const app = await open("../App.tsx", {
    ...desktop, storage: { library },
    network: {
      "GET https://backend.metacritic.com/*/search/*": {
        body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] },
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.press("id:game-m:hades");
  await app.press("手动填写时长");
  expect(app.shows("id:length-main")).toBe(true);
  await app.type("id:length-main", "7.5");
  await app.press("刷新评分");
  await app.waitUntil(() => !!JSON.parse(app.storage().library).mc?.["m:hades"]);
  expect(app.value("id:length-main")).toBe("7.5");
});
