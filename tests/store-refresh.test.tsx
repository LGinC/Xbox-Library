import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { availableLocales } from "nsh/i18n";
import { auth, catalog, collections, game, owned, productId, titleHistory } from "./fixtures/xbox";

const id = "p:" + productId;
const product = (title: string, description: string) => ({
  ...game,
  LocalizedProperties: [{ Language: "zh-Hans", ProductTitle: title, ProductDescription: description,
    DeveloperName: "最新工作室", PublisherName: "最新发行商",
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
    CMSVideos: [{ VideoPurpose: "trailer",
      HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/preview.m3u8" }] }],
  DisplaySkuAvailabilities: [{ Sku: { SkuId: "0010", Properties: { Packages: [
    { Languages: ["zh-Hans", "en-US"], PlatformDependencies: [{ PlatformName: "Windows.Desktop" }] },
  ] } } }],
});
const storage = (games: object[], marks: object = {}, online = false) => ({ testLibrary: JSON.stringify({
  games, marks, lang: "zh-CN", settings: { online },
  ...(online ? {
    mc: { [id]: { status: "ok", genres: [], ts: Date.now() } },
    hltb: { [id]: { status: "ok", ts: Date.now() } },
  } : {}),
}) });

test("refresh replaces cached store information and keeps personal data through failure and retry", async () => {
  let requests = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800, clock: {}, reducedMotion: true,
    storage: storage([{ id, productId, name: "Racing", source: "xbox", owned: true,
      supportedLanguages: ["en-US"], localized: { "zh-CN": { name: "旧版赛车", nameVerified: true } } }],
      { [id]: { note: "保留我的笔记", rating: 9, played: 1 } }, true),
    network: { [catalog]: () => {
      requests++;
      if (requests === 3) return { delay: 500, body: { Products: [
        { ...product("错误游戏", "错误游戏介绍。"), ProductId: "9N0000000000" },
      ] } };
      return { body: { Products: [product(requests === 1 ? "旧版赛车" : "新版赛车",
        requests === 1 ? "旧版商店介绍。" : "更新后的商店介绍。")] } };
    } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("旧版商店介绍。");
  expect(requests).toBe(1);
  await app.press("id:details-refresh-store");
  await app.waitFor("商店信息已更新");
  await app.waitFor("更新后的商店介绍。");
  expect(requests).toBe(2);
  expect(app.shows("新版赛车")).toBe(true);
  expect(app.shows("id:details-developer >> text:最新工作室")).toBe(true);
  expect(app.shows("id:details-language >> text:简体中文")).toBe(true);
  expect(app.value("id:note")).toBe("保留我的笔记");
  expect(app.accessibility("id:mark-played")?.selected).toBe(true);
  const saved = () => JSON.parse(app.storage().testLibrary);
  expect(saved().marks[id]).toEqual({ note: "保留我的笔记", rating: 9, played: 1 });
  expect(saved().games[0].supportedLanguages).toContain("zh-hans");

  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("更新后的商店介绍。");
  expect(requests).toBe(2);
  const beforeFailure = saved().games[0];
  app.clock!.pause();
  await app.press("id:details-refresh-store");
  await app.waitUntil(() => requests === 3);
  expect(app.enabled("id:details-refresh-store")).toBe(false);
  await app.clock!.runFor(600);
  app.clock!.resume();
  await app.waitFor("无法刷新商店信息，请稍后重试。");
  expect(app.enabled("id:details-refresh-store")).toBe(true);
  expect(app.shows("更新后的商店介绍。")).toBe(true);
  expect(app.value("id:note")).toBe("保留我的笔记");
  expect(saved().games[0]).toEqual(beforeFailure);
  await app.press("id:details-refresh-store");
  await app.waitFor("商店信息已更新");
  expect(requests).toBe(4);
  expect(saved().marks[id]).toEqual({ note: "保留我的笔记", rating: 9, played: 1 });
});

test("a background order conversion does not invalidate a Store refresh in flight", async () => {
  const day = "2024-06-07";
  let requests = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800, clock: {}, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({
      lang: "zh-CN", settings: { online: true, localCurrency: "CNY" },
      games: [{ id, productId, name: "Racing", source: "xbox", localized: { "zh-CN": { name: "赛车" } } }],
      orders: [{ orderDate: Date.parse(day), orderState: "Purchased", currencyCode: "USD", totalAmount: 5,
        orderLineItems: [{ productId, currencyCode: "USD", totalAmount: 5, billingState: "Charged" }] }],
    }) },
    network: {
      [catalog]: () => ({ delay: ++requests === 1 ? 0 : 4000, body: { Products: [product("赛车", requests === 1 ? "旧资料" : "新资料")] } }),
      "GET https://api.frankfurter.dev/v2/rates*": { delay: 2000, body: [{ base: "CNY", quote: "USD", date: day, rate: 0.125 }] },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("旧资料");
  await app.press("id:details-refresh-store");
  await app.waitUntil(() => requests === 2);
  expect(JSON.parse(app.storage().testLibrary).orders[0].localPrice).toBe(undefined);
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).orders[0].localPrice?.totalMinor === 4000);
  await app.waitFor("商店信息已更新");
  expect(app.shows("新资料")).toBe(true);
});

test("sync saves a history-only game's product ID for direct Store refresh", async () => {
  const historyId = "t:42";
  let calls = 0;
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 800,
    storage: storage([{ id: historyId, titleId: "42", name: "Racing", source: "xbox", owned: false,
      played: true, localized: { "zh-CN": { name: "旧版赛车" } } }],
      { [historyId]: { note: "历史记录笔记", rating: 8 } }),
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [] } },
      [titleHistory]: { body: { titles: [{ titleId: "42", name: "Racing", devices: ["XboxSeries"],
        detail: { availabilities: [{ ProductId: productId }] } }] } },
      [catalog]: () => ({ body: { Products: [product("新版赛车",
        ++calls === 1 ? "历史游戏的旧介绍。" : "历史游戏的商店介绍。")] } }),
    },
  });
  await app.press("id:settings");
  await app.press("连接 Xbox");
  await app.waitFor("新版赛车");
  await app.press("id:game-" + historyId);
  await app.waitFor("历史游戏的旧介绍。");
  expect(calls).toBe(1);
  await app.press("id:details-refresh-store");
  await app.waitFor("商店信息已更新");
  await app.waitFor("历史游戏的商店介绍。");
  const requests = app.requests().filter(request => request.url.includes("displaycatalog."));
  expect(requests.length).toBe(2);
  expect(requests.every(request => request.url.includes("bigIds=" + productId))).toBe(true);
  expect(requests.every(request => !/lookup|alternateId|sku/i.test(request.url))).toBe(true);
  expect(requests.every(request => !Object.keys(request.headers).some(key => key.toLowerCase() === "authorization"))).toBe(true);
  const saved = JSON.parse(app.storage().testLibrary);
  expect(saved.games[0].id).toBe(historyId);
  expect(saved.games[0].titleId).toBe("42");
  expect(saved.games[0].productId).toBe(productId);
  expect(saved.games[0].skuIds).toBe(undefined);
  expect(saved.games[0].owned).toBe(false);
  expect(saved.games[0].played).toBe(true);
  expect(saved.marks[historyId]).toEqual({ note: "历史记录笔记", rating: 8 });
  expect(app.value("id:note")).toBe("历史记录笔记");
});

test("the translated Store action fits a narrow phone screen", async () => {
  const overflow: string[] = [];
  for (const lang of availableLocales()) {
    const app = await open("../App.tsx", { platform: "android", width: 320, height: 820, reducedMotion: true,
      storage: { testLibrary: JSON.stringify({ lang, settings: { online: false },
        games: [{ id: "t:7", titleId: "7", productId, source: "xbox", name: "Example", owned: false,
          supportedLanguages: [], localized: { [lang]: { name: "Example" } } }] }) },
      network: { [catalog]: { body: { Products: [product("Example", "Example")] } } },
    });
    await app.press("id:game-t:7");
    const button = app.layout("id:details-refresh-store")!;
    if (button.x < 20 || button.x + button.width > 300) overflow.push(lang);
  }
  expect(overflow).toEqual([]);
});

test("refresh uses the owned SKUs before product or title and rejects a different edition", async () => {
  const variant = (SkuId: string, language: string) => ({ Sku: { SkuId, ProductId: productId,
    MarketProperties: [{ SupportedLanguages: [language] }] } });
  const edition = (SkuId: string, language: string) => ({
    ...product("新版赛车", "已购版本介绍。"), DisplaySkuAvailabilities: [variant(SkuId, language)],
  });
  let calls = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800,
    storage: storage([{ id, productId, titleId: "77", skuIds: ["0010", "0011"], name: "Racing",
      source: "xbox", owned: true, localized: { "zh-CN": { name: "旧版赛车", nameVerified: true } } }], {}, true),
    network: { [catalog]: () => {
      calls++;
      const products = calls === 1 ? [product("旧版赛车", "商品介绍。")] : calls === 2
        ? [edition("0010", "en-US"), edition("0011", "zh-Hans")] : [edition("0012", "fr")];
      return { body: { Products: products } };
    } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("商品介绍。");
  await app.press("id:details-refresh-store");
  await app.waitFor("已购版本介绍。");
  const requests = () => app.requests().filter(request => request.url.includes("displaycatalog."));
  expect(requests().length).toBe(2);
  expect(decodeURIComponent(requests()[1].url)).toContain(`bigIds=${productId}/0010,${productId}/0011`);
  const saved = () => JSON.parse(app.storage().testLibrary).games[0];
  const refreshed = saved();
  expect(refreshed.supportedLanguages).toEqual(["en-us", "zh-hans"]);
  await app.press("id:details-refresh-store");
  await app.waitFor("无法刷新商店信息，请稍后重试。");
  expect(requests().length).toBe(3);
  expect(saved()).toEqual(refreshed);
  expect(app.shows("已购版本介绍。")).toBe(true);
});

test("refresh resolves a history-only game by title ID and reuses its saved product ID", async () => {
  const historyId = "t:77";
  const lookupProduct = { ...product("新版赛车", "通过游戏编号找到的商店介绍。"),
    AlternateIds: [{ IdType: "XboxTitleId", Value: "77" }] };
  const app = await open("../App.tsx", {
    width: 1220, height: 800,
    storage: storage([{ id: historyId, titleId: "77", name: "Racing", source: "xbox", owned: false,
      played: true, localized: { "zh-CN": { name: "旧版赛车" } } }],
      { [historyId]: { note: "保留我的历史笔记", rating: 8 } }),
    network: { [catalog]: request => request.url.includes("/products/lookup?")
      ? { body: { BigIds: [productId], Products: [lookupProduct], HasMorePages: false } }
      : { body: { Products: [product("新版赛车", "通过商品编号更新的商店介绍。")] } } },
  });
  await app.press("id:game-" + historyId);
  expect(app.shows("id:details-refresh-store")).toBe(true);
  await app.press("id:details-refresh-store");
  await app.waitFor("商店信息已更新");
  await app.waitFor("通过游戏编号找到的商店介绍。");
  const requests = () => app.requests().filter(request => request.url.includes("displaycatalog."));
  expect(requests().length).toBe(1);
  expect(requests()[0].url).toContain("/products/lookup?");
  expect(requests()[0].url).toContain("alternateId=XboxTitleId");
  expect(requests()[0].url).toContain("value=77");
  expect(requests()[0].url).toContain("fieldsTemplate=Details");
  const saved = () => JSON.parse(app.storage().testLibrary);
  expect(saved().games[0].id).toBe(historyId);
  expect(saved().games[0].titleId).toBe("77");
  expect(saved().games[0].productId).toBe(productId);
  expect(saved().games[0].owned).toBe(false);
  expect(saved().marks[historyId]).toEqual({ note: "保留我的历史笔记", rating: 8 });
  expect(app.value("id:note")).toBe("保留我的历史笔记");
  await app.press("id:details-refresh-store");
  await app.waitFor("通过商品编号更新的商店介绍。");
  expect(requests().length).toBe(2);
  expect(requests()[1].url).toContain("bigIds=" + productId);
  expect(requests()[1].url.includes("/products/lookup?")).toBe(false);
});

test("a title ID lookup with a different title cannot update a history entry", async () => {
  const historyId = "t:77";
  const original = { id: historyId, titleId: "77", name: "Racing", source: "xbox", owned: false,
    localized: { "zh-CN": { name: "旧版赛车" } } };
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage: storage([original], { [historyId]: { note: "保留" } }),
    network: { [catalog]: { body: { BigIds: [productId], HasMorePages: false,
      Products: [{ ...product("其他游戏", "其他游戏的商店介绍。"),
        AlternateIds: [{ IdType: "XboxTitleId", Value: "78" }] }] } } },
  });
  await app.press("id:game-" + historyId);
  await app.press("id:details-refresh-store");
  await app.waitFor("无法刷新商店信息，请稍后重试。");
  const saved = JSON.parse(app.storage().testLibrary);
  expect(saved.games[0]).toEqual(original);
  expect(saved.marks[historyId].note).toBe("保留");
  expect(app.shows("其他游戏的商店介绍。")).toBe(false);
});

test("a SKU alone offers a store refresh and games with no identifiers do not", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800,
    storage: storage([{ id: "m:manual", name: "Manual", source: "manual" },
      { id: "xbox:unkeyed", name: "No identifiers", source: "xbox", owned: false },
      { id: "xbox:sku", name: "SKU only", source: "xbox", skuIds: ["0010"], owned: false }]) });
  await app.press("id:game-m:manual");
  expect(app.shows("id:details-refresh-store")).toBe(false);
  await app.press("id:close");
  await app.press("id:game-xbox:unkeyed");
  expect(app.shows("id:details-refresh-store")).toBe(false);
  await app.press("id:close");
  await app.press("id:game-xbox:sku");
  expect(app.shows("id:details-refresh-store")).toBe(true);
});
