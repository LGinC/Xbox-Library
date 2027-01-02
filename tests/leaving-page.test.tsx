import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { catalog } from "./fixtures/xbox";

const start = Date.parse("2027-01-01T12:00:00Z");
const tracked = "9NBFGKQLMV33", finished = "9NFZHXPSB473", owned = "9NQPJ4M6SMDF", publicId = "9P54Q8W3TF4W";
const arrivalsKey = "gamepass.arrivals.US.en-US.v1", leavingKey = "gamepass.leaving.US.en-US.v1";
const arrivals = JSON.stringify({ games: [], partial: false, checkedAt: start });
const leaving = JSON.stringify({ console: [tracked, owned, publicId], pc: [tracked, finished],
  titles: { [tracked]: "Catalog Tracked", [finished]: "Catalog Finished", [owned]: "Catalog Owned", [publicId]: "Public Game" },
  exitDates: {}, plans: {}, detailsFailed: false, checkedAt: start });
const library = JSON.stringify({ lang: "en", settings: { online: true }, games: [
  { id: "tracked", name: "Tracked Game", source: "manual", productId: tracked, gamePass: true, owned: false, minutes: 150 },
  { id: "finished", name: "Finished Game", source: "manual", productId: finished, owned: false },
  { id: "owned", name: "Owned Unplayed", source: "manual", productId: owned, owned: true, minutes: 0 },
], marks: { finished: { status: "finished" } },
mc: { tracked: { status: "ok", meta: 88, genres: [], ts: start }, finished: { status: "ok", genres: [], ts: start },
  owned: { status: "ok", genres: [], ts: start } },
hltb: { tracked: { status: "ok", main: 10, ts: start }, finished: { status: "ok", ts: start }, owned: { status: "ok", ts: start } },
});

test("leaving catalog includes owned, finished and public games with personal time when known", async () => {
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, reducedMotion: true, clock: { time: start },
    storage: { testLibrary: library, [arrivalsKey]: arrivals, [leavingKey]: leaving } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  for (const id of [tracked, finished, owned, publicId]) await app.waitFor("id:leaving-" + id);
  for (const id of [tracked, finished, owned, publicId]) {
    expect(app.shows("id:leaving-playtime-" + id)).toBe(true);
    expect(app.shows("id:leaving-to-finish-" + id)).toBe(true);
    for (const field of ["playtime", "to-finish"]) {
      const box = app.layout("id:leaving-" + field + "-" + id)!;
      expect(box.x >= 0 && box.x + box.width <= 360).toBe(true);
    }
  }
  expect(app.shows("id:leaving-plan-xbox-" + tracked)).toBe(true);
  expect(app.shows("id:leaving-plan-pc-" + tracked)).toBe(true);
  const text = app.texts().join(" ");
  for (const value of ["Tracked Game", "Finished Game", "Owned Unplayed", "Public Game", "MC 88", "MC -",
    "Played 2.5 h", "Estimated time to finish: 7.5 h", "Played 0 h", "Estimated time to finish: 0 h",
    "Played -", "Estimated time to finish: -"]) expect(text).toContain(value);
  expect(app.requests().some(request => /metacritic\.com|howlongtobeat\.com/.test(request.url))).toBe(false);
});

test("an empty library can open a public leaving game's details without adding it", async () => {
  const empty = JSON.stringify({ lang: "en", settings: { online: true }, games: [] });
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: start },
    storage: { testLibrary: empty, [arrivalsKey]: arrivals, [leavingKey]: leaving }, network: {
      [catalog]: { body: { Products: [{ ProductId: publicId, LocalizedProperties: [
        { Language: "en-US", ProductDescription: "Public game description." },
      ] }] } },
      "POST https://emerald.xboxservices.com/xboxcomfd/products*": { body: { productSummaries: [
        { productId: publicId, title: "Public Game", availableOn: ["XboxSeriesX"] },
      ] } },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-leaving");
  await app.waitFor("id:leaving-" + publicId);
  await app.press("id:leaving-" + publicId);
  await app.waitFor("id:catalog-details");
  await app.waitFor("Public game description.");
  for (const id of ["current-store", "details-purchase", "mark-later", "mark-played", "rate-1", "note", "hide"]) {
    expect(app.shows("id:" + id)).toBe(false);
  }
  expect(app.requests().some(request => /metacritic\.com|howlongtobeat\.com|purchase\.mp\.microsoft\.com/.test(request.url))).toBe(false);
  expect(JSON.parse(app.storage().testLibrary).games).toEqual([]);
});
