import { afterEach, expect, open, test } from "nsh/test";
import english from "../locales/en.json";
import {
  catalogIds, completionRemaining, departureDay, exitDatesFromProducts, leavingCatalog, leavingMatches, leavingRemaining,
} from "../src/services/leaving";
import type { Game } from "../src/core/state";

const consoleId = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
const pcId = "cc7fc951-d00f-410e-9e02-5e4628e04163";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const game = (id: string, values: Partial<Game> = {}): Game => ({
  id, name: id, title: id, played: false, sus: false, owned: false, gamePass: true, ...values,
});

const exitAt = Date.parse("2027-01-01T10:00:00Z");
const productsBody = {
  productSummaries: [
    { productId: "9NBFGKQLMV33", passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { exitDateUTC: "2027-01-01T10:00:00Z" },
      CFQ7TTC0P85B: { exitDateUTC: "9999-12-31T00:00:00Z" },
    } },
    { productId: "9NFZHXPSB473", passMetadataByPassProductId: {} },
  ],
};

test("catalog validates Microsoft metadata and product IDs", () => {
  expect(catalogIds([{ siglId: consoleId }, { id: "9nbfgkqlmv33" }], consoleId)).toEqual(["9NBFGKQLMV33"]);
  for (const body of [[], [{ siglId: pcId }], [{ siglId: consoleId }, { id: "bad" }]]) {
    let failed = false;
    try { catalogIds(body, consoleId); } catch { failed = true; }
    expect(failed).toBe(true);
  }
});

test("product metadata yields the earliest plausible departure date", () => {
  expect(exitDatesFromProducts(productsBody)).toEqual({ "9NBFGKQLMV33": exitAt });
  let failed = false;
  try { exitDatesFromProducts({}); } catch { failed = true; }
  expect(failed).toBe(true);
});

test("departure day and remaining time switch from days to hours", () => {
  expect(departureDay(exitAt)).toBe(Date.UTC(2026, 11, 31));
  expect(leavingRemaining(exitAt, new Date(2026, 11, 29, 0, 43).getTime())).toEqual({ kind: "days", value: 2 });
  expect(leavingRemaining(exitAt, new Date(2026, 11, 30, 23, 59).getTime())).toEqual({ kind: "days", value: 1 });
  expect(leavingRemaining(exitAt, new Date(2026, 11, 31, 12, 0).getTime())).toEqual({ kind: "hours", value: 11 });
  expect(leavingRemaining(exitAt, new Date(2026, 11, 31, 23, 30).getTime())).toEqual({ kind: "hours", value: 1 });
  expect(leavingRemaining(exitAt, new Date(2027, 0, 1, 0, 0).getTime())).toEqual({ kind: "expired", value: 0 });
});

test("matches every catalog product once and prefers exact library IDs over a single base ID", () => {
  const first = "9NBFGKQLMV33", second = "9NFZHXPSB473", third = "9NQPJ4M6SMDF";
  const fourth = "9P54Q8W3TF4W", unknown = "9N5NPMGBPCCR";
  const library = [
    game("fallback", { baseProductIds: [first] }),
    game("owned", { productId: first.toLowerCase(), owned: true }),
    game("finished", { baseProductIds: [second], mark: { status: "finished" } }),
    game("unplayed", { productId: third, played: false }),
    game("notpass", { productId: fourth, gamePass: false }),
    game("ambiguous", { baseProductIds: [unknown, second] }),
  ];
  const results = leavingMatches(library, {
    console: [first, third, fourth, unknown], pc: [first, second, first],
    titles: { [first]: "Catalog Title", [second]: "Base Title", [third]: "Third", [fourth]: "Fourth", [unknown]: "Public Game" },
    exitDates: { [first]: exitAt }, checkedAt: 1,
  });
  expect(results.length).toBe(5);
  const item = (id: string) => results.find(result => result.id === id)!;
  expect([item(first).game?.id, item(first).title, item(first).console, item(first).pc, item(first).base, item(first).exitAt])
    .toEqual(["owned", "owned", true, true, false, exitAt]);
  expect([item(second).game?.id, item(second).base, item(second).console, item(second).pc]).toEqual(["finished", true, false, true]);
  expect(item(third).game?.id).toBe("unplayed");
  expect(item(fourth).game?.id).toBe("notpass");
  expect([item(unknown).game, item(unknown).title]).toEqual([undefined, "Public Game"]);
});

test("completion estimate requires valid playtime and main-story hours unless explicitly finished", () => {
  expect(completionRemaining(game("g", { minutes: 150, length: { status: "ok", main: 10 } }))).toBe(7.5);
  expect(completionRemaining(game("g", { minutes: 0, length: { status: "ok", main: 10 } }))).toBe(10);
  expect(completionRemaining(game("g", { minutes: 900, length: { status: "ok", main: 10 } }))).toBe(0);
  expect(completionRemaining(game("g", { mark: { status: "finished" } }))).toBe(0);
  expect(completionRemaining(undefined)).toBe(undefined);
  for (const values of [
    { length: { status: "ok", main: 10 } },
    { minutes: -1, length: { status: "ok", main: 10 } },
    { minutes: NaN, length: { status: "ok", main: 10 } },
    { minutes: Infinity, length: { status: "ok", main: 10 } },
    { minutes: 0, length: { status: "ok", main: 0 } },
    { minutes: 0, length: { status: "ok", main: Infinity } },
    { minutes: 0, length: { status: "error", main: 10 } },
  ]) expect(completionRemaining(game("g", values))).toBe(undefined);
});

test("catalog requests are anonymous and partial outages stay visible", async () => {
  const requests: [string, string | undefined, string | undefined][] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push([url, init?.credentials, init?.redirect]);
    if (url.includes(consoleId)) return new Response("", { status: 503 });
    if (url.includes("emerald.xboxservices.com")) {
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>)["MS-CV"]).toBeTruthy();
      const ids = JSON.parse(String(init?.body)).productIds;
      expect(ids).toEqual(["9NFZHXPSB473"]);
      return new Response(JSON.stringify({ productSummaries:
        productsBody.productSummaries.filter(item => ids.includes(item.productId)) }), { status: 200 });
    }
    return new Response(JSON.stringify([{ siglId: pcId }, { id: "9NFZHXPSB473" }]), { status: 200 });
  };
  const result = await leavingCatalog(undefined, true);
  expect(result.console).toBe(null);
  expect(result.pc).toEqual(["9NFZHXPSB473"]);
  expect(result.exitDates).toEqual({});
  expect(requests.length).toBe(3);
  expect(requests.every(([url, credentials, redirect]) => url.startsWith("https://catalog.gamepass.com/") ||
    url.startsWith("https://emerald.xboxservices.com/")) &&
    requests.every(([, credentials, redirect]) => credentials === "omit" && redirect === "error")).toBe(true);
});

test("a failed product-date lookup keeps the leaving list usable", async () => {
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("emerald.xboxservices.com")) return new Response("", { status: 503 });
    return new Response(JSON.stringify([{ siglId: pcId }, { id: "9NBFGKQLMV33" }]), { status: 200 });
  };
  const result = await leavingCatalog(undefined, true);
  expect(result.pc).toEqual(["9NBFGKQLMV33"]);
  expect(result.exitDates).toEqual({});
});

test("catalog fails when neither platform can be loaded", async () => {
  globalThis.fetch = async () => { throw new Error("offline"); };
  let failed = false;
  try { await leavingCatalog(undefined, true); } catch { failed = true; }
  expect(failed).toBe(true);
});

test("statistics show departure date, days and hours before departure", async () => {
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
  let failDetails = false;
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
      [productUrl]: () => failDetails ? { status: 503 } : { body: products },
    } });
  await app.press("id:stats");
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
  expect(app.shows("Xbox · Minimum plan: -")).toBe(true);
  expect(app.texts().join(" ")).toContain("MC 88");
});
