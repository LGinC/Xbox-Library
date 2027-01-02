import { expect, test } from "nsh/test";
import { open } from "./openApp";

const desktop = { width: 1220, height: 800 };
const id = "m:original";
const localDate = (value: string) => new Date(value).toLocaleString("en", { year: "numeric", month: "short", day: "numeric" });
const library = {
  lang: "en",
  settings: { online: false },
  games: [
    { id, name: "Original", source: "manual", minutes: 120, progress: 25, ach: { cur: 2, total: 8, gs: 50, gsTotal: 200 } },
    { id: "m:similar", name: "Similar", source: "manual", minutes: 300, img: "https://store-images.s-microsoft.com/cover.png" },
  ],
  mc: {
    [id]: { status: "ok", slug: "original", user: 8.8, meta: 70, genres: ["Action"], releaseDate: "2020-05-19T12:00:00Z", year: 2020 },
    "m:similar": { status: "ok", user: 8, genres: ["Action"] },
  },
  hltb: { [id]: { status: "ok", id: 42, main: 10, plus: 15, full: 20 } },
  marks: { [id]: { note: "Original note" }, "m:similar": { note: "Similar note" } },
};
const stored = (value: unknown) => ({ testLibrary: JSON.stringify(value) });

test("details show the release date, achievements, score comparison and similar games", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: stored(library) });
  await app.press("id:game-" + id);
  expect(app.texts().join(" ")).toContain("Released  " + localDate("2020-05-19T12:00:00Z"));
  expect(app.texts().join(" ")).toContain("Achievements  25%");
  expect(app.texts().join(" ")).toContain("2 / 8 achievements · 50 / 200 G");
  expect(app.texts().join(" ")).toContain("players liked it more");
  expect(app.texts().join(" ")).toContain("You've played only 20% of the main story's length");
  expect(app.shows("id:similar-m:similar")).toBe(true);
  expect(app.shows("id:similar-m:similar >> text:Played")).toBe(true);
  await app.press("id:similar-m:similar");
  expect(app.texts().join(" ")).toContain("Similar");
  expect(app.value("id:note")).toBe("Similar note");
});

test("release timestamps use local dates while calendar dates stay unchanged", async () => {
  const games = [
    { id: "store", name: "Store", releaseDate: "2021-11-09T23:55:00Z" },
    { id: "offset", name: "Offset", releaseDate: "2021-11-09T18:55:00-05:00" },
    { id: "invalid", name: "Invalid", releaseDate: "2021-02-30" },
    { id: "invalid-time", name: "Invalid Time", releaseDate: "2021-02-30T23:55:00Z" },
    { id: "no-zone", name: "No Zone", releaseDate: "2021-11-09T23:55:00" },
    { id: "critic", name: "Critic", releaseDate: "2021-03-01" },
  ];
  const mc = { store: { status: "ok", releaseDate: 2021, year: 2021 },
    critic: { status: "ok", releaseDate: "2018-06-01", year: 2018 } };
  const app = await open("../App.tsx", { ...desktop, storage: stored({ games, mc, lang: "en", settings: { online: false } }) });
  for (const [game, date] of [["store", localDate("2021-11-09T23:55:00Z")],
    ["offset", localDate("2021-11-09T23:55:00Z")], ["invalid", "2021"],
    ["invalid-time", "2021"], ["no-zone", "2021"], ["critic", "Jun 1, 2018"]]) {
    await app.press("id:game-" + game);
    expect(app.shows("Released  " + date)).toBe(true);
    await app.press("id:close");
  }
});

test("company details match the selected role across the library and open another game", async () => {
  const games = [
    { ...library.games[0], developer: " Studio ", publisher: "Label" },
    { ...library.games[1], developer: "STUDIO", publisher: "Other", releaseDate: "2017-06-01" },
    { id: "published", name: "Published", developer: "Label", publisher: "label" },
    { id: "unrelated", name: "Unrelated", developer: "Studio Two", publisher: "Studio" },
    { id: "app", name: "Utility", type: "App", developer: "Studio", publisher: "Label" },
  ];
  const app = await open("../App.tsx", { ...desktop, storage: stored({ ...library, games }) });
  await app.type("id:search", "Original");
  await app.press("id:game-" + id);
  expect(app.accessibility("id:details-developer")?.name).toBe("Developer · Studio");
  expect(app.accessibility("id:details-publisher")?.name).toBe("Publisher · Label");
  await app.press("id:details-publisher");
  expect(app.shows("id:company-game-published")).toBe(true);
  expect(app.shows("id:company-game-m:similar")).toBe(false);
  expect(app.shows("id:company-game-app")).toBe(false);
  await app.press("id:company-close");
  expect(app.value("id:note")).toBe("Original note");
  await app.press("id:details-developer");
  expect(app.shows("id:company-game-" + id)).toBe(false);
  expect(app.shows("id:company-game-published")).toBe(false);
  expect(app.shows("id:company-game-unrelated")).toBe(false);
  expect(app.texts().join(" ")).toContain("2 games  ·  Played 2  ·  My total playtime 7 h");
  expect(app.shows("Release year 2017–2020  ·  Action")).toBe(true);
  await app.press("id:company-game-m:similar");
  expect(app.shows("id:company-close")).toBe(false);
  expect(app.value("id:note")).toBe("Similar note");
  await app.press("id:close");
  expect(app.value("id:search")).toBe("Original");
});

test("a single company fits on mobile, skips blank fields and closes back to the game", async () => {
  const games = [{ ...library.games[0], developer: "   ", publisher: "A long publisher name for a small screen" }];
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 740,
    storage: stored({ ...library, lang: "zh-CN", games }) });
  await app.press("id:game-" + id);
  expect(app.shows("id:details-developer")).toBe(false);
  const link = app.layout("id:details-publisher")!;
  expect(link.x >= 0 && link.x + link.width <= 360).toBe(true);
  await app.press("id:details-publisher");
  expect(app.shows("库中暂无其他相关游戏。")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:company-close")).toBe(false);
  expect(app.value("id:note")).toBe("Original note");
});

test("playtime and score comparisons use the extension's thresholds", async () => {
  const cases = [
    ["starting", 60, 8.8, 80, "You've played only 10%", "players liked it more"],
    ["progress", 150, 7, 78, "You've played 25%", "critics liked it more"],
    ["almost", 540, 8, 80, "You're very close", "both agree"],
    ["done", 600, 8, 80, "You're past", "both agree"],
    ["beyond", 1500, 8, 80, "You've gone 1.3×", "both agree"],
  ] as const;
  const games = cases.map(([name, minutes]) => ({ id: "m:" + name, name, source: "manual", minutes }));
  const mc = Object.fromEntries(cases.map(([name, , user, meta]) => ["m:" + name, { status: "ok", user, meta }]));
  const hltb = Object.fromEntries(cases.map(([name]) => ["m:" + name, { status: "ok", main: 10, full: 20 }]));
  const app = await open("../App.tsx", { ...desktop, storage: stored({ games, mc, hltb, lang: "en", settings: { online: false } }) });
  for (const [name, , , , progress, comparison] of cases) {
    await app.press("id:game-m:" + name);
    expect(app.texts().join(" ")).toContain(progress);
    expect(app.texts().join(" ")).toContain(comparison);
    await app.press("id:close");
  }
});

test("game menu opens review pages and the match editor, and toggles play marks", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: stored(library) });
  await app.press("id:more-" + id);
  await app.press("id:menu-metacritic");
  expect(app.openedUrls()).toContain("https://www.metacritic.com/game/original/user-reviews/");
  await app.press("id:more-" + id);
  await app.press("id:menu-hltb");
  expect(app.openedUrls()).toContain("https://howlongtobeat.com/game/42");
  await app.press("id:more-" + id);
  await app.press("id:menu-played");
  await app.waitUntil(() => !!JSON.parse(app.storage().testLibrary).marks?.[id]?.unplayed);
  await app.press("id:more-" + id);
  expect(app.texts().join(" ")).toContain("Remove “not played” mark");
  await app.press("id:menu-played");
  await app.waitUntil(() => !JSON.parse(app.storage().testLibrary).marks?.[id]?.unplayed);
  await app.press("id:more-" + id);
  await app.press("id:menu-later");
  await app.waitUntil(() => !!JSON.parse(app.storage().testLibrary).marks?.[id]?.later);
  await app.press("id:more-" + id);
  await app.press("id:menu-fix");
  expect(app.shows("id:match")).toBe(true);
  expect(app.value("id:match")).toBe("original");
  await app.press("id:close");
  await app.press("id:grid");
  await app.press("id:more-" + id);
  await app.press("id:menu-hide");
  await app.waitUntil(() => !!JSON.parse(app.storage().testLibrary).hidden?.[id]);
  expect(app.shows("id:game-" + id)).toBe(false);
  await app.press("Undo");
  await app.waitUntil(() => app.shows("id:game-" + id));
  await app.press("id:more-m:similar");
  expect(app.shows("id:menu-metacritic")).toBe(false);
  expect(app.shows("id:menu-hltb")).toBe(false);
});


test("playtime and achievement percentages follow the selected language", async () => {
  const app = await open("../App.tsx", { ...desktop, storage: stored({ ...library, lang: "tr" }) });
  await app.press("id:game-" + id);
  expect(app.texts().join(" ")).toContain("Ana hikâyenin yalnızca %20");
  expect(app.texts().join(" ")).toContain("Başarımlar  %25");
});
