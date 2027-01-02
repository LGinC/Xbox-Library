import { expect, test, type StubRequest } from "nsh/test";
import { open } from "./openApp";
import { PLAY } from "../src/core/urls";
import { auth, owned, game, catalog, deviceCode, token, collections, orders, titleHistory, productActions, productId } from "./fixtures/xbox";

const library = {
  games: ["Hades", "Ori"].map(name => ({ id: name, name, source: "manual" })),
  mc: Object.fromEntries(["Hades", "Ori"].map(name => [name, { status: "ok", title: name, genres: [], ts: Date.now() }])),
  hltb: { Hades: { status: "ok", main: 22, ts: 1 } },
};
const init = "GET https://howlongtobeat.com/api/search/site/init*";
const igdb = "POST https://api.igdb.com/v4/games";

test("a denied length request preserves the cached time and stops the batch", async () => {
  const app = await open("../App.tsx", {
    storage: { testLibrary: JSON.stringify(library) },
    network: { [init]: { status: 403, body: "Forbidden" } },
  });
  await app.waitFor("HowLongToBeat 暂不可用（HTTP 403）。已保留原有时长，也可在详情中手动填写。");
  expect(app.requests().length).toBe(1);
  expect(JSON.parse(app.storage().testLibrary).hltb.Hades.main).toBe(22);
});

test("stop interrupts a HowLongToBeat rate limit wait", async () => {
  const app = await open("../App.tsx", {
    storage: { testLibrary: JSON.stringify(library) },
    network: { [init]: { status: 429, body: "Too Many Requests" } },
  });
  await app.waitUntil(() => app.requests().length === 1);
  await app.press("停止");
  await app.waitFor("已停止。下次打开应用时将自动完成剩余任务。");
  expect(app.requests().length).toBe(1);
});

test("sign out works while scores are refreshing", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: { testLibrary: JSON.stringify(library), "xbox.xbl": "session" },
    network: { [init]: { status: 429, body: "Too Many Requests" } },
  });
  await app.waitUntil(() => app.requests().length === 1);
  await app.press("id:settings");
  await app.press("退出登录");
  await app.waitUntil(() => app.storage()["xbox.xbl"] === undefined);
});

test("device sign-in shows the code and can be canceled", async () => {
  const app = await open("../App.tsx", {
    width: 960, height: 720,
    network: { ...auth, [token]: { delay: 5000, body: { access_token: "msa-access", refresh_token: "msa-refresh" } } },
  });
  await app.press("连接 Xbox");
  await app.waitFor("id:device-code");
  expect(app.texts().join(" ")).toContain("ABCD-EFGH");
  expect(app.texts().join(" ")).toContain("microsoft.com/link");
  const request = app.requests().find(item => item.url === deviceCode.slice(5));
  expect(request!.body).toContain("client_id=1f907974-e22b-4810-a9de-d9647380c97e");
  await app.press("id:close");
  expect(app.shows("id:titles")).toBe(true);
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

test("collection paging preserves the library and resumes or restarts an expired cursor", async () => {
  let failSecondPage = false;
  let expireCursor = false;
  const continuationToken = "fixture-next-page";
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [collections]: (request: StubRequest) => {
        if (!JSON.parse(request.body!).continuationToken) return { body: { items: [], continuationToken } };
        if (failSecondPage) return { status: 400 };
        if (expireCursor) {
          expireCursor = false;
          return { status: 410 };
        }
        return { body: { items: [{ productId, productKind: "Game", status: "Active" }] } };
      },
      [titleHistory]: { body: { titles: [{ titleId: "1", name: "Only played", devices: ["XboxOne"] }] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  await app.waitUntil(() => !app.shows("id:sync-progress"));
  const requests = (host: string) => app.requests().filter(request => request.url.includes(host));
  const [first, next] = requests("collections.mp.microsoft.com");
  const body = {
    maxPageSize: 1000, excludeDuplicates: true, market: "US", validityType: "All",
    beneficiaries: [{ identityType: "xuid", identityValue: "456", localTicketReference: "xbox-metacritic" }],
  };
  expect(JSON.parse(first.body!)).toEqual(body);
  expect(JSON.parse(next.body!)).toEqual({ ...body, continuationToken });
  expect(Object.values(first.headers)).toContain("XBL3.0 x=store;store-token");
  expect(Object.values(first.headers)).toContain(PLAY);
  expect(Object.keys(first.headers).some(key => key.toLowerCase() === "ms-cv")).toBe(true);
  const games = JSON.parse(app.storage().testLibrary).games;
  expect(games.length).toBe(2);
  expect(games[0].productId).toBe(productId);
  expect(games[1].owned).toBe(false);
  expect(app.shows("Only played")).toBe(true);

  failSecondPage = true;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("HTTP 400")));
  expect(JSON.parse(app.storage().testLibrary).games).toEqual(games);
  await app.waitFor("id:retry-sync");
  expect(app.texts().some(text => text.includes("上次成功同步"))).toBe(true);
  const beforeRetry = requests("collections.mp.microsoft.com").length;
  failSecondPage = false;
  await app.press("id:retry-sync");
  await app.waitUntil(() => !app.shows("id:retry-sync"));
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).activity.log.length === 2);
  const resumed = requests("collections.mp.microsoft.com").slice(beforeRetry);
  expect(resumed.map(request => JSON.parse(request.body!))).toEqual([{ ...body, continuationToken }]);

  failSecondPage = true;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("HTTP 400")));
  expect(JSON.parse(app.storage().testLibrary).games).toEqual(games);
  const beforeExpiredRetry = requests("collections.mp.microsoft.com").length;
  const historyRequests = () => requests("titlehub.xboxlive.com").filter(request =>
    Object.entries(request.headers).some(([key, value]) => key.toLowerCase() === "accept-language" && value === "en-US"));
  const historyBeforeRetry = historyRequests().length;
  const ordersBeforeRetry = requests("purchase.mp.microsoft.com").length;
  failSecondPage = false;
  expireCursor = true;
  await app.press("id:retry-sync");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).activity.log.length === 3);
  const restarted = requests("collections.mp.microsoft.com").slice(beforeExpiredRetry);
  expect(restarted.map(request => JSON.parse(request.body!))).toEqual([
    { ...body, continuationToken }, body, { ...body, continuationToken },
  ]);
  expect(historyRequests().length).toBe(historyBeforeRetry + 1);
  expect(requests("purchase.mp.microsoft.com").length).toBe(ordersBeforeRetry + 1);
});

test("a failed bundle batch resumes without reloading successful products", async () => {
  const bundle = "9NBLGGH4BUND";
  const children = Array.from({ length: 21 }, (_, index) => `9NBLGGH4C${String(index).padStart(3, "0")}`);
  const products = [game, {
    ProductId: bundle, ProductKind: "Game", LocalizedProperties: [{ ProductTitle: "Bundle" }],
    DisplaySkuAvailabilities: [{ Sku: { SkuId: "0001", Properties: {
      BundledSkus: children.map(BigId => ({ BigId })),
    } } }],
  }, ...children.map((id, index) => ({
    ProductId: id, ProductKind: "Game", LocalizedProperties: [{ ProductTitle: `Child ${index}` }],
    DisplaySkuAvailabilities: [{ Sku: { Properties: { Packages: [
      { PlatformDependencies: [{ PlatformName: "Windows.Xbox" }] },
    ] } } }],
  }))];
  let includeBundle = false;
  let failLastBatch = false;
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [collections]: () => ({ body: { items: [
        { productId, productKind: "Game", status: "Active" },
        ...(includeBundle ? [{ productId: bundle, productKind: "Game", status: "Active" }] : []),
      ] } }),
      [catalog]: (request: StubRequest) => {
        if (failLastBatch && request.url.includes(children[20])) return { status: 400 };
        return { body: { Products: products.filter(item => request.url.includes(item.ProductId)) } };
      },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  await app.waitUntil(() => !app.shows("id:sync-progress"));
  const games = JSON.parse(app.storage().testLibrary).games;
  includeBundle = true;
  failLastBatch = true;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("HTTP 400")));
  expect(JSON.parse(app.storage().testLibrary).games).toEqual(games);
  const catalogRequests = () => app.requests().filter(request =>
    request.url.includes("displaycatalog.mp.microsoft.com") && request.url.includes("languages=en-us"));
  const firstBatch = catalogRequests().find(request => request.url.includes(children[0]));
  expect(!!firstBatch).toBe(true);
  expect(children.slice(0, 20).every(id => firstBatch!.url.includes(id))).toBe(true);
  expect(catalogRequests().some(request => request.url.includes(children[20]))).toBe(true);
  const beforeRetry = catalogRequests().length;
  await app.waitFor("id:retry-sync");
  failLastBatch = false;
  await app.press("id:retry-sync");
  await app.waitUntil(() => !app.shows("id:retry-sync"));
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).activity.log.length === 2);
  const resumed = catalogRequests().slice(beforeRetry);
  expect(resumed.some(request => request.url.includes(children[20]))).toBe(true);
  expect(resumed.some(request => request.url.includes(bundle))).toBe(false);
  expect(resumed.some(request => children.slice(0, 20).some(id => request.url.includes(id)))).toBe(false);
});

test("an unknown Store ID is retried alone and never removes a previously imported game", async () => {
  const unknown = "9NBLGGH4R320";
  let missing = false;
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [
        { productKind: "Game", productId, status: "Active" },
        { productKind: "Durable", productId: unknown, status: "Active", quantity: 1 },
      ] } },
      [catalog]: request => ({ body: {
        Products: !missing && request.url.includes("bigIds=" + productId + "&") ? [game] : [],
      } }),
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const saved = app.storage().testLibrary;
  expect(JSON.parse(saved).games[0].productId).toBe(productId);
  const lookups = app.requests().filter(r => r.url.includes("displaycatalog.mp.microsoft.com"));
  expect(lookups.length).toBe(3);
  expect(lookups.some(r => r.url.includes("bigIds=" + unknown + "&"))).toBe(true);
  expect(lookups.every(r => !Object.keys(r.headers).some(k => k.toLowerCase() === "authorization"))).toBe(true);
  missing = true;
  await app.press("id:connect");
  await app.waitFor("sync.incomplete");
  expect(app.storage().testLibrary).toBe(saved);
});

test("an edition inherits base platforms and links a separately listed add-on only once", async () => {
  const edition = "9MTLKM2DJMZ2", base = "9NNX1VVR3KNQ", dlc = "9PCR7TSM1S96";
  const products = [
    { ProductId: edition, ProductKind: "Game", LocalizedProperties: [{ ProductTitle: "Forza Horizon 5 Premium Edition" }],
      DisplaySkuAvailabilities: ["0010", "0017"].map(SkuId => ({ Sku: { SkuId, Properties: {
        BundledSkus: SkuId === "0010" ? [{ BigId: base }, { BigId: dlc }] : [{ BigId: "UNOWNED" }],
      } } })) },
    { ProductId: base, ProductKind: "Game", LocalizedProperties: [{ ProductTitle: "Forza Horizon 5" }],
      Properties: { XboxConsoleGenCompatible: ["ConsoleGen8", "ConsoleGen9"] },
      DisplaySkuAvailabilities: [{ Sku: { Properties: { Packages: [
        { PlatformDependencies: [{ PlatformName: "Windows.Desktop" }, { PlatformName: "Windows.Xbox" }] },
      ] } } }] },
    { ProductId: dlc, ProductKind: "Durable", LocalizedProperties: [{ ProductTitle: "Rally Adventure" }],
      MarketProperties: [{ RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: base }] }] },
  ];
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: { testLibrary: '{"settings":{"online":false},"lang":"en"}' },
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [
        { productKind: "Game", productId: edition, status: "Active" },
        { productKind: "Durable", productId: dlc, status: "Active", licensingRequired: true },
      ] } },
      [orders]: { body: { items: [{ orderState: "Purchased", orderLineItems: [
        { productType: "Game", productId: edition, skuId: "0010", billingState: "Charged" },
      ] }] } },
      [catalog]: request => ({ body: { Products: products.filter(item => request.url.includes(item.ProductId)) } }),
      [igdb]: { body: [] },
    },
  });
  await app.waitFor("Connect with Xbox");
  await app.press("Connect with Xbox");
  await app.waitFor("Forza Horizon 5 Premium Edition");
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games.length).toBe(1);
  expect(data.games[0].productId).toBe(edition);
  expect(data.games[0].skuIds).toEqual(["0010"]);
  expect(app.requests().some(r => r.url.includes("UNOWNED"))).toBe(false);
  expect(data.games[0].baseProductIds).toEqual([base]);
  expect(data.games[0].devices).toEqual(["PC", "XboxOne", "XboxSeries"]);
  expect(data.extras.length).toBe(1);
  expect(data.extras[0].owned).toBe(true);
  expect(data.extras[0].parentName).toBe("Forza Horizon 5");
  expect(data.extras[0].devices).toEqual(data.games[0].devices);
  expect(app.requests().filter(r => r.url.includes(base)).length).toBe(1);
  await app.press("id:game-p:" + edition);
  await app.waitFor("Rally Adventure");
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("Add-ons (1)");
  await app.waitFor("Forza Horizon 5  ·  Rally Adventure");
});

test("a parent lookup does not grant the base game and only IGDB can confirm a consumable DLC", async () => {
  const dlc = "9NBLGGH4R330", credits = "9NBLGGH4R331";
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [dlc, credits].map(id => ({
        productKind: "Consumable", productId: id, status: "Active",
      })) } },
      [catalog]: request => ({ body: { Products: request.url.includes(productId) ? [game] :
        [dlc, credits].map(id => ({
          ProductId: id, ProductKind: "Consumable",
          LocalizedProperties: [{ ProductTitle: id === dlc ? "Island" : "Season Pass Credits" }],
          MarketProperties: [{ RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: productId }] }],
        })),
      } }),
      [igdb]: { body: [{ name: "Forza", expansions: [{ id: 42, name: "Forza: Island" }] }] },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games.length).toBe(0);
  expect(app.requests().filter(r => r.url.includes(productId)).length).toBe(1);
  const queries = app.requests().filter(r => r.url.includes("api.igdb.com"));
  if (queries.length) {
    expect(queries.length).toBe(1);
    expect(queries[0].body).toContain('where name = ("Forza")');
    expect(data.extras.length).toBe(1);
    expect(data.extras[0].productId).toBe(dlc);
    expect(data.extras[0].igdbId).toBe(42);
  } else {
    expect(data.extras).toEqual([]);
  }
});

test("an unavailable optional DLC provider does not roll back a complete Xbox inventory", async () => {
  const dlc = "9NBLGGH4R330";
  const app = await open("../App.tsx", {
    width: 1024, height: 800, storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: false },
      extras: [{ productId: dlc, parentProductId: productId, name: "Island", igdbId: 42 }],
    }) },
    network: { ...auth, ...owned,
      [collections]: { body: { items: [
        { productKind: "Game", productId, status: "Active" },
        { productKind: "Durable", productId: dlc, status: "Active" },
      ] } },
      [catalog]: { body: { Products: [game, {
        ProductId: dlc, ProductKind: "Durable", LocalizedProperties: [{ ProductTitle: "Island" }],
        MarketProperties: [{ RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: productId }] }],
      }] } },
      [igdb]: { status: 401 },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  const saved = JSON.parse(app.storage().testLibrary);
  expect(saved.extras[0].productId).toBe(dlc);
  if (app.requests().some(request => request.url.includes("api.igdb.com"))) {
    expect(saved.extras[0].igdbId).toBe(42);
    await app.waitUntil(() => app.texts().some(label => label.includes("IGDB")));
  }
});

test("a failed Xbox 360 ownership check preserves the existing library", async () => {
  let include360 = false;
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [titleHistory]: () => ({ body: { titles: include360 ? [{
        titleId: "360", name: "Old game", devices: ["Xbox360", "XboxOne", "XboxSeries"],
        detail: { availabilities: [{ ProductId: "9NBLGGH4R316" }] },
      }] : [] } }),
      [productActions]: { status: 400 },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  const games = JSON.parse(app.storage().testLibrary).games;
  include360 = true;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("HTTP 400")));
  expect(app.requests().some(request => request.url.includes("emerald.xboxservices.com"))).toBe(true);
  expect(JSON.parse(app.storage().testLibrary).games).toEqual(games);
});

test("an expired refresh grant asks for sign-in and keeps the library", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [token]: (request: StubRequest) => request.body?.includes("grant_type=refresh_token")
        ? { status: 400, body: { error: "invalid_grant" } }
        : { body: { access_token: "msa-access", refresh_token: "msa-refresh" } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  const games = JSON.parse(app.storage().testLibrary).games;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitFor("登录已过期，请重新登录。");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
  expect(JSON.parse(app.storage().testLibrary).games).toEqual(games);
});

test("approval after a pending poll imports only confirmed Xbox 360 purchases and separates Gold and extras", async () => {
  const bought = "9NBLGGH4R316", disc = "9NBLGGH4R317", pack = "9NBLGGH4R318", extra = "9NBLGGH4R319";
  let polls = 0;
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: { testLibrary: '{"settings":{"online":false},"lang":"en"}' },
    network: {
      ...auth,
      [token]: () => ++polls === 1 ? { status: 400, body: { error: "authorization_pending" } } : auth[token],
      [collections]: { body: { items: [
        { productKind: "Game", productId, status: "Active", licensingRequired: true },
        { productKind: "Game", productId: pack, status: "Active" },
        { productKind: "Durable", productId: extra, status: "Active" },
      ] } },
      [orders]: { body: { items: [] } },
      [titleHistory]: { body: { titles: [
        ...[bought, disc].map(id => ({
          devices: ["Xbox360", "XboxOne"], detail: { availabilities: [{ ProductId: id }] },
        })),
        { titleId: "360-only", devices: ["Xbox360"] },
      ] } },
      [productActions]: request => ({ body: { productActions: [{
        productActions: [{ actionType: "Install" }],
        skuActionsBySkuId: { "001": request.url.includes(disc) ? [{ actionType: "BuyToOwn" }] : [] },
      }] } }),
      [igdb]: { body: [] },
      [catalog]: { body: { Products: [
        game, { ...game, ProductId: bought, LocalizedProperties: [{ ProductTitle: "Classic" }] },
        { ProductId: pack, ProductKind: "Game", LocalizedProperties: [{ ProductTitle: "Car Pack" }],
          DisplaySkuAvailabilities: [{ Sku: { Properties: { BundledSkus: [{ BigId: extra }] } } }] },
        { ProductId: extra, ProductKind: "Durable", LocalizedProperties: [{ ProductTitle: "Rally Adventure" }],
          MarketProperties: [{ RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: productId }] }] },
      ] } },
    },
  });
  await app.waitFor("Connect with Xbox");
  await app.press("Connect with Xbox");
  await app.waitFor("Classic");
  expect(polls).toBe(2);
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games.length).toBe(2);
  expect(data.games[0].subscription).toBe("GamesWithGold");
  expect(data.games[0].owned).toBe(false);
  expect(data.games[1].devices).toEqual(["Xbox360"]);
  expect(data.games[1].owned).toBe(true);
  expect(data.extras.length).toBe(1);
  expect(data.extras[0].productId).toBe(extra);
  const header = (request: StubRequest, name: string) => Object.entries(request.headers)
    .find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const history = app.requests().filter(r => r.url.includes("titlehub.xboxlive.com"));
  expect(history.length).toBe(1);
  expect(history[0].url).toBe("https://titlehub.xboxlive.com/users/xuid(456)/titles/titlehistory/decoration/detail,achievement,image,gamepass?maxItems=5000");
  expect(header(history[0], "Authorization")).toBe("XBL3.0 x=live;live-token");
  expect(header(history[0], "x-xbl-contract-version")).toBe("2");
  const checks = app.requests().filter(r => r.url.includes("emerald.xboxservices.com"));
  expect(checks.length).toBe(2);
  expect(checks.map(r => r.url).sort()).toEqual([bought, disc].map(id =>
    `https://emerald.xboxservices.com/xboxcomfd/productActions/${id}?locale=en-US`).sort());
  for (const check of checks) {
    expect(header(check, "Authorization")).toBe("XBL3.0 x=store;store-token");
    expect(header(check, "x-ms-api-version")).toBe("1.0");
  }
  const orderRequests = app.requests().filter(r => r.url.includes("purchase.mp.microsoft.com"));
  expect(orderRequests.length).toBe(1);
  expect(orderRequests[0].url).toBe("https://purchase.mp.microsoft.com/v7.0/users/me/orders");
  expect(header(orderRequests[0], "Authorization")).toBe("XBL3.0 x=store;store-token");
  const storeRequests = app.requests().filter(r => r.url.includes("collections.mp.microsoft.com") || r.url.includes("purchase.mp.microsoft.com") || r.url.includes("emerald.xboxservices.com"));
  const correlationIds = storeRequests.map(request => header(request, "MS-CV"));
  expect(storeRequests.length).toBe(4);
  expect(correlationIds.every(value => typeof value === "string" && value.trim().length > 0)).toBe(true);
  expect(new Set(correlationIds).size).toBe(correlationIds.length);
  await app.press("id:game-p:" + productId);
  await app.waitFor("Rally Adventure");
});
