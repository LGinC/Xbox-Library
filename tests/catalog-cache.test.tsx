import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";

const arrivalsKey = "gamepass.arrivals.US.en-US.v1";
const leavingKey = "gamepass.leaving.US.en-US.v1";
const feed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const id = "9NQPJ4M6SMDF";
const start = Date.parse("2027-01-01T12:00:00Z");
const day = 86400000;
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const library = (online = true) => JSON.stringify({
  lang: "en", settings: { online }, games: [{ id: "owned", name: "Owned Game", source: "manual", owned: true }],
  mc: { owned: { status: "ok", genres: [], ts: start } }, hltb: { owned: { status: "ok", ts: start } },
});
const cached = JSON.stringify({ games: [{ id, title: "Upcoming Game", entries: [{ platforms: ["PC"], plans: ["PC Game Pass"] }] }],
  partial: false, checkedAt: start });
const emptyLeaving = (checkedAt: number) => JSON.stringify({ console: [], pc: [], exitDates: {}, plans: {}, titles: {},
  detailsFailed: false, checkedAt });
const products = { productSummaries: [{ productId: id, title: "Upcoming Game", availableOn: ["PC"],
  passMetadataByPassProductId: { CFQ7TTC0KGQ8: { entryDateUTC: "9998-12-30T00:00:00Z" } } }] };

test("complete upcoming data survives reopening and manual failures do not replace it", async () => {
  let requests = 0;
  let mode: "complete" | "partial" | "failed" = "complete";
  const network = {
    [catalogUrl]: (request: { url: string }) => {
      requests++;
      return mode === "failed" || (mode === "partial" && request.url.includes("platformContext=pc"))
        ? { status: 503 } : { body: [{ siglId: feed }, { id }] };
    },
    [productUrl]: { body: products },
  };
  const first = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(), [leavingKey]: emptyLeaving(start) }, network });
  await first.waitFor("id:discover");
  await first.press("id:stats");
  await first.press("id:stats-pass-arrivals");
  await first.waitFor("id:arrival-" + id);
  await first.waitUntil(() => !!first.storage()[arrivalsKey]);
  expect(requests).toBe(2);

  const second = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: first.storage(), network });
  await second.waitFor("id:discover");
  await second.press("id:stats");
  await second.press("id:stats-pass-arrivals");
  await second.waitFor("id:arrival-" + id);
  expect(requests).toBe(2);

  second.clock!.setSystemTime(start + 1);
  await second.press("id:arrivals-refresh");
  await second.waitUntil(() => JSON.parse(second.storage()[arrivalsKey]).checkedAt === start + 1);
  expect(requests).toBe(4);
  const complete = second.storage()[arrivalsKey];

  mode = "partial";
  await second.press("id:arrivals-refresh");
  await second.waitFor(english["arrivals.partial"]);
  expect(second.storage()[arrivalsKey]).toBe(complete);
  mode = "failed";
  await second.press("id:arrivals-refresh");
  await second.waitFor(english["arrivals.failed"]);
  expect(second.storage()[arrivalsKey]).toBe(complete);
});

test("expired or invalid upcoming caches are fetched again", async () => {
  for (const raw of ["{", JSON.stringify({ games: [], partial: false, checkedAt: "invalid" }), cached]) {
    let requests = 0;
    const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start + 5 * day },
      storage: { testLibrary: library(), [arrivalsKey]: raw, [leavingKey]: emptyLeaving(start + 5 * day) }, network: {
        [catalogUrl]: () => { requests++; return { body: [{ siglId: feed }, { id }] }; },
        [productUrl]: { body: products },
      } });
    await app.waitFor("id:discover");
    await app.press("id:stats");
    await app.waitFor("id:stats-pass-arrivals");
    await app.press("id:stats-pass-arrivals");
    await app.waitFor("id:arrival-" + id);
    await app.waitUntil(() => app.storage()[arrivalsKey] !== raw);
    expect(requests).toBe(2);
    expect(JSON.parse(app.storage()[arrivalsKey]).checkedAt).toBeGreaterThanOrEqual(start + 5 * day);
  }
});

test("clearing caches while a store lookup is pending prevents late repopulation", async () => {
  let releaseProduct!: () => void;
  let productRequests = 0, productResponses = 0;
  const productGate = new Promise<void>(resolve => { releaseProduct = resolve; });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(), [leavingKey]: emptyLeaving(start) }, network: {
      [catalogUrl]: { body: [{ siglId: feed }, { id }] },
      [productUrl]: async () => {
        productRequests++;
        await productGate;
        productResponses++;
        return { body: products };
      },
    } });
  await app.waitFor("id:discover");
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitUntil(() => productRequests === 1);
  await app.press("id:settings");
  await app.waitFor("id:clear-cache");
  await app.waitUntil(() => app.enabled("id:clear-cache"));
  app.onDialog(dialog => dialog.buttons[1]);
  await app.press("id:clear-cache");
  await app.waitFor(english["cache.size"].replace("%{size}", "0 B"));
  expect(productResponses).toBe(0);
  releaseProduct();
  await app.waitUntil(() => productResponses === 1);
  await app.press("id:close");
  await app.clock!.runFor(500);
  await app.waitFor("id:arrival-" + id);
  expect(app.storage()[arrivalsKey]).toBe(undefined);
  expect(app.storage()[leavingKey]).toBe(undefined);
  await app.press("id:library");
  await app.waitUntil(() => !app.shows("id:discover-page"));
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitUntil(() => app.requests().filter(request => request.url.includes(feed)).length === 4);
  await app.waitFor("id:arrival-" + id);
  expect(productRequests).toBe(2);
});

test("settings counts and clears Game Pass list caches without clearing the library", async () => {
  const leaving = JSON.stringify({ console: [id], pc: [], exitDates: {}, plans: {}, titles: { [id]: "Game" },
    detailsFailed: false, checkedAt: start });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(false), [arrivalsKey]: cached, [leavingKey]: leaving } });
  await app.waitFor("id:discover");
  await app.press("id:settings");
  const bytes = new TextEncoder().encode(cached).length + new TextEncoder().encode(leaving).length;
  await app.waitFor(english["cache.size"].replace("%{size}", `${bytes} B`));
  expect(app.enabled("id:clear-cache")).toBe(true);
  app.onDialog(dialog => dialog.buttons[1]);
  await app.press("id:clear-cache");
  await app.waitFor(english["cache.size"].replace("%{size}", "0 B"));
  expect(app.storage()[arrivalsKey]).toBe(undefined);
  expect(app.storage()[leavingKey]).toBe(undefined);
  expect(JSON.parse(app.storage().testLibrary).games[0].id).toBe("owned");
});

test("offline catalogs show expired cached data without requests or current countdowns", async () => {
  const publicId = "9P54Q8W3TF4W";
  const arrivals = JSON.stringify({ games: [{ id, title: "Upcoming Game", entries: [
    { platforms: ["PC"], plans: ["PC Game Pass"], date: start + day },
  ] }], partial: false, checkedAt: start });
  const leaving = JSON.stringify({ console: [id, publicId], pc: [], exitDates: { [id]: start + day },
    plans: {}, titles: { [id]: "Owned Game", [publicId]: "Public Game" }, detailsFailed: false, checkedAt: start });
  const offline = JSON.stringify({ lang: "en", settings: { online: false }, games: [
    { id: "owned", name: "Owned Game", source: "manual", productId: id },
  ] });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start + 5 * day },
    storage: { testLibrary: offline, [arrivalsKey]: arrivals, [leavingKey]: leaving } });
  await app.waitFor("id:discover");
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-" + id);
  expect(app.shows(english["catalog.expired"])).toBe(true);
  expect(app.shows(english["arrivals.available"])).toBe(false);
  expect(app.enabled("id:arrivals-refresh")).toBe(false);
  await app.press("id:pass-tab-leaving");
  await app.waitFor("id:leaving-" + publicId);
  expect(app.shows(english["catalog.expired"])).toBe(true);
  expect(app.shows(english["leaving.expired"])).toBe(false);
  await app.press("id:leaving-library-only");
  expect(app.shows("id:leaving-" + id)).toBe(true);
  expect(app.shows("id:leaving-" + publicId)).toBe(false);
  expect(app.requests()).toEqual([]);
});

test("Game Pass platform selection filters both cached event lists", async () => {
  const consoleId = "9P54Q8W3TF4W";
  const arrivals = JSON.stringify({ games: [
    { id, title: "PC Game", entries: [{ platforms: ["PC"], plans: [] }] },
    { id: consoleId, title: "Console Game", entries: [{ platforms: ["Xbox Series X|S"], plans: [] }] },
  ], partial: false, checkedAt: start });
  const leaving = JSON.stringify({ console: [consoleId], pc: [id], exitDates: {}, plans: {},
    titles: { [id]: "PC Game", [consoleId]: "Console Game" }, detailsFailed: false, checkedAt: start });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(false), [arrivalsKey]: arrivals, [leavingKey]: leaving } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor("id:discover-pass");
  await app.press("id:discover-pass");
  await app.waitFor("id:pass-tab-arrivals");
  await app.press("id:pass-tab-arrivals");
  await app.waitFor("id:arrival-" + consoleId);
  await app.press("id:pass-platform");
  await app.press("PC");
  await app.waitUntil(() => !app.shows("id:arrival-" + consoleId));
  expect(app.shows("id:arrival-" + id)).toBe(true);
  await app.press("id:pass-tab-leaving");
  await app.waitFor("id:leaving-" + id);
  expect(app.shows("id:leaving-" + consoleId)).toBe(false);
  expect(app.requests()).toEqual([]);
});

test("partial refresh keeps expired complete results without an immediate retry loop", async () => {
  let requests = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(), [arrivalsKey]: JSON.stringify({ games: [{ id, title: "Cached Game",
      entries: [{ platforms: ["PC"], plans: [] }] }], partial: false, checkedAt: start - 5 * day + 1000 }),
      [leavingKey]: emptyLeaving(start) }, network: {
      [catalogUrl]: (request: { url: string }) => {
        requests++;
        return request.url.includes("platformContext=pc") ? { status: 503 } : { body: [{ siglId: feed }, { id }] };
      },
      [productUrl]: { body: products },
    } });
  await app.waitFor("id:discover");
  app.clock!.pause();
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("Cached Game");
  await app.clock!.runFor(1001);
  await app.waitFor(english["arrivals.partial"]);
  expect(app.shows("Cached Game")).toBe(true);
  const afterRefresh = requests;
  await app.clock!.runFor(10_000);
  expect(requests).toBe(afterRefresh);
});

test("a delayed leaving refresh is fresh even if its departure was already past", async () => {
  const consoleFeed = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
  const pcFeed = "cc7fc951-d00f-410e-9e02-5e4628e04163";
  const previous = JSON.stringify({ console: [id], pc: [id], titles: { [id]: "Previous Title" },
    exitDates: {}, plans: {}, detailsFailed: false, checkedAt: start });
  let requests = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(), [arrivalsKey]: JSON.stringify({ games: [], partial: false, checkedAt: start }),
      [leavingKey]: previous }, network: {
      [catalogUrl]: (request: { url: string }) => {
        requests++;
        const siglId = request.url.includes(consoleFeed) ? consoleFeed : pcFeed;
        return { delay: 2_000, body: [{ siglId }, { id }] };
      },
      [productUrl]: { body: { productSummaries: [{ productId: id, title: "Latest Title", availableOn: ["PC"],
        passMetadataByPassProductId: { CFQ7TTC0KGQ8: { exitDateUTC: "2026-12-30T10:00:00Z" } } }] } },
    } });
  await app.waitFor("id:discover");
  app.clock!.pause();
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("Previous Title");
  expect(requests).toBe(0);

  app.clock!.setSystemTime(start + 1_000);
  await app.press("id:leaving-refresh");
  await app.waitUntil(() => requests === 2);
  await app.clock!.runFor(2_001);
  await app.waitFor("Latest Title");
  await app.waitFor(english["leaving.expired"]);
  expect(app.shows(english["catalog.expired"])).toBe(false);
  expect(JSON.parse(app.storage()[leavingKey]).checkedAt).toBe(start + 1_000);

  await app.clock!.runFor(10_000);
  expect(requests).toBe(2);
});
