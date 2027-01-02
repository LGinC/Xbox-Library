import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, owned, titleHistory } from "./fixtures/xbox";

const size = { width: 1240, height: 1060 };
const storage = { testLibrary: JSON.stringify({ games: [], lang: "en", settings: { online: false } }) };
const route = "GET https://achievements.xboxlive.com/*";
const title = (id: number) => ({ titleId: id, name: "Race " + id, type: "Game", devices: ["PC"],
  achievement: { currentAchievements: 1, totalAchievements: 2, currentGamerscore: 10, totalGamerscore: 50 } });
const progress = (at: number, points: number) => ({ id: 1, name: "Lap " + points, progressState: "Achieved",
  progression: { timeUnlocked: new Date(at).toISOString() }, rewards: [{ type: "Gamerscore", value: points }] });

test("offline filters use exact title counts and Gamerscore, and goals never need a login", async () => {
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 1000, storage: { testLibrary: JSON.stringify({
    settings: { online: false }, lang: "en", games: [
      { id: "old", name: "Unknown", progress: 99, ach: { cur: 99, total: 0 } },
      { id: "one", name: "Last", ach: { cur: 9, total: 10, gs: 200, gsTotal: 1000 } },
      { id: "two", name: "Pair", ach: { cur: 28, total: 30, gs: 970, gsTotal: 1000 } },
    ],
  }) } });
  await app.press("id:library-tools");
  await app.press("id:tool-hunter");
  await app.waitFor("id:hunter-game-one");
  expect(app.layout("id:hunter-game-one")!.y < app.layout("id:hunter-game-two")!.y).toBe(true);
  await app.press("id:hunter-sort");
  await app.press("Remaining Gamerscore");
  expect(app.layout("id:hunter-game-two")!.y < app.layout("id:hunter-game-one")!.y).toBe(true);
  await app.press("id:hunter-near");
  expect(app.shows("id:hunter-game-old")).toBe(false);
  expect(app.shows("id:hunter-game-two")).toBe(true);
  await app.press("id:hunter-one");
  expect(app.shows("id:hunter-game-two")).toBe(false);
  const box = app.layout("id:hunter-game-one")!;
  expect(box.x >= 0 && box.x + box.width <= 360).toBe(true);
  await app.press("id:hunter-goals");
  await app.type("id:hunter-day", "-10");
  expect(app.enabled("id:hunter-goals-save")).toBe(false);
  await app.clear("id:hunter-day");
  await app.type("id:hunter-day", "25");
  await app.type("id:hunter-month", "500");
  await app.press("id:hunter-goals-save");
  await app.waitFor("— / 500 G");
  expect(JSON.parse(app.storage().testLibrary).settings.hunter).toEqual({ xuid: "", day: 25, month: 500, marks: {} });
  expect(app.requests()).toEqual([]);
});

test("hunter shares secret controls and personal guides with details, and counts only real local unlock dates", async () => {
  const now = new Date(2026, 8, 5, 12).getTime(), yesterday = now - 86400000;
  const app = await open("../App.tsx", { ...size, storage, clock: { time: now }, network: {
    ...auth, ...owned, [titleHistory]: { body: { titles: [
      { ...title(42), achievement: { ...title(42).achievement, totalAchievements: 1 } }, title(43),
    ] } },
    [route]: req => ({ body: { achievements: req.url.includes("titleId=42") ? [
      progress(new Date(now).setHours(0, 0, 0, 0), 10), { id: 2, serviceConfigId: "ABC", name: "Secret route", isSecret: true,
        lockedDescription: "Take the shortcut", rarity: { currentPercentage: 2.5 }, isUnobtainable: true },
    ] : [progress(yesterday, 20), progress(yesterday, 20),
      { id: 2, name: "Next track" }, { id: 3, name: "No timestamp", progressState: "Achieved", rewards: [{ type: "Gamerscore", value: 40 }] },
      { id: 4, name: "Revoked", progressState: "Achieved", isRevoked: true, progression: { timeUnlocked: now } },
      { id: 5, name: "No points", progressState: "Achieved", progression: { timeUnlocked: yesterday } },
      { ...progress(now + 86400000, 60), id: 6 },
    ] } }),
  } });
  const requests = () => app.requests().filter(r => r.url.includes("achievements.xboxlive.com"));
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:game-t:42");
  await app.press("id:details-achievements");
  await app.waitFor("id:achievement-reveal-1");
  expect(app.shows("Secret route")).toBe(false);
  expect(app.shows("Unobtainable")).toBe(true);
  expect(app.texts().join(" ")).toContain("2.5%");
  await app.press("id:achievement-reveal-1");
  await app.waitFor("Take the shortcut");
  await app.press("id:achievement-note-1");
  await app.type("id:hunter-note", "Try on Friday");
  for (const url of ["javascript:alert(1)", "http://example.com/", "https://user@example.org", "https://example.org\\evil",
    "https://example.org:65536/", "https://example.org/" + "界".repeat(680)]) {
    await app.type("id:hunter-link", url);
    expect(app.enabled("id:hunter-note-save")).toBe(false);
    await app.clear("id:hunter-link");
  }
  await app.type("id:hunter-link", "https://example.org/guide?a=1");
  await app.press("id:hunter-note-save");
  const saved = () => JSON.parse(app.storage().testLibrary).settings.hunter;
  await app.waitUntil(() => !!saved()?.marks["42:abc:2"]);
  await app.press("id:achievement-favorite-1");
  await app.waitUntil(() => saved().marks["42:abc:2"].favorite);
  await app.press("id:achievement-pin-1");
  await app.waitUntil(() => saved().marks["42:abc:2"].pinned);
  expect(saved().xuid).toBe("456");
  expect(JSON.stringify(app.storage()).includes("Secret route")).toBe(false);
  await app.press("id:achievements-close");
  expect(app.shows("id:mythic-emblem")).toBe(false);
  expect(app.shows("Achievements  50%")).toBe(true);
  await app.press("id:close");
  await app.press("id:library-tools");
  await app.press("id:tool-hunter");
  await app.waitFor("10 / — G");
  expect(requests().length).toBe(1);
  await app.press("id:hunter-load");
  await app.waitFor("30 / — G");
  expect(requests().length).toBe(2);
  await app.press("id:hunter-details-t:42");
  await app.press("id:details-achievements");
  await app.waitFor("id:achievement-reveal-1");
  expect(app.shows("Secret route") || app.shows("Try on Friday")).toBe(false);
  expect(requests().length).toBe(2);
  await app.press("id:achievements-close");
  await app.press("id:close");
  await app.press("id:hunter-remaining");
  await app.waitFor("Next track");
  expect(app.shows("Secret route") || app.shows("Try on Friday")).toBe(false);
  await app.press("id:hunter-favorites");
  expect(app.shows("Next track")).toBe(false);
  await app.press("id:achievement-reveal-0");
  await app.waitFor("Try on Friday");
  await app.press("id:achievement-link-0");
  expect(app.openedUrls()).toEqual(["https://example.org/guide?a=1"]);
  await app.press("id:hunter-timeline");
  await app.waitFor("No points");
  expect(app.shows("Lap 10") && app.shows("Lap 20")).toBe(true);
  expect(app.shows("Revoked") || app.shows("No timestamp") || app.shows("Lap 60")).toBe(false);
  app.onDialog(d => d.buttons[1]);
  await app.press("id:settings");
  await app.press("id:profiles");
  await app.press("id:new-profile");
  await app.waitFor("id:titles");
  await app.press("id:library-tools");
  await app.press("id:tool-hunter");
  await app.press("id:hunter-saved");
  expect(app.shows("id:achievement-note-0") || app.shows("Try on Friday")).toBe(false);
  expect(saved()).toBe(undefined);
});

test("cancelling a hunter batch discards a late result; failures do not hide successful games", async () => {
  let calls = 0;
  const app = await open("../App.tsx", { ...size, storage, network: {
    ...auth, ...owned, [titleHistory]: { body: { titles: [title(42), title(43)] } },
    [route]: () => ++calls === 2 ? { status: 403 } : { delay: calls === 1 ? 400 : 0, body: { achievements: [{ name: "Track " + calls }] } },
  } });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:library-tools");
  await app.press("id:tool-hunter");
  expect(calls).toBe(0);
  expect(app.texts().join(" ")).toContain("Matching untried games: 2 · Failed requests: 0");
  await app.press("id:hunter-load");
  await app.waitUntil(() => calls === 1);
  await app.press("id:hunter-stop");
  await app.wait(500);
  expect(calls).toBe(1);
  await app.press("id:hunter-load");
  await app.waitFor("id:hunter-retry");
  await app.press("id:hunter-remaining");
  await app.waitFor("Track 3");
  expect(app.texts().join(" ")).toContain("Matching untried games: 0 · Failed requests: 1");
  expect(app.shows("Track 1")).toBe(false);
  await app.press("id:hunter-retry");
  await app.waitFor("Track 4");
  expect(app.shows("Track 3")).toBe(true);
  expect(app.shows("id:hunter-retry")).toBe(false);
  expect(app.texts().join(" ")).toContain("Matching untried games: 0 · Failed requests: 0");
});
