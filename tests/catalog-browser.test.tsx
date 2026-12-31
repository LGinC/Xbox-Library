import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";

const desktop = { width: 1200, height: 820 };
const now = Date.UTC(2026, 11, 29);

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
  await app.press("id:discover");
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
  await app.waitFor("id:game-one");
  expect(JSON.parse(app.storage().testLibrary).filters.collection).toBe("picks");
  expect(JSON.parse(app.storage().testLibrary).games.map((game: { owned: boolean }) => game.owned)).toEqual([false]);
});

test("a failed Store continuation retries the same page and going back uses the original ranking", async () => {
  const first = "9NBFGKQLMV33", second = "9NFZHXPSB473";
  const cursors: string[] = [];
  let failRefresh = false;
  let continuation = "next";
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: '{"lang":"en"}' }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      cursors.push(cursor);
      if (cursors.length === 2 || failRefresh) return { status: 503 };
      const productId = cursor ? second : first;
      return { body: { channels: { LIST: { products: [{ productId }], encodedCT: cursor ? "" : continuation } },
        productSummaries: [{ productId, title: "Deal", preferredSkuId: "0010", specificPrices: { purchaseable: [{
          skuId: "0010", eligibilityInfo: { eligibility: "None" }, availabilityActions: ["Purchase"],
          listPrice: 5, msrp: 20, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z",
        }] } }] } };
    },
  } });
  await app.press("id:discover");
  await app.press("id:discover-store");
  await app.waitFor("id:ranking-" + first);
  await app.press("id:ranking-next");
  await app.waitFor(english["leaving.failed"]);
  expect(app.shows("id:ranking-" + first)).toBe(true);
  await app.press("id:ranking-refresh");
  await app.waitFor("id:ranking-" + second);
  expect(app.texts().join(" ")).toContain("#2");
  await app.press("id:ranking-previous");
  await app.waitFor("id:ranking-" + first);
  expect(cursors).toEqual(["", "next", "next"]);
  failRefresh = true;
  await app.press("id:ranking-refresh");
  await app.waitFor(english["leaving.failed"]);
  expect(app.shows("id:ranking-" + first)).toBe(true);
  failRefresh = false;
  continuation = "updated";
  await app.press("id:ranking-refresh");
  await app.waitUntil(() => !app.shows(english["leaving.failed"]));
  expect(cursors.slice(-2)).toEqual(["", ""]);
  await app.waitUntil(() => app.enabled("id:ranking-next"));
  await app.press("id:ranking-next");
  await app.waitFor("id:ranking-" + second);
  expect(cursors[cursors.length - 1]).toBe("updated");
});


test("an empty filtered ranking page still offers the next page and clear filters", async () => {
  const first = "9NBFGKQLMV33", second = "9NFZHXPSB473";
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    lang: "en", games: [{ id: "owned", name: "Owned", productId: first, owned: true, source: "manual" }],
  }) }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      const productId = cursor ? second : first;
      return { body: { channels: { LIST: { products: [{ productId }], encodedCT: cursor ? "" : "next" } },
        productSummaries: [{ productId, title: cursor ? "New deal" : "Owned", preferredSkuId: "0010", specificPrices: { purchaseable: [{
          skuId: "0010", eligibilityInfo: { eligibility: "None" }, availabilityActions: ["Purchase"],
          listPrice: 5, msrp: 20, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z",
        }] } }] } };
    },
  } });
  await app.press("id:discover");
  await app.press("id:discover-store");
  await app.waitFor("id:ranking-" + first);
  await app.press("id:ranking-ownership");
  await app.press(english["discoverFeed.hideOwned"]);
  await app.waitFor(english["discover.pageEmpty"]);
  expect(app.enabled("id:ranking-next")).toBe(true);
  expect(app.shows("id:ranking-clear")).toBe(true);
  await app.press("id:ranking-next");
  await app.waitFor("id:ranking-" + second);
  await app.press("id:ranking-open-" + second);
  expect(app.shows("id:preview-add")).toBe(true);
  expect(JSON.parse(app.storage().testLibrary).games.length).toBe(1);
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
  await app.press("id:discover");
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
