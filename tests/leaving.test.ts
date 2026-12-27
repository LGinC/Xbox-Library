import { afterEach, expect, open, test } from "nsh/test";
import { catalogIds, leavingCatalog, leavingMatches } from "../src/services/leaving";
import type { Game } from "../src/core/state";

const consoleId = "393f05bf-e596-4ef6-9487-6d4fa0eab987";
const pcId = "cc7fc951-d00f-410e-9e02-5e4628e04163";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const game = (id: string, values: Partial<Game> = {}): Game => ({
  id, name: id, title: id, played: false, sus: false, owned: false, gamePass: true, ...values,
});

test("catalog validates Microsoft metadata and product IDs", () => {
  expect(catalogIds([{ siglId: consoleId }, { id: "9nbfgkqlmv33" }], consoleId)).toEqual(["9NBFGKQLMV33"]);
  for (const body of [[], [{ siglId: pcId }], [{ siglId: consoleId }, { id: "bad" }]]) {
    let failed = false;
    try { catalogIds(body, consoleId); } catch { failed = true; }
    expect(failed).toBe(true);
  }
});

test("matches only unfinished Game Pass games without a permanent license", () => {
  const finished: Game["mark"] = JSON.parse('{"status":"finished"}');
  const library = [
    game("both", { productId: "9nbfgkqlmv33" }),
    game("base", { productId: "9OTHEREDITION", baseProductIds: ["9NFZHXPSB473"] }),
    game("ambiguous", { baseProductIds: ["9NFZHXPSB473", "9NBFGKQLMV33"] }),
    game("owned", { productId: "9NBFGKQLMV33", owned: true }),
    game("finished", { productId: "9NBFGKQLMV33", mark: finished }),
    game("notpass", { productId: "9NBFGKQLMV33", gamePass: false }),
  ];
  const results = leavingMatches(library, { console: ["9NBFGKQLMV33"], pc: ["9NBFGKQLMV33", "9NFZHXPSB473"], checkedAt: 1 });
  expect(results.map(item => [item.game.id, item.console, item.pc, item.base])).toEqual([
    ["both", true, true, false], ["base", false, true, true],
  ]);
});

test("catalog requests are anonymous and partial outages stay visible", async () => {
  const requests: [string, string | undefined, string | undefined][] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push([url, init?.credentials, init?.redirect]);
    if (url.includes(consoleId)) return new Response("", { status: 503 });
    return new Response(JSON.stringify([{ siglId: pcId }, { id: "9NFZHXPSB473" }]), { status: 200 });
  };
  const result = await leavingCatalog();
  expect(result.console).toBe(null);
  expect(result.pc).toEqual(["9NFZHXPSB473"]);
  expect(requests.length).toBe(2);
  expect(requests.every(([url, credentials, redirect]) => url.startsWith("https://catalog.gamepass.com/") &&
    url.includes("market=US") && credentials === "omit" && redirect === "error")).toBe(true);
});

test("catalog fails when neither platform can be loaded", async () => {
  globalThis.fetch = async () => { throw new Error("offline"); };
  let failed = false;
  try { await leavingCatalog(); } catch { failed = true; }
  expect(failed).toBe(true);
});

test("statistics show matched games, partial availability and refresh", async () => {
  const subscribed = { id: "subscribed", name: "Pass Game", source: "manual", gamePass: true, owned: false, productId: "9NBFGKQLMV33" };
  const owned = { ...subscribed, id: "owned", name: "Purchased", owned: true };
  const now = Date.now();
  const app = await open("../App.tsx", {
    width: 1220, height: 800,
    storage: { testLibrary: JSON.stringify({ lang: "en", games: [subscribed, owned], settings: { online: true },
      mc: { subscribed: { status: "ok", ts: now }, owned: { status: "ok", ts: now } },
      hltb: { subscribed: { status: "ok", ts: now }, owned: { status: "ok", ts: now } } }) },
    network: { "GET https://catalog.gamepass.com/sigls/v3*": request => request.url.includes(consoleId)
      ? { status: 503 } : { body: [{ siglId: pcId }, { id: "9NBFGKQLMV33" }] } },
  });
  await app.press("id:stats");
  await app.waitFor("id:leaving-subscribed");
  expect(app.shows("id:leaving-owned")).toBe(false);
  expect(app.shows("A platform catalog could not be loaded; results are incomplete.")).toBe(true);
  await app.press("id:leaving-refresh");
  await app.waitUntil(() => app.requests().filter(request => request.url.includes("catalog.gamepass.com")).length === 4);
  expect(app.requests().filter(request => request.url.includes("catalog.gamepass.com"))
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
    network: { "GET https://catalog.gamepass.com/sigls/v3*": request => {
      requests++;
      if (requests <= 2) return { status: 503 };
      return { body: [{ siglId: request.url.includes(consoleId) ? consoleId : pcId }, { id: "9NBFGKQLMV33" }] };
    } },
  });
  await app.press("id:stats");
  await app.waitFor("Could not load the catalogs. Check your connection and retry.");
  await app.press("id:leaving-refresh");
  await app.waitFor("id:leaving-subscribed");
  expect(requests).toBe(4);
});
