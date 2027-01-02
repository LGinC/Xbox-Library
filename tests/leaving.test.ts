import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { leavingRemaining } from "../src/services/leaving";

const consoleId = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
const pcId = "cc7fc951-d00f-410e-9e02-5e4628e04163";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const day = Date.UTC(2026, 11, 31);
const productsBody = {
  productSummaries: [
    { productId: "9NBFGKQLMV33", passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { exitDateUTC: "2027-01-01T10:00:00Z" },
      CFQ7TTC0P85B: { exitDateUTC: "9999-12-31T00:00:00Z" },
    } },
    { productId: "9NFZHXPSB473", passMetadataByPassProductId: {} },
  ],
};

test("departure remaining time switches from days to hours", () => {
  expect(leavingRemaining(day, new Date(2026, 11, 29, 0, 43).getTime())).toEqual({ kind: "days", value: 2 });
  expect(leavingRemaining(day, new Date(2026, 11, 30, 23, 59).getTime())).toEqual({ kind: "days", value: 1 });
  expect(leavingRemaining(day, new Date(2026, 11, 31, 12, 0).getTime())).toEqual({ kind: "hours", value: 11 });
  expect(leavingRemaining(day, new Date(2026, 11, 31, 23, 30).getTime())).toEqual({ kind: "hours", value: 1 });
  expect(leavingRemaining(day, new Date(2027, 0, 1, 0, 0).getTime())).toEqual({ kind: "expired", value: 0 });
});

const start = Date.UTC(2026, 11, 29);
const storage = { testLibrary: JSON.stringify({ lang: "en", games: [], settings: { online: true } }),
  "gamepass.arrivals.US.en-US.v1": JSON.stringify({ games: [], partial: false, checkedAt: start }) };

test("catalog requests are anonymous and partial outages stay visible", async () => {
  const id = "9NFZHXPSB473";
  const app = await open("../App.tsx", { clock: { time: start }, storage, network: {
    [catalogUrl]: req => req.url.includes(consoleId) ? { status: 503 } : { body: [{ siglId: pcId }, { id }] },
    [productUrl]: { body: productsBody },
  } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + id);
  expect(app.shows(english["leaving.partial"])).toBe(true);
  expect(app.shows("id:leaving-plan-pc-" + id)).toBe(true);
  expect(app.shows("id:leaving-plan-xbox-" + id)).toBe(false);
  expect(app.shows("Estimated departure: -")).toBe(true);
  const requests = app.requests().filter(req => req.url.startsWith("https://catalog.gamepass.com/") ||
    req.url.startsWith("https://emerald.xboxservices.com/"));
  expect(requests.length).toBe(3);
  expect(requests.every(req => !Object.keys(req.headers).some(key => /^(authorization|cookie)$/i.test(key)))).toBe(true);
  const post = requests.find(req => req.method === "POST")!;
  expect(Object.values(post.headers)).toContain("XboxLibrary.1.0");
  expect(JSON.parse(post.body!)).toEqual({ productIds: [id] });
});

test("a failed product-date lookup keeps the leaving list usable", async () => {
  const id = "9NBFGKQLMV33";
  const app = await open("../App.tsx", { clock: { time: start }, storage, network: {
    [catalogUrl]: { body: [{ siglId: pcId }, { id }] }, [productUrl]: { status: 503 },
  } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + id);
  expect(app.shows("id:leaving-plan-pc-" + id)).toBe(true);
  expect(app.shows("Estimated departure: -")).toBe(true);
  expect(app.shows(english["leaving.partial"])).toBe(true);
});

test("catalog fails when neither platform can be loaded", async () => {
  const app = await open("../App.tsx", { clock: { time: start }, storage, network: { [catalogUrl]: { status: 503 } } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor(english["leaving.failed"]);
  expect(app.shows(english["leaving.none"])).toBe(false);
});

test("the leaving list shows departure date, days and hours before departure", async () => {
  const subscribed = { id: "subscribed", name: "Pass Game", source: "manual", gamePass: true, owned: false, productId: "9NBFGKQLMV33" };
  const owned = { ...subscribed, id: "owned", name: "Purchased", owned: true };
  const start = new Date(2026, 11, 29, 0, 43).getTime();
  const app = await open("../App.tsx", {
    width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: JSON.stringify({ lang: "en", games: [subscribed, owned], settings: { online: true },
      mc: { subscribed: { status: "ok", ts: start }, owned: { status: "ok", ts: start } },
      hltb: { subscribed: { status: "ok", ts: start }, owned: { status: "ok", ts: start } } }) },
    network: {
      "GET https://catalog.gamepass.com/sigls/v3*": request => request.url.includes(consoleId)
        ? { status: 503 } : { body: [{ siglId: pcId }, { id: "9NBFGKQLMV33" }] },
      [productUrl]: { body: productsBody },
    },
  });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-9NBFGKQLMV33");
  expect(app.shows(english["leaving.partial"])).toBe(true);
  expect(app.shows("Estimated departure: Dec 31, 2026")).toBe(true);
  expect(app.shows("2 days left")).toBe(true);
  app.clock!.setSystemTime(new Date(2026, 11, 31, 12, 0).getTime());
  await app.clock!.runFor(60_000);
  expect(app.shows("11 hours left")).toBe(true);
  app.clock!.setSystemTime(new Date(2026, 11, 31, 23, 30).getTime());
  await app.clock!.runFor(60_000);
  expect(app.shows("1 hour left")).toBe(true);
  await app.press("id:leaving-refresh");
  await app.waitUntil(() => app.requests().filter(request => request.url.includes(consoleId) || request.url.includes(pcId)).length === 4);
  expect(app.requests().filter(request => request.url.includes("catalog.gamepass.com"))
    .every(request => !request.url.includes("9NBFGKQLMV33"))).toBe(true);
  expect(app.requests().filter(request => request.url.startsWith("https://emerald.xboxservices.com/"))
    .every(request => !request.url.includes("9NBFGKQLMV33"))).toBe(true);
});

test("offline settings prevent catalog lookups", async () => {
  const app = await open("../App.tsx", {
    storage: { testLibrary: JSON.stringify({ lang: "en", games: [{ id: "subscribed", name: "Pass Game", source: "manual",
      gamePass: true, owned: false, productId: "9NBFGKQLMV33" }], settings: { online: false } }) },
  });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  expect(app.shows("Online lookup is disabled in settings.")).toBe(true);
  expect(app.requests().some(request => request.url.includes("catalog.gamepass.com"))).toBe(false);
});

test("failed catalog lookups can be retried", async () => {
  const now = Date.now();
  let requests = 0;
  const app = await open("../App.tsx", {
    storage: { testLibrary: JSON.stringify({ lang: "en", games: [{ id: "subscribed", name: "Pass Game", source: "manual",
      gamePass: true, owned: false, productId: "9NBFGKQLMV33" }], settings: { online: true },
      mc: { subscribed: { status: "ok", ts: now } }, hltb: { subscribed: { status: "ok", ts: now } } }) },
    network: {
      "GET https://catalog.gamepass.com/sigls/v3*": request => {
        if (!request.url.includes(consoleId) && !request.url.includes(pcId)) return { status: 503 };
        requests++;
        if (requests <= 2) return { status: 503 };
        return { body: [{ siglId: request.url.includes(consoleId) ? consoleId : pcId }, { id: "9NBFGKQLMV33" }] };
      },
      [productUrl]: { body: productsBody },
    },
  });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("Could not load the catalogs. Check your connection and retry.");
  await app.press("id:leaving-refresh");
  await app.waitFor("id:leaving-9NBFGKQLMV33");
  expect(requests).toBe(4);
});

test("leaving cards show platform minimum plans and cached MC scores on narrow screens", async () => {
  const start = Date.parse("2026-12-29T12:00:00Z");
  const subscribed = { id: "subscribed", name: "A Very Long Game Title That Must Wrap Within the Card", source: "manual",
    gamePass: true, owned: false, productId: "9NBFGKQLMV33" };
  const unscored = { id: "unscored", name: "Unknown Plan Game", source: "manual",
    gamePass: true, owned: false, productId: "9NFZHXPSB473" };
  const active = { entryDateUTC: "2026-01-01T00:00:00Z", exitDateUTC: "2027-01-01T10:00:00Z" };
  const products = { productSummaries: [
    { productId: subscribed.productId, title: "Catalog Game", availableOn: ["XboxOne", "PC"], passMetadataByPassProductId: {
      CFQ7TTC0P85B: active, CFQ7TTC0KHS0: active, CFQ7TTC0KGQ8: active,
    } },
    { productId: unscored.productId, title: "Unknown Plan Game", availableOn: ["PC"], passMetadataByPassProductId: {} },
  ] };
  let failDetails = false, recovered = false, failedDetails = 0;
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, reducedMotion: true,
    clock: { time: start }, storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: true },
      games: [subscribed, unscored],
      mc: { subscribed: { status: "ok", meta: 88, genres: [], ts: start }, unscored: { status: "ok", genres: [], ts: start } },
      hltb: { subscribed: { status: "ok", ts: start }, unscored: { status: "ok", ts: start } },
    }) }, network: {
      "GET https://catalog.gamepass.com/sigls/v3*": request => request.url.includes(consoleId)
        ? { body: [{ siglId: consoleId }, { id: subscribed.productId }] }
        : request.url.includes(pcId)
          ? { body: [{ siglId: pcId }, { id: subscribed.productId }, { id: unscored.productId }] }
          : { status: 503 },
      [productUrl]: () => {
        if (failDetails) { failedDetails++; return { status: 503 }; }
        return { body: recovered ? { productSummaries: [
          { ...products.productSummaries[0], passMetadataByPassProductId: { CFQ7TTC0KHS0: active, CFQ7TTC0KGQ8: active } },
          products.productSummaries[1],
        ] } : products };
      },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-9NBFGKQLMV33");
  await app.waitFor("id:leaving-9NFZHXPSB473");
  expect(app.shows("Xbox · Minimum plan: Game Pass Premium")).toBe(true);
  expect(app.shows("PC · Minimum plan: Game Pass Premium / PC Game Pass")).toBe(true);
  expect(app.shows("PC · Minimum plan: -")).toBe(true);
  const text = app.texts().join(" ");
  expect(text).toContain("MC 88");
  expect(text).toContain("MC -");
  for (const id of ["leaving-9NBFGKQLMV33", "leaving-mc-9NBFGKQLMV33", "leaving-plan-xbox-9NBFGKQLMV33",
    "leaving-plan-pc-9NBFGKQLMV33", "leaving-9NFZHXPSB473"]) {
    const row = app.layout("id:" + id)!;
    expect(row.x >= 0 && row.x + row.width <= 360).toBe(true);
  }
  expect(app.requests().some(request => request.url.includes("backend.metacritic.com"))).toBe(false);
  failDetails = true;
  await app.press("id:leaving-refresh");
  await app.waitFor(english["leaving.partial"]);
  expect(failedDetails).toBe(1);
  expect(app.shows("Xbox · Minimum plan: Game Pass Premium")).toBe(true);
  expect(app.shows("PC · Minimum plan: Game Pass Premium / PC Game Pass")).toBe(true);
  expect(app.shows("Xbox · Minimum plan: -")).toBe(false);
  expect(app.texts().join(" ")).toContain("MC 88");

  await app.waitUntil(() => app.enabled("id:leaving-refresh"));
  failDetails = false;
  recovered = true;
  await app.press("id:leaving-refresh");
  await app.waitFor("Xbox · Minimum plan: Game Pass Ultimate");
  expect(app.shows("Xbox · Minimum plan: Game Pass Premium")).toBe(false);
  expect(app.shows(english["leaving.partial"])).toBe(false);
  expect(app.texts().join(" ")).toContain("MC 88");
});
