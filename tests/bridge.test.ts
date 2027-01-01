import { monthStart } from "../src/services/calendar";
import { calendarDay } from "../src/services/pass-value";
import { beforeEach, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { availableLocales, t } from "nsh/i18n";
import { Library } from "xbox-native";
import { subscribe, state, positions, index, games, query, results, stats } from "../src/core/state";
import { csvLabels } from "../src/services/labels";
import type { Summary } from "../src/services/report";
import { edit, preference } from "../src/core/edits";
import { settingsDraft } from "../src/pages/Panels";

beforeEach(async () => { await Storage.setItem("test.redb", "memory"); });

const backup = JSON.stringify({ app: "xbox-metacritic", format: 1, data: {
  games: [
    { id: "a", name: "Track", source: "manual", devices: ["PC", "Win32"], localized: { "zh-CN": { name: "游戏" } } },
    { id: "b", name: "Road", source: "xbox", owned: false, minutes: 120, ach: { cur: 2, total: 9 } },
    { id: "c", name: "Other", source: "manual", progress: 20 },
  ],
  mc: { a: { status: "ok", title: "Game", user: 8.5, meta: 80, genres: ["Action"], year: 2008 } },
  hltb: { a: { status: "ok", plus: 7.5 } },
  marks: { a: { later: 1, note: 'He said "yes", twice' }, c: { unplayed: 1 } },
  settings: { online: false }, lang: "zh-CN",
} });

test("the bridge derives filters, recommendations and the report from the same saved revision", async () => {
  await Library.restore(backup);
  const current = await Library.observe();
  const snapshot = current()!;
  expect(snapshot.count({ device: "PC", genre: "Action", minUser: "8", maxHours: "10" }, "游戏")).toBe(1);
  expect(snapshot.pick("", 0, true)).toBe(0);
  expect(snapshot.pick("", 0, false)).toBe(2);
  const stats = snapshot.summary(false, monthStart) as Summary;
  expect([stats.backlog, stats.known, stats.hours, stats.unlocked, stats.minutes]).toEqual([2, 1, 7.5, 2, 120]);
  expect(stats.devices.PC).toBe(1);
  expect(stats.ratings[0].meta).toBe(8);
  await Library.preference("statsScope", "owned");
  const next = current()!;
  expect((next.summary(true, monthStart) as Summary).count).toBe(2);
  expect((snapshot.summary(true, monthStart) as Summary).count).toBe(3);
});

test("only native intents can change the saved state and failed edits leave it intact", async () => {
  await Library.restore(backup);
  const current = await Library.observe();
  const first = current()!;
  const detached = first.view() as { games: { name: string }[] };
  detached.games[0].name = "Wrong title";
  for (const invalid of [
    () => Library.preference("games", []),
    () => Library.edit("lengths", { id: "a", values: { main: "-1" } }),
    () => Library.restore('{"app":"xbox-metacritic","data":{"games":[{}]}}'),
  ]) {
    let rejected = false;
    try { await invalid(); } catch { rejected = true; }
    expect(rejected).toBe(true);
  }
  const saved = JSON.parse(await Library.backup()).data;
  expect(saved.games[0].name).toBe("Track");
  expect(saved.hltb.a.plus).toBe(7.5);
  await Library.edit("toggle", { id: "a", key: "played" });
  await Library.preference("view", "later");
  expect(current()!.count({}, "")).toBe(0);
  expect((first.summary(false, monthStart) as Summary).later).toBe(1);
});

test("name sorting uses the translated title and changing a view keeps the library filter", async () => {
  await Library.restore(backup);
  const current = await Library.observe();
  await Library.preference("sort", { key: "name", dir: "asc" });
  const compared = new Set<string>();
  const order = () => current()!.list("", (a, b) => {
    compared.add(a);
    compared.add(b);
    return a === b ? 0 : a < b ? -1 : 1;
  });
  expect(order()).toEqual([2, 1, 0]);
  expect(compared.has("游戏")).toBe(true);
  await Library.preference("view", "later");
  await Library.preference("view", "stats");
  expect(order()).toEqual([0]);
  await Library.edit("add", { text: "Hades", append: true, online: false });
  expect(order()).toEqual([3, 2, 1, 0]);
});

test("single-game edits preserve other game references and update filtered sorting", async () => {
  await Library.restore(backup);
  await Library.preference("sort", { key: "mine_rating", dir: "desc" });
  await Library.preference("view", "later");
  query.set("");
  await subscribe();
  const first = index();
  const before = games();
  expect(positions()).toEqual([0]);
  expect([stats().later, stats().minutes, results().scores, results().minutes]).toEqual([1, 120, 1, 0]);

  await Library.edit("toggle", { id: "b", key: "later" });
  const toggled = games();
  expect(toggled[0] === before[0]).toBe(true);
  expect(toggled[1] === before[1]).toBe(false);
  expect(toggled[2] === before[2]).toBe(true);
  expect(!!toggled[1].mark?.later).toBe(true);
  expect(before[1].mark?.later).toBe(undefined);
  expect(positions()).toEqual([0, 1]);
  expect((first.summary(false, monthStart) as Summary).later).toBe(1);
  expect([stats().later, results().later, results().minutes]).toEqual([2, 2, 120]);

  await Library.edit("rate", { id: "b", rating: 9 });
  const rated = games();
  expect(rated[0] === toggled[0]).toBe(true);
  expect(rated[1] === toggled[1]).toBe(false);
  expect(rated[2] === toggled[2]).toBe(true);
  expect(rated[1].mark?.rating).toBe(9);
  expect(toggled[1].mark?.rating).toBe(undefined);
  expect(positions()).toEqual([1, 0]);

  const order = positions();
  await Library.edit("note", { id: "c", note: "first" });
  await Library.edit("note", { id: "b", note: "second" });
  const latest = games();
  expect(latest[0] === rated[0]).toBe(true);
  expect(positions() === order).toBe(true);
  expect(latest[1].mark?.note).toBe("second");
  expect(latest[2].mark?.note).toBe("first");
  expect(rated[1].mark?.note).toBe(undefined);
  expect(positions()).toEqual([1, 0]);
  expect((first.summary(false, monthStart) as Summary).later).toBe(1);
  await Library.edit("tags", { id: "a", tags: ["z", "a"] });
  await Library.edit("tags", { id: "b", tags: ["a"] });
  expect(index().tags()).toEqual(["a", "z"]);
  await Library.edit("tags", { id: "a", tags: [] });
  expect(index().tags()).toEqual(["a"]);
});

test("a second toggle uses the pending choice before the first write can run", async () => {
  await Library.restore(backup);
  await subscribe();
  const { setting, setPref } = settingsDraft();
  const first = setPref("rule", !setting("rule"));
  expect(setting("rule")).toBe(false);
  expect(state().settings.rule).toBe(true);
  const second = setPref("rule", !setting("rule"));
  expect(setting("rule")).toBe(true);
  await Promise.all([first, second]);
  expect(state().settings.rule).toBe(true);
  await setPref("minPct", 101);
  expect(setting("minPct")).toBe(state().settings.minPct);
});

test("a preference following queued edits observes the latest saved note", async () => {
  await Library.restore(backup);
  const writes = ["a", "ab", "abc"].map(note => edit("note", { id: "a", note }));
  await preference("view", "stats");
  const saved = JSON.parse(await Library.backup()).data;
  await Promise.all(writes);
  expect(saved.marks.a.note).toBe("abc");
  expect(saved.view).toBe("stats");
});

test("rapid notes and preference changes save the last input in order", async () => {
  await Library.restore(backup);
  await subscribe();
  const before = games();
  await Promise.all([
    edit("note", { id: "a", note: "try" }),
    preference("layout", "grid"),
    edit("note", { id: "a", note: "try b" }),
    edit("rate", { id: "a", rating: 9 }),
    preference("layout", "list"),
    edit("note", { id: "a", note: "try bow" }),
  ]);
  expect(games()[1] === before[1]).toBe(true);
  expect(games()[0].mark?.note).toBe("try bow");
  const saved = JSON.parse(await Library.backup()).data;
  expect(saved.marks.a).toEqual({ later: 1, rating: 9, note: "try bow" });
  expect(saved.layout).toBe("list");
});

test("the CSV uses the visible ordering and translated labels, with formula-safe notes", async () => {
  await Library.restore(backup);
  await Library.preference("view", "later");
  await subscribe();
  const csv = () => index().csv(positions(), csvLabels(), calendarDay);
  expect(csv().startsWith('\uFEFF"游戏名称","Metacritic 名称"')).toBe(true);
  expect(csv().includes('"游戏","Game","8.5"')).toBe(true);
  expect(csv().includes('"动作"')).toBe(true);
  expect(csv().includes('"He said ""yes"", twice"')).toBe(true);
  expect(csv().includes('"Road"')).toBe(false);
  await Library.preference("lang", "tr");
  await Library.edit("note", { id: "a", note: "  @SUM(1,2)" });
  expect(state().lang).toBe("tr");
  expect(csv().startsWith('\uFEFF"Oyun";"Metacritic adı"')).toBe(true);
  expect(csv().includes('"Track";"Game";"8,5"')).toBe(true);
  expect(csv().includes('"\'  @SUM(1,2)"')).toBe(true);
});

test("all interface languages survive backup and restore and export localized CSV headers", async () => {
  await Library.restore(backup);
  await subscribe();
  for (const lang of availableLocales()) {
    await Library.preference("lang", lang);
    await Library.restore(await Library.backup());
    expect(state().lang).toBe(lang);
    const csv = index().csv(positions(), csvLabels(), calendarDay);
    expect(csv.startsWith('\uFEFF"' + t("export.columns.name", { locale: lang }) + '"')).toBe(true);
    expect(csv.includes('"' + t("genres.action", { locale: lang }) + '"')).toBe(true);
  }
});

test("clear preserves personal data while reset drops it", async () => {
  await Library.restore(backup);
  await Library.clear(false);
  const cleared = JSON.parse(await Library.backup()).data;
  expect(cleared.games.length).toBe(0);
  expect(cleared.settings.online).toBe(false);
  expect(cleared.marks.a.later).toBe(1);
  await Library.clear(true);
  expect(JSON.parse(await Library.backup()).data.marks).toEqual({});
});
