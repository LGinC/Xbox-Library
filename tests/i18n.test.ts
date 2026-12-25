import { expect, open, test } from "nsh/test";
import { availableLocales, setLocale, t } from "nsh/i18n";
import { genreName, nf } from "../src/core/i18n.js";
import en from "../locales/en.json";
import tr from "../locales/tr.json";
import zh from "../locales/zh-CN.json";

test("NSH discovers the bundled languages and interpolates named parameters", () => {
  const tags = availableLocales();
  expect(tags.map(locale => t("language.name", { locale }))).toEqual(["English", "Türkçe", "简体中文"]);
  expect(t("fact", { locale: "tr", played: 3, achievements: 12 })).toBe("3 oyun oynadın ve 12 başarım açtın.");
  expect(t("hltb.error", { locale: "zh-CN", reason: "HTTP 403" })).toBe("HowLongToBeat 错误：HTTP 403");
});

test("every bundled language has the same translation keys", () => {
  const keys = Object.keys(en).sort();
  expect(Object.keys(tr).sort()).toEqual(keys);
  expect(Object.keys(zh).sort()).toEqual(keys);
});

test("Xbox Store game categories resolve to local genre labels", () => {
  expect(t("genres.puzzle-and-trivia", { locale: "en-US" })).toBe("Puzzle & trivia");
  setLocale("tr");
  expect(genreName("Card & board")).toBe("Kart ve kutu oyunları");
  expect(genreName("Racing & flying")).toBe("Yarış ve uçuş");
  setLocale("zh-CN");
  const categories = {
    "Action & adventure": "动作冒险", "Card & board": "卡牌 / 桌游", Casino: "赌场游戏",
    Classics: "经典游戏", Companion: "游戏助手", Educational: "教育游戏", "Family & kids": "亲子游戏",
    Fighting: "格斗", "Multi-Player Online Battle Arena": "多人在线战术竞技", Music: "音乐",
    Other: "其他", Platformer: "平台跳跃", "Puzzle & trivia": "益智解谜 / 知识问答",
    "Racing & flying": "竞速 / 飞行", "Role playing": "角色扮演", Shooter: "射击", Simulation: "模拟",
    Social: "社交", Sports: "体育", Strategy: "策略", Tools: "游戏工具", Video: "视频", Word: "文字游戏",
  };
  for (const [name, label] of Object.entries(categories)) expect(genreName(name)).toBe(label);
  expect(genreName("Card + board")).toBe("卡牌 / 桌游");
  expect(genreName("Family&Kids")).toBe("亲子游戏");
  expect(genreName("Action-Adventure")).toBe("动作冒险");
  setLocale(null);
});

test("NSH locale changes format scores and preserve unknown Metacritic genres", () => {
  setLocale("en");
  expect(nf(8.5, 1)).toBe("8.5");
  setLocale("tr");
  expect(nf(8.5, 1)).toBe("8,5");
  expect(genreName("Action")).toBe("Aksiyon");
  expect(genreName("Console")).toBe("Konsol");
  setLocale("zh-CN");
  expect(genreName("Console")).toBe("主机");
  expect(genreName("New genre")).toBe("New genre");
  setLocale(null);
});

test("language changes update mounted controls, game titles and numbers and survive restart", async () => {
  const game = { id: "m:ori", source: "manual", name: "Ori", localized: { tr: { name: "Orman" } } };
  const library = JSON.stringify({
    games: [game], lang: "en", settings: { online: false },
    mc: { [game.id]: { status: "ok", user: 8.5, genres: ["Action"] } },
  });
  const size = { width: 1220, height: 800 };
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: library } });
  expect(app.shows("User score")).toBe(true);
  expect(app.shows("8.5")).toBe(true);
  await app.press("id:settings");
  await app.press("English");
  await app.press("Türkçe");
  await app.waitFor("Ayarlar");
  await app.press("id:close");
  expect(app.shows("Kitaplık")).toBe(true);
  expect(app.shows("Kullanıcı puanı")).toBe(true);
  expect(app.shows("Orman")).toBe(true);
  expect(app.shows("Aksiyon")).toBe(true);
  expect(app.shows("8,5")).toBe(true);
  expect(app.shows("0 oyun oynadın ve 0 başarım açtın.")).toBe(true);
  const reopened = await open("../App.tsx", { ...size, storage: app.storage() });
  expect(reopened.shows("İstatistikler")).toBe(true);
  expect(reopened.requests().length).toBe(0);
});
