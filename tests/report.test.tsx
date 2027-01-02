import { expect, test } from "nsh/test";
import { open } from "./openApp";

const now = Date.now();
const library = JSON.stringify({
  games: [
    { id: "a", name: "A game", source: "manual", owned: true },
    { id: "b", name: "B game", source: "manual", owned: false },
    { id: "c", name: "C game", source: "manual", owned: true, minutes: 600 },
    { id: "d", name: "D game", source: "manual", owned: true },
  ],
  marks: { a: { later: now - 10 * 86400000, rating: 10 }, b: { later: now - 3 * 86400000, rating: 4 }, c: { rating: 8 } },
  mc: {
    a: { status: "ok", user: 7, meta: 80 },
    b: { status: "ok", user: 9, meta: 90 },
    c: { status: "ok", user: 8, meta: 80 },
  },
  hltb: { a: { status: "ok", plus: 10 }, b: { status: "ok", plus: 50 } },
  settings: { online: false, daily: 2 },
});

const options = { width: 1220, height: 800, storage: { testLibrary: library } };

test("backlog lists persist, and reports show personal ratings and play-later analysis", async () => {
  const app = await open("../App.tsx", options);
  await app.press("id:stats");
  expect(app.shows("已拥有但未玩")).toBe(true);
  expect(app.texts().some(text => text.includes("预计完成时间"))).toBe(true);
  await app.press("已拥有但未玩");
  await app.press("“稍后玩”中的未玩游戏");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).statsPrefs.list === "later");
  await app.press("id:report-personal");
  expect(app.shows("稍后玩清单分析")).toBe(true);
  expect(app.shows("未玩 2 款 · 其中 2 款有通关时长数据，共 60 小时")).toBe(true);
  expect(app.shows("综合评分和通关时长，推荐先玩这款")).toBe(true);
  await app.press("id:report-ratings");
  expect(app.shows("我的评分分布")).toBe(true);
  expect(app.shows("我比其他玩家更喜欢")).toBe(true);
  expect(app.shows("其他玩家比我更喜欢")).toBe(true);
  await app.press("id:copy-summary");
  expect((app.clipboard() ?? "").includes("Xbox 游戏库摘要")).toBe(true);
  expect((app.clipboard() ?? "").includes("已拥有但未玩")).toBe(true);
  const reopened = await open("../App.tsx", { ...options, storage: app.storage() });
  await reopened.press("id:stats");
  expect(reopened.shows("“稍后玩”中的未玩游戏")).toBe(true);
});

test("missing scores and playtime are reported", async () => {
  const empty = JSON.stringify({ games: [{ id: "missing", name: "Missing", source: "manual" }], settings: { online: false } });
  const app = await open("../App.tsx", { ...options, storage: { testLibrary: empty } });
  await app.press("id:stats");
  expect(app.texts().some(text => text.includes("缺少游玩时长"))).toBe(true);
  expect(app.texts().some(text => text.includes("缺少用户评分"))).toBe(true);
});

test("statistics controls fit a narrow mobile screen", async () => {
  const width = 320;
  const app = await open("../App.tsx", { ...options, platform: "android", width, height: 720 });
  await app.press("id:stats");
  for (const selector of ["id:copy-summary", "label:拥有情况"]) {
    const box = app.layout(selector);
    expect(!!box && box.width > 0 && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
  }
});
