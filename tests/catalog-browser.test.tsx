import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";

const desktop = { width: 1200, height: 820 };
const now = Date.UTC(2026, 11, 29);

test("Game Pass picks can come from later pages without hydrating the entire catalog or claiming ownership", async () => {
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
  await app.press("id:pass-picks");
  await app.waitFor("id:pass-" + pick);
  expect(app.shows("My pick")).toBe(true);
  expect(app.shows("id:pass-" + ids[0])).toBe(false);
  expect(batches[1]).toEqual([pick]);
  await app.press("id:pass-picks");
  await app.waitFor("id:pass-" + ids[0]);
  expect(batches.length).toBe(2);
  expect(JSON.parse(app.storage().testLibrary).games.map((game: { owned: boolean }) => game.owned)).toEqual([false]);
});

test("a failed Store continuation retries the same page and going back uses the original ranking", async () => {
  const first = "9NBFGKQLMV33", second = "9NFZHXPSB473";
  const cursors: string[] = [];
  const app = await open("../App.tsx", { ...desktop, clock: { time: now }, storage: { testLibrary: '{"lang":"en"}' }, network: {
    "POST https://emerald.xboxservices.com/xboxcomfd/browse*": req => {
      const cursor = JSON.parse(req.body!).EncodedCT;
      cursors.push(cursor);
      if (cursors.length === 2) return { status: 503 };
      const productId = cursor ? second : first;
      return { body: { channels: { LIST: { products: [{ productId }], encodedCT: cursor ? "" : "next" } },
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
  await app.press("id:ranking-refresh");
  await app.waitFor("id:ranking-" + second);
  expect(app.texts().join(" ")).toContain("#2");
  await app.press("id:ranking-previous");
  await app.waitFor("id:ranking-" + first);
  expect(cursors).toEqual(["", "next", "next"]);
});
