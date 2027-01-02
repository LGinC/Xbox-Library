import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, owned, catalog, game, productId, titleHistory, userStats } from "./fixtures/xbox";

test("history pages enrich owned games, keep Game Pass separate and preserve minutes when UserStats fails", async () => {
  let fail = false;
  const app = await open("../App.tsx", {
    width: 960, height: 740,
    storage: { testLibrary: '{"settings":{"online":false}}' },
    network: {
      ...auth, ...owned,
      [catalog]: { body: { Products: [{ ...game, AlternateIds: [{ IdType: "XboxTitleId", Value: 21 }] }] } },
      [titleHistory]: request => {
        const zh = Object.values(request.headers).includes("zh-CN");
        return request.url.includes("continuationToken=")
          ? { body: { titles: [
            { titleId: "21", name: "Repeated title", devices: ["PC"] },
            { titleId: "22", name: zh ? "订阅游戏" : "Pass game", devices: ["XboxOne"], gamePass: { isGamePass: true } },
            { titleId: "23", name: "Not a game", type: "App", devices: [] },
          ] } }
          : { body: { continuationToken: "page+2", titles: [
            { titleId: 21, name: "Different title", devices: ["PC"], type: "Game",
              titleHistory: { lastTimePlayed: "2026-10-01T12:00:00Z" },
              achievement: { currentAchievements: 3, totalAchievements: 20, progressPercentage: 15, currentGamerscore: 50, totalGamerscore: 1000 } },
          ] } };
      },
      [userStats]: () => fail ? { status: 403 } : { body: { statlistscollection: [
        { stats: [{ titleid: "21", value: "180.0" }, { titleid: 22, value: 5 }] },
      ] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("订阅游戏");
  const saved = () => JSON.parse(app.storage().testLibrary);
  const first = saved();
  expect(first.games.length).toBe(2);
  expect(first.games[0].id).toBe("p:" + productId);
  expect(first.games[0].minutes).toBe(180);
  expect(first.games[0].progress).toBe(15);
  expect(first.games[0].lastPlayed).toBe("2026-10-01T12:00:00Z");
  expect(first.games[0].ach).toEqual({ cur: 3, total: 20, gs: 50, gsTotal: 1000 });
  expect(first.games[1].owned).toBe(false);
  expect(first.games[1].gamePass).toBe(true);
  expect(first.games[1].minutes).toBe(5);
  expect(first.games[1].subscription).toBe(undefined);
  expect(first.games[1].name).toBe("Pass game");
  expect(app.texts().some(line => line.includes("短时试玩") && line.includes("仅有游玩记录"))).toBe(true);
  expect(app.storage().testLibrary.includes("live-token")).toBe(false);
  const req = app.requests().find(r => r.url.includes("userstats.xboxlive.com"))!;
  expect(Object.values(req.headers)).toContain("XBL3.0 x=live;live-token");
  expect(JSON.parse(req.body!)).toEqual({
    arrangebyfield: "xuid", xuids: ["456"],
    stats: ["21","22"].map(titleid => ({ name: "MinutesPlayed", titleid })),
  });
  await app.press("id:tab-played");
  expect(app.shows("id:game-p:" + productId)).toBe(true);
  expect(app.shows("id:game-t:22")).toBe(false);
  await app.press("id:tab-all");
  await app.press("id:filters");
  await app.press("Game Pass");
  await app.press("id:apply");
  expect(app.shows("id:game-t:22")).toBe(true);
  expect(app.shows("id:game-p:" + productId)).toBe(false);
  fail = true;
  await app.press("id:settings");
  expect(app.texts().some(line => line.startsWith("上次同步 Xbox") && !line.includes("Invalid"))).toBe(true);
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => saved().sync.libAt > first.sync.libAt);
  expect(saved().games.map((g: {minutes: number}) => g.minutes)).toEqual([180, 5]);
  await app.waitUntil(() => app.texts().some(t => t.includes("未能获取游玩时长")));
});

test("UserStats batches distinct played title IDs in groups of 100", async () => {
  const titles = Array.from({ length: 101 }, (_, i) => ({ titleId: i + 1, name: "Title " + i, devices: ["PC"] }));
  const app = await open("./fixtures/AuthRace.tsx", {
    network: { ...auth, ...owned, [titleHistory]: { body: { titles: [...titles, titles[0]] } } },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const batches = app.requests().filter(r => r.url.includes("userstats.xboxlive.com"));
  expect(batches.map(r => JSON.parse(r.body!).stats.length)).toEqual([100, 1]);
});
