import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";

const feed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const id = "9NQPJ4M6SMDF", pending = "9P54Q8W3TF4W";
const start = Date.parse("2027-01-01T12:00:00Z");
const entry = "2027-01-03T12:00:00Z";
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const library = (online = true) => ({ testLibrary: JSON.stringify({
  lang: "en", settings: { online }, games: [{ id: "owned", name: "Owned Game", source: "manual", owned: true }],
  mc: { owned: { status: "ok", genres: [], ts: start } }, hltb: { owned: { status: "ok", ts: start } },
}) });
const products = { productSummaries: [
  { productId: id, title: "Upcoming Port", releaseDate: "2024-06-04T00:00:00Z", availableOn: ["XboxSeriesX", "PC"],
    passMetadataByPassProductId: { CFQ7TTC0KHS0: { entryDateUTC: entry }, CFQ7TTC0KGQ8: { entryDateUTC: entry } } },
  { productId: pending, title: "Pending Game", availableOn: ["XboxSeriesX"],
    passMetadataByPassProductId: { CFQ7TTC0KHS0: { entryDateUTC: "9998-12-30T00:00:00Z" } } },
] };
test("upcoming list shows public games, plans, dates and countdown without requesting MC or changing the library", async () => {
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, reducedMotion: true,
    clock: { time: start }, storage: library(), network: {
      [catalogUrl]: request => ({ body: [{ siglId: feed }, ...(request.url.includes("platformContext=pc") ? [] : [{ id }, { id: pending }])] }),
      [productUrl]: { body: products },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-" + id);
  const text = app.texts().join(" ");
  for (const value of ["Upcoming Port", "Pending Game", "Jan 3, 2027", "In 2 days", "Xbox Series X|S", "PC Game Pass", "Game Pass Ultimate", "To be announced"]) {
    expect(text).toContain(value);
  }
  expect(text.includes("9998")).toBe(false);
  expect(app.shows("MC")).toBe(false);
  const card = app.layout("id:arrivals")!;
  expect(card.x >= 0 && card.x + card.width <= 360).toBe(true);
  const row = app.layout("id:arrival-" + id)!;
  expect(row.x >= 0 && row.x + row.width <= 360).toBe(true);
  app.clock!.setSystemTime(Date.parse(entry) - 12 * 3600000);
  await app.clock!.runFor(60000);
  expect(app.shows("In 1 day")).toBe(true);
  app.clock!.setSystemTime(Date.parse(entry));
  await app.clock!.runFor(60000);
  await app.waitUntil(() => !app.shows("id:arrival-" + id) && app.shows("id:arrival-" + pending));
  expect(app.requests().some(request => request.url.includes("howlongtobeat"))).toBe(false);
  expect(app.requests().some(request => request.url.includes("backend.metacritic.com"))).toBe(false);
  const saved = JSON.parse(app.storage().testLibrary);
  expect(saved.games.length).toBe(1);
  expect(Object.keys(saved.mc)).toEqual(["owned"]);
});

test("offline upcoming list makes no catalog or MC requests", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start }, storage: library(false) });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  expect(app.shows(english["arrivals.offline"])).toBe(true);
  expect(app.enabled("id:arrivals-refresh")).toBe(false);
  expect(app.requests().some(request => /catalog.gamepass.com|emerald.xboxservices.com|backend.metacritic.com/.test(request.url))).toBe(false);
});

test("upcoming catalog failures can be retried, with partial results labelled", async () => {
  let failing = true, partial = true;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start }, storage: library(), network: {
    [catalogUrl]: request => failing || (partial && request.url.includes("platformContext=pc"))
      ? { status: 503 } : { body: [{ siglId: feed }, { id }] },
    [productUrl]: { body: products },
  } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor(english["arrivals.failed"]);
  expect(app.shows(english["arrivals.none"])).toBe(false);
  failing = false;
  await app.press("id:arrivals-refresh");
  await app.waitFor("id:arrival-" + id);
  expect(app.shows(english["arrivals.partial"])).toBe(true);
  partial = false;
  await app.press("id:arrivals-refresh");
  await app.waitUntil(() => app.shows("id:arrival-" + id) && !app.shows(english["arrivals.partial"]));
  expect(app.requests().some(request => request.url.includes("backend.metacritic.com"))).toBe(false);
});

test("statistics shortcuts open the selected Game Pass page without loading lists on the overview", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start }, storage: library(), network: {
    [catalogUrl]: { status: 503 }, [productUrl]: { status: 503 },
  } });
  await app.press("id:stats");
  await app.waitFor("id:stats-pass-navigation");
  expect(app.shows(english["pass.title"])).toBe(true);
  expect(app.requests().some(request => /catalog\.gamepass\.com|emerald\.xboxservices\.com/.test(request.url))).toBe(false);
  for (const [tab, content] of [["catalog", "pass-catalog"], ["arrivals", "arrivals"], ["leaving", "leaving-soon"]]) {
    await app.press("id:stats-pass-" + tab);
    await app.waitFor("id:" + content);
    expect(app.shows("id:discover-page")).toBe(true);
    await app.press("id:stats");
  }
});
