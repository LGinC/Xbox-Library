import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { arrivalDays } from "../src/services/arrivals";

const feed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const id = "9NBFGKQLMV33";
const now = Date.parse("2026-12-29T00:00:00Z");
const storage = { testLibrary: JSON.stringify({ lang: "en", games: [], settings: { online: true } }),
  "gamepass.leaving.US.en-US.v1": JSON.stringify({ console: [], pc: [], titles: {}, exitDates: {}, plans: {},
    detailsFailed: false, checkedAt: now }) };

test("countdown rounds up remaining days and never becomes negative", () => {
  const date = Date.parse("2027-01-07T17:00:00Z");
  expect(arrivalDays(date, date - 86_400_001)).toBe(2);
  expect(arrivalDays(date, date - 1)).toBe(1);
  expect(arrivalDays(date, date)).toBe(0);
  expect(arrivalDays(date, date + 1)).toBe(0);
});

test("anonymous catalog requests retain the successful platform during a partial outage", async () => {
  const app = await open("../App.tsx", { clock: { time: now }, storage, network: {
    [catalogUrl]: request => request.url.includes("platformContext=pc")
      ? { body: [{ siglId: feed }, { id }] } : { status: 503 },
    [productUrl]: { body: { productSummaries: [{ productId: id, title: "Coming Game", availableOn: ["PC"],
      passMetadataByPassProductId: { CFQ7TTC0KGQ8: { entryDateUTC: "9998-12-30T00:00:00Z" } } }] } },
  } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-" + id);
  expect(app.shows(english["arrivals.partial"])).toBe(true);
  const requests = app.requests().filter(req => req.url.includes(feed) || req.url.includes("emerald.xboxservices.com"));
  expect(requests.length).toBe(3);
  expect(requests.every(req => !Object.keys(req.headers).some(key => /^(authorization|cookie)$/i.test(key)))).toBe(true);
  expect(JSON.parse(requests.find(req => req.method === "POST")!.body!)).toEqual({ productIds: [id] });
});

test("unavailable feeds or product details do not masquerade as an empty catalog", async () => {
  for (const feedsOffline of [true, false]) {
    const app = await open("../App.tsx", { clock: { time: now }, storage, network: {
      [catalogUrl]: feedsOffline ? { status: 503 } : { body: [{ siglId: feed }, { id }] },
      [productUrl]: { status: 503 },
    } });
    await app.press("id:stats");
    await app.press("id:stats-pass-arrivals");
    await app.waitFor(english["arrivals.failed"]);
    expect(app.shows(english["arrivals.none"])).toBe(false);
    expect(app.requests().some(req => req.url.includes("emerald.xboxservices.com"))).toBe(!feedsOffline);
  }
});

test("leaving the discovery list cancels outstanding batches without publishing a cache entry", async () => {
  const ids = Array.from({ length: 51 }, (_, index) => "9" + String(index).padStart(11, "0"));
  let batches = 0;
  const app = await open("../App.tsx", { clock: { time: now }, storage, network: {
    [catalogUrl]: { body: [{ siglId: feed }, ...ids.map(id => ({ id }))] },
    [productUrl]: () => {
      batches++;
      return { delay: 1_000, body: { productSummaries: ids.map(productId => ({ productId, title: productId })) } };
    },
  } });
  app.clock!.pause();
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitUntil(() => batches === 1);
  await app.press("id:library");
  await app.clock!.runFor(2_100);
  expect(batches).toBe(1);
  expect(app.storage()["gamepass.arrivals.US.en-US.v1"]).toBe(undefined);
});

test("catalog de-duplicates feed IDs, batches lookups and retains complete results during partial failures", async () => {
  const ids = Array.from({ length: 51 }, (_, index) => "9" + String(index).padStart(11, "0"));
  const batches: string[][] = [];
  let partial = false, omitLast = false;
  const app = await open("../App.tsx", { clock: { time: now }, storage, network: {
    [catalogUrl]: () => ({ body: [{ siglId: feed }, ...ids.slice(0, omitLast ? -1 : undefined).map(id => ({ id }))] }),
    [productUrl]: req => {
      const requested: string[] = JSON.parse(req.body!).productIds;
      batches.push(requested);
      return partial && requested.length === 1 ? { status: 503 }
        : { body: { productSummaries: requested.map(productId => ({ productId, title: productId })) } };
    },
  } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-" + ids[50]);
  expect(batches.map(batch => batch.length)).toEqual([50, 1]);
  expect(batches.flat()).toEqual(ids);
  expect(ids.every(productId => app.shows("id:arrival-" + productId))).toBe(true);
  expect(app.shows(english["arrivals.partial"])).toBe(false);
  partial = true;
  await app.press("id:arrivals-refresh");
  await app.waitFor(english["arrivals.partial"]);
  expect(batches.map(batch => batch.length)).toEqual([50, 1, 50, 1]);
  expect(ids.every(productId => app.shows("id:arrival-" + productId))).toBe(true);

  await app.waitUntil(() => app.enabled("id:arrivals-refresh"));
  partial = false;
  omitLast = true;
  await app.press("id:arrivals-refresh");
  await app.waitUntil(() => !app.shows("id:arrival-" + ids[50]));
  expect(app.shows(english["arrivals.partial"])).toBe(false);
  expect(app.shows("id:arrival-" + ids[49])).toBe(true);
  expect(batches.map(batch => batch.length)).toEqual([50, 1, 50, 1, 50]);
});
