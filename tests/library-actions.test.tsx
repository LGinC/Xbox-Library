import { expect, test } from "nsh/test";
import { open } from "./openApp";

test("a failed unhide leaves the saved count available to retry", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: JSON.stringify({
      lang: "en", settings: { online: false }, hidden: { bad: { game: { id: "wrong", name: "Bad" } } },
    }) },
  });
  await app.waitFor("Connect with Xbox");
  await app.press("id:settings");
  await app.press("Show all again  ·  1");
  expect(app.shows("Show all again  ·  1")).toBe(true);
});

const library = JSON.stringify({
  games: ["Halo", "Hades", "Haven", "Ori"].map(name => ({ id: name, name, source: "manual" })),
  hltb: { Halo: { status: "ok", plus: 8 }, Hades: { status: "ok", plus: 10 } },
  settings: { online: false },
});
const desktop = { width: 900, height: 800, storage: { testLibrary: library } };

test("failed saves block profile changes and retry pending inputs in order", async () => {
  let writable = false, exports = 0;
  const saved: string[] = [];
  const app = await open("../App.tsx", { ...desktop, modules: {
    "xbox-native": {
      "Library.backup": () => { exports++; throw new Error("Unexpected stale backup"); },
      "Library.edit": (_action: string, data: { note: string }) => {
        if (!writable) throw new Error("storage.failed");
        saved.push(data.note);
      },
    },
  } });
  await app.press("id:game-Halo");
  await app.type("id:note", "A");
  await app.waitFor("id:retry-save-dialog");
  await app.type("id:note", "B");
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("导出备份");
  await app.press("id:profiles");
  app.onDialog(d => d.buttons[1]);
  await app.press("id:new-profile");
  await app.waitUntil(() => app.dialogs().length === 1 && app.enabled("id:new-profile"));
  expect(exports).toBe(0);
  expect(saved).toEqual([]);
  expect(JSON.parse(app.storage().testLibrary).games[0].name).toBe("Halo");
  writable = true;
  await app.press("id:retry-save-dialog");
  await app.waitUntil(() => !app.shows("id:retry-save-dialog"));
  expect(saved).toEqual(["A", "AB"]);
  await app.press("id:new-profile");
  await app.waitFor("id:titles");
  expect(JSON.parse(app.storage().testLibrary).games).toEqual([]);
});

test("consecutive changes to the same setting keep the latest choice", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    lang: "en", settings: { online: false, rule: true },
  }) } });
  await app.waitFor("Connect with Xbox");
  await app.press("id:settings");
  const label = "Don't count barely played games as “played”";
  await app.press(label);
  expect(JSON.parse(app.storage().testLibrary).settings.rule).toBe(false);
  await app.press(label);
  await app.press("id:close");
  expect(JSON.parse(app.storage().testLibrary).settings.rule).toBe(true);
});

test("clickable headers toggle sort order and custom duration filters accept decimal commas", async () => {
  const app = await open("../App.tsx", desktop);
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.press("id:sort-name");
  expect(saved().sort).toEqual({ key: "name", dir: "asc" });
  await app.press("id:sort-name");
  expect(saved().sort.dir).toBe("desc");
  await app.press("id:sort-hltb");
  expect(saved().sort).toEqual({ key: "hltb", dir: "desc" });
  await app.press("id:filters");
  await app.press("id:limit-maxHours");
  await app.press("自定义");
  await app.clear("id:custom-maxHours");
  await app.type("id:custom-maxHours", "8,5");
  await app.press("id:apply");
  expect(saved().filters.maxHours).toBe("8.5");
  expect(app.shows("id:game-Halo")).toBe(true);
  expect(app.shows("id:game-Hades")).toBe(false);
});

test("custom played thresholds save fractions and reject progress above 100 percent", async () => {
  const app = await open("../App.tsx", desktop);
  const saved = () => JSON.parse(app.storage().testLibrary).settings;
  await app.press("id:settings");
  await app.press("id:limit-minPct");
  await app.press("自定义");
  await app.clear("id:custom-minPct");
  await app.type("id:custom-minPct", "101");
  expect(app.shows("请输入非负数，成就比例不能超过 100%。")).toBe(true);
  expect(saved().minPct === 101).toBe(false);
  await app.clear("id:custom-minPct");
  await app.type("id:custom-minPct", "2.5");
  await app.waitUntil(() => saved().minPct === 2.5);
});

test("random picks use the current search and finish on a playable result", async () => {
  const app = await open("../App.tsx", desktop);
  await app.type("id:search", "ha");
  await app.press("id:library-tools");
  await app.press("id:dice");
  expect(app.texts().some(s => s.includes("候选游戏 3 款") && s.includes("已应用筛选条件"))).toBe(true);
  await app.waitFor("id:next");
  await app.press("id:next");
  await app.waitFor("id:next");
  await app.press("id:close");
  expect(app.requests().length).toBe(0);
});

test("reduced motion skips the random draw animation", async () => {
  const app = await open("../App.tsx", { ...desktop, reducedMotion: true, clock: {} });
  app.clock!.pause();
  await app.press("id:library-tools");
  await app.press("id:dice");
  expect(app.shows("id:next")).toBe(true);
  expect(app.shows("正在抽取游戏…")).toBe(false);
});

test("the picker remains available through the keyboard shortcut", async () => {
  const app = await open("../App.tsx", { ...desktop, reducedMotion: true });
  await app.keyboard.press("r");
  await app.waitFor("id:next");
});
