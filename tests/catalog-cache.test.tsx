import { expect, open, test } from "nsh/test";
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
  await first.press("id:stats");
  await first.waitFor("id:arrival-" + id);
  await first.waitUntil(() => !!first.storage()[arrivalsKey]);
  expect(requests).toBe(2);

  const second = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: first.storage(), network });
  await second.press("id:stats");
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
    await app.press("id:stats");
    await app.waitFor("id:arrival-" + id);
    await app.waitUntil(() => app.storage()[arrivalsKey] !== raw);
    expect(requests).toBe(2);
    expect(JSON.parse(app.storage()[arrivalsKey]).checkedAt).toBe(start + 5 * day);
  }
});

test("clearing caches while a store lookup is pending prevents late repopulation", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(), [leavingKey]: emptyLeaving(start) }, network: {
      [catalogUrl]: { body: [{ siglId: feed }, { id }] },
      [productUrl]: { delay: 4_000, body: products },
    } });
  app.clock!.pause();
  await app.press("id:stats");
  await app.waitUntil(() => app.requests().some(request => request.url.includes("emerald.xboxservices.com")));
  await app.press("id:settings");
  await app.waitUntil(() => app.enabled("id:clear-cache"));
  app.onDialog(dialog => dialog.buttons[1]);
  await app.press("id:clear-cache");
  await app.waitFor(english["cache.size"].replace("%{size}", "0 B"));
  await app.clock!.runFor(4_001);
  await app.press("id:close");
  await app.waitFor("id:arrival-" + id);
  expect(app.storage()[arrivalsKey]).toBe(undefined);
  expect(app.storage()[leavingKey]).toBe(undefined);
  await app.press("id:library");
  await app.press("id:stats");
  await app.waitUntil(() => app.requests().filter(request => request.url.includes(feed)).length === 4);
});

test("settings counts and clears Game Pass list caches without clearing the library", async () => {
  const leaving = JSON.stringify({ console: [id], pc: [], exitDates: {}, plans: {}, titles: { [id]: "Game" },
    detailsFailed: false, checkedAt: start });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: library(false), [arrivalsKey]: cached, [leavingKey]: leaving } });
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
