import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";

const now = new Date(2026, 11, 24, 12).getTime();

test("recommendations explain the later list and facts use the library data", async () => {
  const app = await open("../App.tsx", {
    width: 1220, height: 800, clock: { time: now },
    storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: false },
      games: [{ id: "later", name: "Later", source: "manual", acquired: "2024-12-24T12:00:00" }],
      marks: { later: { later: 1 } }, mc: { later: { status: "ok", user: 8.5, userCount: 50 } },
    }) },
  });
  await app.waitFor("It's already on your play-later list. Maybe “later” is today?");
  expect(app.shows("You played 0 games and unlocked 0 achievements.")).toBe(true);
  expect(app.shows(`2 years ago today you bought Later${english["home.unplayed"]}`)).toBe(true);
  await app.press("id:home-fact-next");
  expect(app.shows("50 Metacritic users have rated the games in your library.")).toBe(true);
});

test("backlog estimate follows the configured daily playtime", async () => {
  const games = Array.from({ length: 5 }, (_, i) => ({ id: `game-${i}`, name: `Game ${i}`, source: "manual" }));
  const hltb = Object.fromEntries(games.map(g => [g.id, { status: "ok", plus: 20 }]));
  for (const [daily, date] of [[4, "January 2027"], [1, "April 2027"]] as const) {
    const app = await open("../App.tsx", {
      width: 1220, height: 800, clock: { time: now },
      storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: false, daily }, games, hltb }) },
    });
    await app.waitFor("id:home-fact-next");
    await app.press("id:home-fact-next");
    await app.press("id:home-fact-next");
    expect(app.shows(`At ${daily} h a day, your unplayed games with known lengths would last until ${date}.`)).toBe(true);
  }
});

test("home persists its baseline, goal changes and collapsed state", async () => {
  const data = {
    lang: "en", settings: { online: false, goal: 3 },
    games: ["first", "second"].map(id => ({ id, name: id, source: "manual" })),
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
  await app.press("id:home-next");
  expect(current()).toBe(first);
  await app.press("id:home-tab-goal");
  expect(app.shows("id:home-goal")).toBe(true);
  expect(app.shows("id:home-pick")).toBe(false);
  await app.press("id:home-tab-facts");
  expect(app.shows("id:home-facts")).toBe(true);
  await app.press("id:home-toggle");
  expect(app.shows("id:home-facts")).toBe(false);
});
