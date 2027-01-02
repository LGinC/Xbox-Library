import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";

const arrivalsKey = "gamepass.arrivals.US.en-US.v1";
const leavingKey = "gamepass.leaving.US.en-US.v1";
const arrivalFeed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const consoleFeed = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
const pcFeed = "cc7fc951-d00f-410e-9e02-5e4628e04163";
const productId = "9NQPJ4M6SMDF";
const start = Date.parse("2027-01-01T12:00:00Z");
const day = 86400000;
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const library = JSON.stringify({
  lang: "en", settings: { online: true },
  games: [{ id: "subscribed", name: "Pass Game", source: "manual", gamePass: true, owned: false, productId }],
  mc: { subscribed: { status: "ok", genres: [], ts: start } },
  hltb: { subscribed: { status: "ok", ts: start } },
});
const arrivals = JSON.stringify({ games: [], partial: false, checkedAt: start });

function leaving(exitAt?: number) {
  return JSON.stringify({ console: [productId], pc: [productId],
    exitDates: exitAt == null ? {} : { [productId]: exitAt },
    plans: { [productId]: { console: ["Game Pass Ultimate"], pc: ["PC Game Pass"] } },
    titles: { [productId]: "Pass Game" }, detailsFailed: false, checkedAt: start });
}

test("leaving cache is reused, manual refresh bypasses it, and a past departure does not loop", async () => {
  const exitAt = Date.parse("2027-01-03T13:00:00Z");
  const displayedDeadline = new Date(2027, 0, 3, 23, 59, 59, 999).getTime();
  let requests = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library, [arrivalsKey]: arrivals, [leavingKey]: leaving(exitAt) }, network: {
      [catalogUrl]: (request: { url: string }) => {
        const feed = request.url.includes(consoleFeed) ? consoleFeed : request.url.includes(pcFeed) ? pcFeed : arrivalFeed;
        if (feed !== arrivalFeed) requests++;
        return { body: feed === arrivalFeed ? [{ siglId: feed }] : [{ siglId: feed }, { id: productId }] };
      },
      [productUrl]: { body: { productSummaries: [{ productId, title: "Pass Game", availableOn: ["PC"],
        passMetadataByPassProductId: { CFQ7TTC0KGQ8: {
          entryDateUTC: "2026-01-01T00:00:00Z", exitDateUTC: new Date(exitAt).toISOString(),
        } } }] } },
    } });
  app.clock!.pause();
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + productId);
  expect(requests).toBe(0);

  app.clock!.setSystemTime(start + 1);
  await app.press("id:leaving-refresh");
  await app.waitUntil(() => JSON.parse(app.storage()[leavingKey]).checkedAt === start + 1);
  expect(requests).toBe(2);

  const firstDeadline = Math.min(exitAt, displayedDeadline);
  const lastDeadline = Math.max(exitAt, displayedDeadline);
  await app.clock!.fastForward(firstDeadline - start - 1);
  await app.waitUntil(() => requests === 4);
  await app.waitFor("id:leaving-" + productId);
  await app.clock!.fastForward(lastDeadline - firstDeadline);
  await app.waitUntil(() => requests === 6);
  await app.waitFor("id:leaving-" + productId);
  await app.clock!.runFor(3 * 60_000);
  expect(requests).toBe(6);
});

test("a five-day expiry refreshes an open page once and resumes after a failed request", async () => {
  let requests = 0;
  let fail = true;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library, [arrivalsKey]: arrivals, [leavingKey]: leaving() }, network: {
      [catalogUrl]: (request: { url: string }) => {
        const feed = request.url.includes(consoleFeed) ? consoleFeed : request.url.includes(pcFeed) ? pcFeed : arrivalFeed;
        if (feed === arrivalFeed) return { body: [{ siglId: feed }] };
        requests++;
        return fail ? { status: 503 } : { body: [{ siglId: feed }, { id: productId }] };
      },
      [productUrl]: { body: { productSummaries: [{ productId, title: "Pass Game", availableOn: ["PC"],
        passMetadataByPassProductId: {} }] } },
    } });
  app.clock!.pause();
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + productId);
  expect(requests).toBe(0);

  await app.clock!.fastForward(5 * day);
  await app.waitFor(english["leaving.failed"]);
  expect(requests).toBe(2);
  await app.clock!.runFor(3 * 60_000);
  expect(requests).toBe(2);

  await app.setLifecycle("background");
  fail = false;
  await app.setLifecycle("active");
  await app.waitFor("id:leaving-" + productId);
  await app.waitUntil(() => JSON.parse(app.storage()[leavingKey]).checkedAt > start);
  expect(requests).toBe(4);
});

test("legacy leaving caches without titles are refreshed even before five days", async () => {
  let requests = 0;
  const legacy = JSON.stringify({ console: [productId], pc: [], exitDates: {}, plans: {}, detailsFailed: false, checkedAt: start });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library, [arrivalsKey]: arrivals, [leavingKey]: legacy }, network: {
      [catalogUrl]: (request: { url: string }) => {
        const feed = request.url.includes(consoleFeed) ? consoleFeed : pcFeed;
        requests++;
        return { body: [{ siglId: feed }, { id: productId }] };
      },
      [productUrl]: { body: { productSummaries: [{ productId, title: "Refreshed Title", availableOn: ["PC"],
        passMetadataByPassProductId: {} }] } },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + productId);
  await app.waitUntil(() => JSON.parse(app.storage()[leavingKey]).titles?.[productId] === "Refreshed Title");
  expect(requests).toBe(2);
});
