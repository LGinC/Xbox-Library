import { expect, open, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { anniversaries, challengeDone, dailyPick, monthKey, pickReason, quickFacts } from "../src/components/Home";
import type { Game } from "../src/core/state";

const now = new Date(2026, 11, 24, 12);
const make = (id: string, extra: Partial<Game> & { owned?: boolean } = {}): Game => ({
  id, name: id, title: id, played: false, sus: false, ...extra,
});

test("daily suggestion prefers scored unplayed games and repeats the same draw", () => {
  const all = [
    make("unrated"),
    make("low", { score: { status: "ok", user: 7.4 } }),
    make("candidate", { score: { status: "ok", user: 8.2 } }),
    make("old-favourite", { played: true, lastPlayed: "2026-01-01", mark: { rating: 9 } }),
  ];
  expect(dailyPick(all, now)?.game.id).toBe("candidate");
  expect(dailyPick(all, now)?.replay).toBe(false);
  expect(dailyPick(all, now, 2)?.game.id).toBe(dailyPick(all, now, 2)?.game.id);
});

test("daily suggestions vary across days and cycle through alternatives without repeats", () => {
  for (const count of [1, 2, 3, 10]) {
    const all = Array.from({ length: count }, (_, i) => make(`game-${i}`, { score: { status: "ok", user: 8.5 } }));
    const alternatives = Array.from({ length: count }, (_, i) => dailyPick(all, now, i)!.game.id);
    expect(new Set(alternatives).size).toBe(count);
    expect(dailyPick(all, now, count)?.game.id).toBe(alternatives[0]);
    let previous = "";
    for (let day = 1; day <= 62; day++) {
      const current = dailyPick(all, new Date(2026, 10, day, 12))!.game.id;
      if (count > 1 && previous) expect(current === previous).toBe(false);
      previous = current;
    }
  }
});

test("replay suggestions need a high rating and must not be recent", () => {
  const recent = make("recent", { played: true, lastPlayed: "2026-12-01", mark: { rating: 10 } });
  const older = make("older", { played: true, lastPlayed: "2026-01-01", mark: { rating: 8 } });
  const notGood = make("not-good", { played: true, lastPlayed: "2026-01-01", score: { status: "ok", user: 8.2 } });
  expect(dailyPick([recent, notGood], now)).toBe(null);
  expect(dailyPick([recent, older, notGood], now)?.game.id).toBe("older");
  expect(dailyPick([older], now)?.replay).toBe(true);
});

test("anniversaries are ordered oldest first, capped at three and omit this year", () => {
  const all = [
    make("one", { acquired: "2025-12-24T12:00:00" }),
    make("six", { acquired: "2020-12-24T12:00:00" }),
    make("four", { acquired: "2022-12-24T12:00:00" }),
    make("two", { acquired: "2024-12-24T12:00:00" }),
    make("today", { acquired: "2026-12-24T12:00:00" }),
    make("other", { acquired: "2022-12-23T12:00:00" }),
  ];
  expect(anniversaries(all, now).map(x => [x.game.id, x.years])).toEqual([["six", 6], ["four", 4], ["two", 2]]);
  expect(monthKey(now)).toBe("2026-12");
});

test("monthly progress counts only games played after the baseline", () => {
  const all = [make("already", { played: true }), make("new", { played: true }), make("untouched")];
  expect(challengeDone(all, { month: "2026-12", base: ["already"] }).map(g => g.id)).toEqual(["new"]);
  expect(challengeDone(all, { month: "2026-12", base: ["already", "new"] })).toEqual([]);
});

test("recommendations explain the later list and facts use the library data", () => {
  setLocale("en");
  const game = make("Later", { mark: { later: 1 }, score: { status: "ok", user: 8.5, userCount: 50 } });
  expect(pickReason(game, false, now).includes("play-later")).toBe(true);
  expect(quickFacts([game], now)[0]).toBe("You played 0 games and unlocked 0 achievements.");
  expect(quickFacts([game], now).length > 1).toBe(true);
  setLocale(null);
});

test("backlog estimate follows the configured daily playtime", () => {
  setLocale("en");
  const all = Array.from({ length: 5 }, (_, i) => make(`game-${i}`, { hours: 20 }));
  expect(quickFacts(all, now, 4).some(text => text.includes("4") && text.includes("January 2027"))).toBe(true);
  expect(quickFacts(all, now, 1).some(text => text.includes("1") && text.includes("April 2027"))).toBe(true);
  setLocale(null);
});

test("home persists its baseline, goal changes and collapsed state", async () => {
  const data = {
    lang: "en", settings: { online: false, goal: 3 },
    games: [make("first"), make("second")].map(g => ({ id: g.id, name: g.name, source: "manual" })),
    marks: { first: { played: 1 } },
    mc: { second: { status: "ok", user: 8.5, userCount: 50 } },
  };
  const options = { width: 1220, height: 800, storage: { testLibrary: JSON.stringify(data) } };
  const app = await open("../App.tsx", options);
  await app.waitUntil(() => !!JSON.parse(app.storage().testLibrary).home?.challenge);
  const challenge = JSON.parse(app.storage().testLibrary).home.challenge;
  expect(challenge.base).toEqual(["first"]);
  expect(app.shows("0 / 3")).toBe(true);
  await app.press("id:home-goal-plus");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.goal === 4);
  await app.press("id:game-second");
  await app.press("id:mark-played");
  await app.press("id:close");
  await app.waitUntil(() => app.shows("1 / 4"));
  await app.press("id:home-toggle");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).home.collapsed === true);
  const reopened = await open("../App.tsx", { ...options, storage: app.storage() });
  expect(reopened.shows("id:home-goal")).toBe(false);
  await reopened.press("id:home-toggle");
  expect(reopened.shows("1 / 4")).toBe(true);
});


test("the monthly goal rolls over at midnight and after resuming", async () => {
  const app = await open("../App.tsx", {
    width: 1220, height: 800, reducedMotion: true, clock: { time: new Date(2026, 11, 31, 23, 59, 58).getTime() },
    storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: false }, games: [{ id: "a", name: "Halo", minutes: 180 }],
      home: { challenge: { month: "2026-12", base: [] } },
    }) },
  });
  app.clock!.pause();
  await app.waitFor("December goal");
  expect(app.shows("1 / 3")).toBe(true);
  await app.clock!.fastForward(3000);
  expect(app.shows("January goal")).toBe(true);
  expect(app.shows("0 / 3")).toBe(true);
  await app.setLifecycle("background");
  app.clock!.setSystemTime(new Date(2027, 1, 1, 12).getTime());
  await app.setLifecycle("active");
  expect(app.shows("February goal")).toBe(true);
});

test("small desktop keeps the list visible and offers an offline suggestion", async () => {
  const library = JSON.stringify({
    settings: { online: false },
    games: [{ id: "m:offline", name: "Offline", source: "manual" }],
  });
  const app = await open("../App.tsx", { width: 940, height: 680, storage: { testLibrary: library } });
  await app.waitFor("id:home-next");
  expect(app.shows("id:game-m:offline")).toBe(true);
  expect((app.layout("id:home-pick")?.height ?? 0) <= 160).toBe(true);
  expect((app.layout("id:games")?.height ?? 0) > 80).toBe(true);
  await app.press("id:home-next");
  expect(app.requests().length).toBe(0);
});

test("mobile home opens one card at a time and keeps the game list usable", async () => {
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 740,
    storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: false },
      games: ["One", "Two", "Three"].map(name => ({ id: name, name, source: "manual" })),
    }) },
  });
  expect(app.shows("id:home-pick")).toBe(false);
  await app.press("id:home-toggle");
  expect(app.shows("id:home-pick")).toBe(true);
  expect((app.layout("id:games")?.height ?? 0) > 80).toBe(true);
  const current = () => ["One", "Two", "Three"].find(name => app.shows(`id:home-pick >> text:${name}`));
  const first = current();
  await app.press("id:home-next");
  const second = current();
  await app.press("id:home-next");
  const third = current();
  expect(new Set([first, second, third]).size).toBe(3);
  await app.press("id:home-tab-goal");
  expect(app.shows("id:home-goal")).toBe(true);
  expect(app.shows("id:home-pick")).toBe(false);
  await app.press("id:home-tab-facts");
  expect(app.shows("id:home-facts")).toBe(true);
  await app.press("id:home-toggle");
  expect(app.shows("id:home-facts")).toBe(false);
});
