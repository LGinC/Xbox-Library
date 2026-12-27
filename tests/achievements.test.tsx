import { expect, open, test } from "nsh/test";
import { guideLink } from "../src/services/achievementGuide";
import { auth, owned, titleHistory, token } from "./fixtures/xbox";

const desktop = { width: 1050, height: 760 };
const storage = (games: object[], lang = "en") => ({
  testLibrary: JSON.stringify({ games, lang, settings: { online: false } }),
});
const route = "GET https://achievements.xboxlive.com/*";
const history = { body: { titles: [{
  name: "Race", titleId: 42, type: "Game", devices: ["PC"],
  achievement: { currentAchievements: 1, totalAchievements: 3, currentGamerscore: 10, totalGamerscore: 50 },
}] } };

test("a zero total from an older library never shows a zero denominator, even offline", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: storage([{
    id: "t:42", titleId: "42", name: "Race", progress: 6, ach: { cur: 6, total: 0, gs: 60, gsTotal: 1000 },
  }], "zh-CN") });
  await app.press("id:game-t:42");
  expect(app.shows("已解锁 6 项成就 · 60 / 1000 G")).toBe(true);
  expect(app.accessibility("id:details-achievements")?.name.includes("6 / 0")).toBe(false);
  await app.press("id:details-achievements");
  await app.waitFor("id:achievements-connect");
  expect(app.shows("已解锁 6 项成就 · 60 / 1000 G")).toBe(true);
  expect(app.requests().length).toBe(0);
});

test("missing totals are filled from all achievement pages and shared with the open sheet", async () => {
  const achievements = Array.from({ length: 30 }, (_, i) => ({
    name: "成就 " + i, progressState: i < 6 ? "Achieved" : "NotStarted",
  }));
  let calls = 0;
  const app = await open("../App.tsx", {
    ...desktop, storage: storage([], "zh-CN"),
    network: {
      ...auth, ...owned,
      [titleHistory]: { body: { titles: [{ ...history.body.titles[0], achievement: {
        currentAchievements: 6, currentGamerscore: 60, totalGamerscore: 1000, progressPercentage: 6,
      } }] } },
      [route]: request => {
        calls++;
        return request.url.includes("continuationToken=")
          ? { body: { achievements: achievements.slice(10), pagingInfo: { totalRecords: 30 } } }
          : { body: { achievements: achievements.slice(0, 10), pagingInfo: { continuationToken: "next" } } };
      },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("id:game-t:42");
  expect(calls).toBe(0);
  expect(JSON.parse(app.storage().testLibrary).games.find((g: { id: string }) => g.id === "t:42").ach.total).toBe(null);
  await app.press("id:game-t:42");
  await app.waitFor("已解锁 6 / 30 项成就 · 60 / 1000 G");
  expect(app.shows("成就  20%")).toBe(true);
  await app.press("id:details-achievements");
  await app.waitFor("成就 0");
  expect(app.shows("已解锁 6 / 30 项成就 · 60 / 1000 G")).toBe(true);
  await app.press("id:locked-only");
  await app.waitFor("成就 6");
  expect(app.shows("成就 0")).toBe(false);
  await app.press("id:locked-only");
  await app.waitFor("成就 0");
  await app.press("id:achievements-close");
  expect(app.shows("成就  20%")).toBe(true);
  expect(calls).toBe(2);
});

test("achievement counts take precedence over rounded percentages and only completed games get the emblem", async () => {
  const games = [
    { id: "full", name: "Full", ach: { cur: 8, total: 8, gs: 200, gsTotal: 200 } },
    { id: "part", name: "Part", progress: 100, ach: { cur: 199, total: 200 } },
    { id: "zero", name: "Zero", ach: { cur: 0, total: 8 } },
    { id: "empty", name: "Empty", ach: { cur: 0, total: 0 } },
    { id: "percent", name: "Percent", progress: 40 },
    { id: "manual", name: "Manual", source: "manual" },
  ];
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 740, storage: storage(games, "zh-CN") });
  await app.press("id:game-full");
  expect(app.accessibility("id:mark-played")?.selected).toBe(true);
  expect(app.shows("id:achievement-complete")).toBe(true);
  expect(app.accessibility("id:details-achievements")?.name).toContain("全成就");
  expect(app.shows("已解锁 8 / 8 项成就 · 200 / 200 G")).toBe(true);
  const card = app.layout("id:details-achievements")!;
  expect(card.x >= 0 && card.x + card.width <= 360).toBe(true);
  await app.press("id:details-achievements");
  expect(app.shows("缺少 Xbox 游戏 ID，请从 Xbox 重新同步后查看成就。")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:achievements-close")).toBe(false);
  await app.press("id:close");
  for (const [id, percent] of [["part", "99.5%"], ["zero", "0%"], ["percent", "40%"]]) {
    await app.press("id:game-" + id);
    expect(app.shows("成就  " + percent)).toBe(true);
    expect(app.accessibility("id:achievement-progress")?.role).toBe("progressbar");
    expect(app.shows("id:achievement-complete")).toBe(false);
    await app.press("id:close");
  }
  await app.press("id:game-empty");
  expect(app.shows("id:achievement-complete")).toBe(false);
  await app.press("id:close");
  await app.press("id:game-manual");
  expect(app.shows("id:details-achievements")).toBe(false);
  expect(app.requests().length).toBe(0);
});

test("achievement details load only on click, page using the live ticket and conceal locked secrets", async () => {
  const icon = (id: string) => [{ type: "Icon", url: "https://images-eds-ssl.xboxlive.com/image?url=" + id }];
  const app = await open("../App.tsx", {
    ...desktop, storage: storage([]),
    network: {
      ...auth, ...owned, [titleHistory]: history,
      [route]: request => request.url.includes("continuationToken=") ? { body: { achievements: [
        { name: "Final lap", progressState: "InProgress", lockedDescription: "Finish ten races", description: "Finished ten races",
          mediaAssets: icon("final"), rewards: [{ type: "Gamerscore", value: 25 }] },
        { name: "Spoiler", isSecret: true, progressState: "NotStarted", lockedDescription: "Hidden solution", mediaAssets: icon("spoiler") },
      ], pagingInfo: { totalRecords: 3 } } } : { body: { achievements: [
        { name: "First lap", progressState: "Achieved", description: "Won a race", isSecret: true, mediaAssets: icon("first"),
          progression: { timeUnlocked: "2026-01-13T12:00:00Z" }, rewards: [{ type: "Gamerscore", value: "10" }] },
      ], pagingInfo: { continuationToken: "next+page", totalRecords: 3 } } },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:game-t:42");
  expect(app.shows("Achievements  33.33%")).toBe(true);
  const requests = () => app.requests().filter(r => r.url.includes("achievements.xboxlive.com"));
  expect(requests().length).toBe(0);
  await app.press("id:details-achievements");
  await app.waitFor("First lap");
  expect(app.shows("id:achievement-icon-0")).toBe(true);
  expect(app.shows("id:achievement-icon-1")).toBe(true);
  expect(app.shows("id:achievement-icon-2")).toBe(false);
  expect(app.requests().some(r => r.url.includes("spoiler"))).toBe(false);
  expect(app.shows("Won a race")).toBe(true);
  expect(app.shows("10 G")).toBe(true);
  expect(app.texts().join(" ")).toContain("Jan 13, 2026");
  expect(app.shows("Finish ten races")).toBe(true);
  expect(app.shows("25 G")).toBe(true);
  expect(app.shows("Secret achievement")).toBe(true);
  expect(app.shows("Spoiler") || app.shows("Hidden solution")).toBe(false);
  expect(requests().length).toBe(2);
  expect(requests()[0].url).toContain("/users/xuid(456)/achievements?titleId=42");
  expect(requests()[1].url).toContain("continuationToken=next%2Bpage");
  expect(Object.values(requests()[0].headers)).toContain("XBL3.0 x=live;live-token");
  expect(Object.values(requests()[0].headers)).toContain("en-US");
  expect(app.requests().filter(r => r.url === token.slice(5)).length).toBe(1);
  expect(JSON.stringify(app.storage()).includes("First lap")).toBe(false);
  await app.press("id:achievements-close");
  expect(app.shows("id:details-achievements")).toBe(true);

  let retries = 0;
  const next = await open("../App.tsx", { ...desktop, storage: app.storage(), network: {
    ...auth, [route]: () => ++retries === 1 ? { status: 403 } : { body: { achievements: [] } },
  } });
  await next.press("id:game-t:42");
  await next.press("id:details-achievements");
  await next.waitFor("id:achievements-retry");
  await next.press("id:achievements-retry");
  await next.waitFor("Xbox has no achievement details for this game.");
  expect(next.requests().filter(r => r.body?.includes("grant_type=refresh_token")).length).toBe(1);
  expect(next.requests().some(r => r.url.includes("devicecode"))).toBe(false);
});

const ta = "https://www.trueachievements.com";
const row = (game: string, path: string, name: string) =>
  '<tr><td><a href="/game/test/achievements">' + game + '</a></td><td><a href="' + path + '">' + name + '</a></td></tr>';

test("guide links require a unique matching game and achievement on TrueAchievements", () => {
  const first = row("Race™", "/a123/first-lap-achievement", "<span>First &amp; Last</span>");
  const other = row("Race 2", "/a456/first-lap-achievement", "First &amp; Last");
  expect(guideLink(other + first, "Race", "First & Last")).toBe(ta + "/a123/first-lap-achievement");
  expect(guideLink(first, "Race", "First")).toBe(undefined);
  expect(guideLink(first + row("Race", "/a789/another-achievement", "First &amp; Last"), "Race", "First & Last")).toBe(undefined);
  expect(guideLink(row("Race", "https://example.org/a123/other-achievement", "Other"), "Race", "Other")).toBe(undefined);
});

test("guides resolve English names on demand without disclosing credentials or revealing secrets in the list", async () => {
  const serviceConfigId = "b5dd9daf-0000-0000-0000-000000000000";
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 740, storage: storage([], "zh-CN"),
    network: {
      ...auth, ...owned, [titleHistory]: history,
      [route]: request => {
        if (request.url.endsWith("/" + serviceConfigId + "/1")) return { body: { achievement: { id: "1", name: "First & Last" } } };
        if (request.url.endsWith("/" + serviceConfigId + "/2")) return { body: { achievement: { id: "2", name: "Secret race" } } };
        return { body: { achievements: [
          { id: "1", serviceConfigId, name: "首场胜利", progressState: "Achieved", rewards: [{ type: "Gamerscore", value: "10" }] },
          { id: 2, serviceConfigId, name: "隐藏内容", isSecret: true, progressState: "NotStarted" },
          { id: "3", name: "Last lap", progressState: "InProgress" },
        ] } };
      },
      ["GET " + ta + "/*"]: request => request.url.includes("First")
        ? { body: row("Another game", "/a987/other-achievement", "First &amp; Last") +
            row("Race", "/a123/first-last-achievement", "First &amp; Last") }
        : { status: 403, delay: request.url.includes("Last%20lap") ? 400 : 0 },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:game-t:42");
  await app.press("id:details-achievements");
  await app.waitFor("id:achievement-guide-0");
  const lookups = () => app.requests().filter(r => r.url.startsWith(ta));
  expect(lookups().length).toBe(0);
  expect(app.requests().some(r => r.url.includes(serviceConfigId))).toBe(false);
  expect(app.accessibility("id:achievement-guide-1")?.name).toContain("隐藏成就");
  expect(app.shows("id:achievement-guide-2")).toBe(true);
  const button = app.layout("id:achievement-guide-0")!;
  expect(button.x + button.width <= 360).toBe(true);
  await app.press("id:achievement-guide-0");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()[0]).toBe(ta + "/a123/first-last-achievement");
  expect(lookups()[0].url).toBe(ta + "/xbox-achievements.aspx?startswith=First%20%26%20Last&gamerscore=10");
  const xbox = app.requests().find(r => r.url.endsWith("/" + serviceConfigId + "/1"))!;
  expect(Object.values(xbox.headers)).toContain("en-US");
  await app.press("id:achievement-guide-1");
  await app.waitUntil(() => app.openedUrls().length === 2);
  expect(app.openedUrls()[1]).toBe(ta + "/xbox-achievements.aspx?startswith=Secret%20race#:~:text=Race");
  expect(app.shows("隐藏内容") || app.shows("Secret race")).toBe(false);
  expect(lookups().every(r => !Object.keys(r.headers).some(k => k.toLowerCase() === "authorization"))).toBe(true);
  expect(app.shows("id:achievements-close")).toBe(true);
  await app.press("id:achievement-guide-2");
  await app.waitUntil(() => lookups().length === 3);
  await app.press("id:achievements-close");
  await app.wait(500);
  expect(app.openedUrls().length).toBe(2);
});

test("a signed-out library keeps its progress and does not start device sign-in when opening achievements", async () => {
  const app = await open("../App.tsx", { ...desktop,
    storage: storage([{ id: "t:42", titleId: "42", name: "Race", progress: 100 }]) });
  await app.press("id:game-t:42");
  expect(app.shows("All achievements unlocked")).toBe(true);
  await app.press("id:details-achievements");
  await app.waitFor("Connect to Xbox to view achievement details.");
  expect(app.shows("id:achievements-connect")).toBe(true);
  expect(app.requests().length).toBe(0);
});

test("expired achievement tickets renew once and incomplete results can be retried", async () => {
  let calls = 0;
  const app = await open("../App.tsx", {
    ...desktop, storage: storage([], "zh-CN"),
    network: {
      ...auth, ...owned, [titleHistory]: history,
      [route]: () => {
        if (++calls === 1) return { status: 401 };
        return { body: {
          achievements: [{ name: "终点线", progressState: "Achieved", isRevoked: true,
            progression: { timeUnlocked: "2026-01-13T12:00:00Z" } }],
          pagingInfo: { totalRecords: calls === 2 ? 2 : 1 },
        } };
      },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:game-t:42");
  await app.press("id:details-achievements");
  await app.waitFor("id:achievements-retry");
  expect(app.shows("终点线")).toBe(false);
  await app.press("id:achievements-retry");
  await app.waitFor("终点线");
  expect(app.shows("未解锁")).toBe(true);
  expect(app.texts().join(" ").includes("2026年1月13日")).toBe(false);
  expect(calls).toBe(3);
  expect(app.requests().filter(r => r.body?.includes("grant_type=refresh_token")).length).toBe(1);
  const request = app.requests().find(r => r.url.includes("achievements.xboxlive.com"))!;
  expect(Object.values(request.headers)).toContain("zh-CN");
});

test("a completed older offline library shows the mythic emblem and opens achievement details without signing in", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: storage([{
    id: "t:42", titleId: "42", name: "Firewatch", progress: 100,
    ach: { cur: 10, total: 0, gs: 1000, gsTotal: 1000 },
  }], "zh-CN") });
  await app.press("id:game-t:42");
  expect(app.shows("id:achievement-complete")).toBe(true);
  expect(app.shows("id:mythic-emblem")).toBe(true);
  expect(app.shows("已解锁 10 项成就 · 1000 / 1000 G")).toBe(true);
  await app.press("id:details-achievements");
  await app.waitFor("id:achievements-connect");
  expect(app.shows("已解锁 10 项成就 · 1000 / 1000 G")).toBe(true);
  expect(app.requests().length).toBe(0);
  await app.press("id:achievements-close");
  expect(app.shows("id:achievements-close")).toBe(false);
  expect(app.shows("id:mythic-emblem")).toBe(true);
  expect(app.requests().length).toBe(0);
});

test("incomplete counts or insufficient evidence never show the mythic emblem", async () => {
  const games = [
    { id: "t:43", titleId: "43", name: "Incomplete count", progress: 100,
      ach: { cur: 10, total: 11, gs: 1000, gsTotal: 1000 } },
    { id: "t:44", titleId: "44", name: "Incomplete score", progress: 100,
      ach: { cur: 10, total: 0, gs: 990, gsTotal: 1000 } },
    { id: "t:45", titleId: "45", name: "Unknown score", progress: 100,
      ach: { cur: 10, total: 0, gs: 0, gsTotal: 0 } },
    { id: "t:46", titleId: "46", name: "No unlocked achievements", progress: 100,
      ach: { cur: 0, total: 0, gs: 1000, gsTotal: 1000 } },
  ];
  const app = await open("../App.tsx", { ...desktop, storage: storage(games, "zh-CN") });
  for (const game of games) {
    await app.press("id:game-" + game.id);
    expect(app.shows("id:details-achievements")).toBe(true);
    expect(app.shows("id:achievement-complete")).toBe(false);
    expect(app.shows("id:mythic-emblem")).toBe(false);
    await app.press("id:close");
  }
  expect(app.requests().length).toBe(0);
});

test("a locked zero-point achievement in the fetched list overrides full Gamerscore", async () => {
  const app = await open("../App.tsx", {
    ...desktop, storage: storage([], "zh-CN"),
    network: {
      ...auth, ...owned,
      [titleHistory]: { body: { titles: [{ ...history.body.titles[0], achievement: {
        currentAchievements: 10, currentGamerscore: 1000, totalGamerscore: 1000, progressPercentage: 100,
      } }] } },
      [route]: { body: { achievements: Array.from({ length: 11 }, (_, i) => ({
        name: "成就 " + i, progressState: i < 10 ? "Achieved" : "NotStarted",
        rewards: [{ type: "Gamerscore", value: i < 10 ? 100 : 0 }],
      })) } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("id:game-t:42");
  await app.press("id:game-t:42");
  await app.waitFor("已解锁 10 / 11 项成就 · 1000 / 1000 G");
  expect(app.shows("成就  90.91%")).toBe(true);
  expect(app.shows("id:mythic-emblem")).toBe(false);
});
