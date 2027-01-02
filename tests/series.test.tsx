import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import type { Game } from "../src/core/state";
import { collectionAdditions, release, seriesCatalog, seriesReport, suggestions } from "../src/services/series";
import { calendarDay } from "../src/services/pass-value";

const base = "9NNX1VVR3KNQ", deluxe = "9P1HX37NMJLT", sequel = "9MTLKM2DJMZ2";
const game = (id: string, title: string, extra: Partial<Game> = {}): Game => ({
  id, title, name: title, source: "xbox", played: false, sus: false, completed: false, ...extra,
});

test("series count permanent licences and lifetime counters once, separating story and achievements", () => {
  const progress = { minutes: 80, ach: { cur: 8, total: 8, gs: 100, gsTotal: 100 }, completed: true };
  const catalog = seriesCatalog([
    game("base", "Orbit", { productId: base, releaseDate: "2018-02-01T00:00:00Z", ...progress }),
    game("deluxe", "Orbit Deluxe Edition", { productId: deluxe, baseProductIds: [base], ...progress, owned: true }),
    game("manual", "Orbit II", { source: "manual", owned: true, mark: { status: "finished" } }),
    game("pass", "Orbit III", { subscription: "GamePass", owned: true, mark: { status: "playing" }, minutes: 10 }),
  ], { [sequel]: { title: "Orbit IV", regions: {} } });
  const series = { name: "Orbit", story: false, works: [
    { title: "Orbit II" }, { title: "Orbit III", date: "2020" }, { title: "Orbit" }, { title: "Orbit IV", date: "2022" },
    { title: "Another edition", link: "p:" + deluxe },
  ] };
  const report = seriesReport(series, catalog);
  expect([report.owned, report.count, report.finished, report.minutes, report.earned]).toEqual([1, 4, 1, 90, 8]);
  expect(report.next?.work.title).toBe("Orbit III");
  expect(report.rows.map(r => r.index)).toEqual([2, 4, 1, 3, 0]);
  expect(report.rows[3].entry?.wish).toBe(sequel);
  expect(seriesReport({ ...series, story: true }, catalog).rows[0].work.title).toBe("Orbit II");
  expect(release("2026-02-29")).toBe(undefined);
  expect(release("2028-02-29")).toBe("2028-02-29");
});

test("series use local dates for release timestamps and preserve calendar dates", () => {
  const timestamp = "2021-11-09T23:55:00Z";
  const catalog = seriesCatalog([game("instant", "Instant", { releaseDate: timestamp }),
    game("offset", "Offset", { releaseDate: "2021-11-09T18:55:00-05:00" }),
    game("day", "Day", { releaseDate: "2021-11-09" }),
    game("invalid", "Invalid", { releaseDate: "2021-02-30T23:55:00Z" }),
    game("no-zone", "No Zone", { releaseDate: "2021-11-09T23:55:00" })], {});
  expect(catalog.resolve({ title: "Instant" })?.date).toBe(calendarDay(new Date(timestamp).getTime()));
  expect(catalog.resolve({ title: "Offset" })?.date).toBe(calendarDay(new Date(timestamp).getTime()));
  expect(catalog.resolve({ title: "Day" })?.date).toBe("2021-11-09");
  expect(catalog.resolve({ title: "Invalid" })?.date).toBe(undefined);
  expect(catalog.resolve({ title: "No Zone" })?.date).toBe(undefined);
});

test("the series list scrolls through local dates and appends more rows", async () => {
  const timestamp = "2021-11-09T23:55:00Z";
  const works = Array.from({ length: 20 }, (_, i) => ({
    title: `Orbit ${i + 1}` + (i % 3 === 0 ? " with a longer title that wraps on a narrow screen" : ""),
    link: `g:game-${i}`,
  }));
  const games = works.map((work, i) => ({ id: `game-${i}`, name: work.title, source: "xbox", releaseDate: timestamp }));
  const app = await open("../App.tsx", { platform: "windows", width: 520, height: 700, fontScale: 1.2, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "en", games, settings: { online: false,
      series: [{ name: "Orbit Saga", story: false, works }] } }) } });
  await app.waitFor("id:library-tools");
  await app.press("id:library-tools");
  await app.waitFor("id:tool-series");
  await app.press("id:tool-series");
  await app.waitFor("id:series-panel");
  const inViewport = (selector: string) => {
    const row = app.layout(selector), page = app.layout("id:library-tool-page"), back = app.layout("id:library-tool-back");
    return !!row && !!page && !!back && !row.hidden && row.y >= back.y + back.height &&
      row.y + row.height <= page.y + page.height;
  };
  const visible = () => works.map((_, i) => i).filter(i => inViewport("id:series-row-" + i));
  const scrollUntil = async (condition: () => boolean, direction: number) => {
    for (let i = 0; i < 16 && !condition(); i++) await app.wheel("id:library-tool-page", { y: direction * 350 });
    expect(condition()).toBe(true);
  };
  const check = () => {
    const rows = visible();
    expect(rows.length > 0).toBe(true);
    for (const i of rows) {
      const text = app.texts("id:series-row-" + i).join(" ");
      expect(text).toContain(works[i].title);
      expect(text).toContain(calendarDay(new Date(timestamp).getTime()));
    }
    return rows;
  };
  await scrollUntil(() => visible().length > 0, 1);
  const first = check()[0];
  await scrollUntil(() => visible().some(i => i > first), 1);
  check();
  await scrollUntil(() => inViewport("text:" + english["activity.more"]), 1);
  const anchor = visible()[0], before = app.layout("id:series-row-" + anchor)!.y;
  await app.press("text:" + english["activity.more"]);
  await app.waitUntil(() => !!app.layout("id:series-row-12"));
  expect(Math.abs(app.layout("id:series-row-" + anchor)!.y - before) < 2).toBe(true);
  await scrollUntil(() => visible().some(i => i >= 12), 1);
  check();
  await scrollUntil(() => visible().some(i => i <= first), -1);
  check();
});

test("an indirect edition chain never passes ownership to a different game in either input order", () => {
  const games = [game("base", "Orbit", { productId: base }),
    game("deluxe", "Orbit Deluxe", { productId: deluxe, baseProductIds: [base] }),
    game("pack", "Orbit Pack", { productId: sequel, baseProductIds: [deluxe], owned: true })];
  for (const order of [games, [...games].reverse()]) {
    const catalog = seriesCatalog(order, {});
    expect(catalog.resolve({ title: "Orbit" })?.owned).toBe(false);
    expect(catalog.resolve({ title: "Pack", link: "p:" + sequel })?.owned).toBe(true);
    expect(catalog.resolve({ title: "Deluxe", link: "p:" + deluxe })?.owned).toBe(false);
  }
});

test("the first edition in the selected order represents the game for recommendations", () => {
  const catalog = seriesCatalog([game("base", "Orbit", { productId: base, owned: true }),
    game("deluxe", "Orbit Deluxe", { productId: deluxe, baseProductIds: [base] })], {});
  const works = [{ title: "Deluxe", date: "2025", link: "p:" + deluxe }, { title: "Original", date: "2020", link: "p:" + base }];
  for (const story of [false, true]) {
    const report = seriesReport({ name: "Orbit", story, works }, catalog);
    expect(report.next?.work.title).toBe(story ? "Deluxe" : "Original");
    expect(report.rows.map(row => row.duplicate)).toEqual([false, true]);
    expect(report.owned).toBe(1);
  }
});

test("IGDB additions keep distinct reboots unless either side lacks a year", () => {
  const saved = [{ title: "Orbit", date: "1999" }, { title: "Orbit", date: "2000" }, { title: "Orbit II" }];
  const reboot = { title: "Orbit", date: "2010-03-01" };
  expect(collectionAdditions(saved, [{ title: "ORBIT", date: "1999-02-01" }, { title: "Orbit", date: null },
    { title: "Orbit II", date: "2003" }, reboot])).toEqual([reboot]);
});

test("a prefix is a suggestion only; ambiguous, archived, mismatched and explicitly unlinked entries stay missing", () => {
  const catalog = seriesCatalog([game("a", "Orbit", { productId: base, owned: true }), game("b", "Orbit", { year: 1990 }),
    game("c", "Orbit II", { year: 2020 }), game("d", "Orbit: Dawn")],
    { [sequel]: { title: "Orbit III", regions: {}, archived: true } });
  for (const work of [{ title: "Orbit" }, { title: "Orbit III" }, { title: "Orbit II", date: "1998" },
    { title: "Orbit II", link: "none" }, { title: "Orbit II", link: "p:" + deluxe }, { title: "Orbit: Daw" }]) {
    expect(catalog.resolve(work)).toBe(undefined);
  }
  expect(catalog.resolve({ title: "Different name", link: "p:" + base })?.owned).toBe(true);
  expect(suggestions(catalog.entries)).toEqual([]);
});

test("phone: review a local series, edit story order and persist a correction without a network connection", async () => {
  const app = await open("../App.tsx", { width: 360, height: 800, platform: "android", reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: false },
      games: [{ id: "one", name: "Orbit", source: "xbox", owned: true, productId: base }],
      wishlist: { [sequel]: { title: "Orbit II", regions: {} } } }) } });
  const saved = () => JSON.parse(app.storage().testLibrary).settings.series;
  await app.press("id:library-tools");
  await app.press("id:tool-series");
  await app.waitFor("id:series-suggest-0");
  expect(app.shows("id:series-row-0")).toBe(false);
  await app.press("id:series-suggest-0");
  await app.waitFor("id:series-details-0");
  expect(app.texts().join(" ")).toContain("1 / 2");
  await app.press("id:series-story");
  await app.waitFor("id:series-down-0");
  await app.press("id:series-down-0");
  await app.waitFor("id:series-details-1");
  expect(saved()[0].works[0].link).toBe("p:" + sequel);
  await app.press("id:series-edit-1");
  await app.waitFor("id:series-unlink");
  await app.press("id:series-unlink");
  await app.press("id:series-save");
  await app.waitUntil(() => saved()[0].works[1].link === "none");
  await app.waitUntil(() => !app.shows("id:series-save"));
  expect(app.shows("id:series-details-1")).toBe(false);
  expect(app.texts().join(" ")).toContain("0 / 2");
  await app.press("id:series-add");
  await app.waitFor("id:series-title");
  await app.type("id:series-title", "Orbit III");
  await app.type("id:series-date", "2025-02-29");
  expect(app.enabled("id:series-save")).toBe(false);
  await app.clear("id:series-date");
  await app.type("id:series-date", "2028");
  await app.press("id:series-save");
  await app.waitUntil(() => saved()[0].works[2]?.date === "2028");
  expect(saved()[0].story).toBe(true);
  const panel = app.layout("id:series-panel")!;
  expect(panel.x >= 0 && panel.x + panel.width <= 361).toBe(true);
  expect(app.requests()).toEqual([]);
});

test("moving a chapter keeps the expanded story list visible", async () => {
  const works = Array.from({ length: 13 }, (_, i) => ({ title: "Orbit " + (i + 1) }));
  const app = await open("../App.tsx", { width: 1200, height: 850, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: false,
      series: [{ name: "Orbit", story: true, works }] } }) } });
  await app.press("id:library-tools");
  await app.press("id:tool-series");
  await app.waitFor("id:series-row-11");
  await app.press(english["activity.more"]);
  await app.waitFor("id:series-up-12");
  await app.press("id:series-up-12");
  await app.waitFor("12. Orbit 13");
  expect(app.shows("13. Orbit 12")).toBe(true);
});

test("creating a series continues into adding a locally suggested work", async () => {
  const app = await open("../App.tsx", { width: 1200, height: 850, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: false },
      games: [{ id: "one", name: "Orbit", source: "manual" }] }) } });
  await app.press("id:library-tools");
  await app.press("id:tool-series");
  await app.type("id:series-name", "Orbit series");
  await app.press("id:series-create");
  await app.waitFor("id:series-title");
  await app.type("id:series-title", "Orbit");
  await app.waitFor("id:series-bind-0");
  await app.press("id:series-bind-0");
  await app.press("id:series-save");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.series?.[0]?.works.length === 1);
  expect(JSON.parse(app.storage().testLibrary).settings.series[0].works[0]).toEqual({ title: "Orbit", link: "g:one" });
  expect(app.requests()).toEqual([]);
});

test("Store results require an explicit edition choice and never create a licence", async () => {
  const endpoint = "GET https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest*";
  const app = await open("../App.tsx", { width: 1200, height: 850, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: true, markets: ["US"],
      series: [{ name: "Orbit", story: false, works: [{ title: "Orbit II" }] }] } }) },
    network: { [endpoint]: { body: { Results: [{ Products: [{ ProductId: sequel, Title: "Orbit II Deluxe", Type: "Game" }] }] } } } });
  const saved = () => JSON.parse(app.storage().testLibrary).settings.series[0].works[0];
  await app.press("id:library-tools");
  await app.press("id:tool-series");
  await app.waitFor("id:series-find-0");
  expect(app.requests().some(r => r.url.includes("autosuggest"))).toBe(false);
  await app.press("id:series-find-0");
  await app.waitFor("id:series-preview-" + sequel);
  expect(saved().link).toBe(undefined);
  await app.press("id:series-link-" + sequel);
  await app.waitFor("id:series-save");
  await app.press("id:series-save");
  await app.waitFor("id:series-store-0");
  expect(saved()).toEqual({ title: "Orbit II", link: "p:" + sequel });
  expect(app.texts().join(" ")).toContain("0 / 1");
  expect(app.shows("id:series-details-0")).toBe(false);
});
