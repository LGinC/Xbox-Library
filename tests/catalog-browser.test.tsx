import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";

const desktop = { width: 1200, height: 820 };
const now = Date.UTC(2026, 11, 29);
const ranking = (ids: string[], next: string) => ({ body: {
  channels: { LIST: { products: ids.map(productId => ({ productId })), encodedCT: next } },
  productSummaries: ids.map(productId => ({ productId, title: "Deal " + productId, preferredSkuId: "0010",
    specificPrices: { purchaseable: [{ skuId: "0010", eligibilityInfo: { eligibility: "None" },
      availabilityActions: ["Purchase"], listPrice: 5, msrp: 20, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z" }] } })),
} });

test("Game Pass pages load on demand and high-scoring picks live in library filters", async () => {
  const ids = Array.from({ length: 80 }, (_, i) => "9" + String(i).padStart(11, "0"));
  const pick = ids[79];
  const batches: string[][] = [];
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: JSON.stringify({
    lang: "en", games: [{ id: "one", name: "My pick", source: "manual", owned: false, productId: pick }],
    mc: { one: { status: "ok", meta: 90, genres: [], ts: now } }, hltb: { one: { status: "ok", main: 5, ts: now } },
  }) }, network: {
    "GET https://catalog.gamepass.com/sigls/v3*": req => ({ body: [
      { siglId: new URL(req.url).searchParams.get("id") }, ...ids.map(id => ({ id })), { id: pick },
    ] }),
    "POST https://emerald.xboxservices.com/xboxcomfd/products*": req => {
      const requested: string[] = JSON.parse(req.body!).productIds;
      batches.push(requested);
      return { body: { productSummaries: requested.map(productId => ({ productId, title: "Store " + productId })) } };
    },
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-pass");
  await app.press("id:discover-pass");
  await app.waitFor("id:pass-" + ids[0]);
  expect(batches.flat().includes(pick)).toBe(false);
  const firstRowY = app.layout("id:pass-" + ids[0])!.y;
  await app.scroll("id:pass-scroll-catalog", 600);
  expect(app.layout("id:pass-" + ids[0])!.y < firstRowY).toBe(true);
  await app.press("id:pass-next");
  await app.waitFor("id:pass-" + ids[25]);
  await app.waitUntil(() => app.layout("id:pass-" + ids[25])!.y === firstRowY);
  expect(batches.flat().includes(pick)).toBe(false);
  await app.press("id:pass-previous");
  await app.waitFor("id:pass-" + ids[0]);
  expect(batches.length).toBe(2);
  expect(app.shows("id:pass-picks")).toBe(false);
  await app.press("id:library");
  await app.press("id:filters");
  await app.press("id:list-collection");
  await app.press(english["discoverFeed.picks"]);
  await app.press("id:apply");
  await app.waitUntil(() => !app.shows("id:apply"));
  await app.waitFor("id:game-one");
  expect(JSON.parse(app.storage().testLibrary).filters.collection).toBe("picks");
  expect(JSON.parse(app.storage().testLibrary).games.map((game: { owned: boolean }) => game.owned)).toEqual([false]);
});

test("a failed Store continuation retries its cursor and refresh retains loaded results until successful", async () => {
  const first = Array.from({ length: 25 }, (_, i) => "9" + String(i).padStart(11, "0"));
  const second = "9NFZHXPSB473";
  const cursors: string[] = [];
  let failContinuation = true, failRefresh = false;
  let continuation = "next";
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: '{"lang":"en"}' }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      cursors.push(cursor);
      if (cursor && failContinuation) { failContinuation = false; return { status: 503 }; }
      if (!cursor && failRefresh) return { status: 503 };
      return ranking(cursor ? [second] : first, cursor ? "" : continuation);
    },
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-store");
  await app.press("id:discover-store");
  await app.waitFor("id:ranking-" + first[0]);
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  await app.waitUntil(() => cursors.length === 2);
  await app.wheel("id:discover-scroll-store", { y: -6000 });
  await app.waitFor(english["leaving.failed"]);
  expect(app.shows("id:ranking-" + first[0])).toBe(true);
  await app.press("id:ranking-refresh");
  await app.waitUntil(() => cursors.length === 3 && app.texts().join(" ").includes("26 games"));
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  await app.waitFor("id:ranking-" + second);
  expect(app.texts().join(" ")).toContain("#26");
  expect(cursors).toEqual(["", "next", "next"]);
  await app.wheel("id:discover-scroll-store", { y: -6000 });
  await app.waitFor("id:ranking-" + first[0]);
  failRefresh = true;
  await app.press("id:ranking-refresh");
  await app.waitFor(english["leaving.failed"]);
  expect(app.shows("id:ranking-" + first[0])).toBe(true);
  failRefresh = false;
  continuation = "updated";
  await app.press("id:ranking-refresh");
  await app.waitUntil(() => cursors.length === 5 && app.texts().join(" ").includes("25 games"));
  expect(cursors.slice(-2)).toEqual(["", ""]);
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  await app.waitFor("id:ranking-" + second);
  expect(cursors[cursors.length - 1]).toBe("updated");
});


test("an empty filtered ranking can load more and clear filters", async () => {
  const first = Array.from({ length: 25 }, (_, i) => "9" + String(i).padStart(11, "0"));
  const second = "9NFZHXPSB473";
  let allowContinuation = false;
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    lang: "en", games: first.map((productId, i) => ({ id: "owned" + i, name: "Owned " + i, productId, owned: true, source: "manual" })),
  }) }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      if (cursor && !allowContinuation) return { status: 503 };
      return ranking(cursor ? [second] : first, cursor ? "" : "next");
    },
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-store");
  await app.press("id:discover-store");
  await app.waitFor("id:ranking-" + first[0]);
  await app.press("id:ranking-ownership");
  await app.press(english["discoverFeed.hideOwned"]);
  await app.waitFor(english["discover.pageEmpty"]);
  await app.waitUntil(() => app.enabled("id:ranking-load-more"));
  expect(app.shows("id:ranking-clear")).toBe(true);
  allowContinuation = true;
  await app.press("id:ranking-load-more");
  await app.waitFor("id:ranking-" + second);
  await app.press("id:ranking-open-" + second);
  expect(app.shows("id:preview-add")).toBe(true);
  expect(JSON.parse(app.storage().testLibrary).games.length).toBe(25);
});

test("scrolling appends unique Store results and keeps purchase prices beyond 50 items", async () => {
  const ids = Array.from({ length: 55 }, (_, i) => "9" + String(i).padStart(11, "0"));
  const cursors: string[] = [];
  let release!: () => void;
  const continuation = new Promise<void>(resolve => { release = resolve; });
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: JSON.stringify({
    lang: "en", orders: [{ orderDate: now, orderState: "Purchased", currencyCode: "USD", totalAmount: 3,
      orderLineItems: [{ productId: ids[54], skuId: "0010", title: "Last", billingState: "Charged", totalAmount: 3 }] }],
  }) }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": async req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      cursors.push(cursor);
      if (cursor) await continuation;
      return ranking(cursor ? [ids[0], ...ids.slice(25)] : ids.slice(0, 25), cursor ? "" : "next");
    },
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-store");
  await app.press("id:discover-store");
  await app.waitFor("id:ranking-" + ids[0]);
  const top = app.layout("id:ranking-catalog")!.y;
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  await app.waitUntil(() => cursors.length === 2);
  expect(app.layout("id:ranking-catalog")!.y < top).toBe(true);
  const anchor = app.layout("id:ranking-" + ids[24])!.y;
  release();
  await app.waitUntil(() => cursors.length === 2 && app.texts().join(" ").includes("55 games"));
  expect(Math.abs(app.layout("id:ranking-" + ids[24])!.y - anchor) < 2).toBe(true);
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  await app.waitFor("id:ranking-" + ids[54]);
  await app.waitUntil(() => app.texts().some(text => text.includes(english["details.purchasePrice"])));
  expect(app.texts().join(" ")).toContain("#56");
  expect(app.shows(english["arrivals.partial"])).toBe(false);
  await app.wheel("id:discover-scroll-store", { y: -6000 });
  await app.waitFor("id:ranking-" + ids[0]);
  expect(app.texts().join(" ")).toContain("#1  Deal " + ids[0]);
  expect(app.texts().join(" ")).toContain("55 games");
  await app.wheel("id:discover-scroll-store", { y: 3000 });
  expect(cursors).toEqual(["", "next"]);
});

test("partial Game Pass refresh retains both platforms and cached products until recovery", async () => {
  const consoleId = "9NBFGKQLMV33", pcId = "9NFZHXPSB473";
  let incomplete = false;
  let feedRequests = 0, productRequests = 0;
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: '{"lang":"en"}' }, network: {
    "GET https://catalog.gamepass.com/sigls/v3*": req => {
      feedRequests++;
      const feed = new URL(req.url).searchParams.get("id");
      const console = feed === "f6f1f99f-9b49-4ccd-b3bf-4d9767a77f5e";
      if (incomplete && console) return { status: 503 };
      return { body: [{ siglId: feed }, { id: console ? consoleId : pcId }] };
    },
    "POST https://emerald.xboxservices.com/xboxcomfd/products*": req => {
      productRequests++;
      const ids: string[] = JSON.parse(req.body!).productIds;
      return { body: { productSummaries: ids.filter(id => !incomplete || id !== pcId)
        .map(productId => ({ productId, title: productId === consoleId ? "Console game" : "PC game" })) } };
    },
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-pass");
  await app.press("id:discover-pass");
  await app.waitFor("Console game");
  await app.waitFor("PC game");
  incomplete = true;
  await app.press("id:pass-refresh");
  await app.waitFor(english["arrivals.partial"]);
  await app.waitUntil(() => app.enabled("id:pass-refresh"));
  expect(app.shows("Console game")).toBe(true);
  expect(app.shows("PC game")).toBe(true);
  incomplete = false;
  await app.press("id:pass-refresh");
  await app.waitUntil(() => app.enabled("id:pass-refresh") && !app.shows(english["arrivals.partial"]));
  expect(feedRequests).toBe(6);
  expect(productRequests).toBe(3);
});
