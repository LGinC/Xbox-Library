import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { availableLocales, setLocale, t } from "nsh/i18n";
import { dateS, fmtRatio, genreName, nf } from "../src/core/i18n.js";
import ar from "../locales/ar.json";
import de from "../locales/de.json";
import en from "../locales/en.json";
import es from "../locales/es.json";
import fr from "../locales/fr.json";
import it from "../locales/it.json";
import ja from "../locales/ja.json";
import ko from "../locales/ko.json";
import pt from "../locales/pt.json";
import ru from "../locales/ru.json";
import th from "../locales/th.json";
import tr from "../locales/tr.json";
import vi from "../locales/vi.json";
import zh from "../locales/zh-CN.json";
import tw from "../locales/zh-TW.json";

const dictionaries = { ar, de, en, es, fr, it, ja, ko, pt, ru, th, tr, vi, "zh-CN": zh, "zh-TW": tw };

test("NSH discovers the bundled languages and interpolates named parameters", () => {
  const tags = availableLocales();
  expect(tags).toEqual(Object.keys(dictionaries));
  const names = tags.map(locale => t("language.name", { locale }));
  expect(names).toEqual(Object.values(dictionaries).map(d => d["language.name"]));
  expect(new Set(names).size).toBe(tags.length);
  expect(t("fact", { locale: "tr", played: 3, achievements: 12 })).toBe("3 oyun oynadın ve 12 başarım açtın.");
  expect(t("hltb.error", { locale: "zh-CN", reason: "HTTP 403" })).toBe("HowLongToBeat 错误：HTTP 403");
});

test("every language translates all keys and keeps the named placeholders", () => {
  const parameters = (value: string) => (value.match(/%\{\w+\}/g) ?? []).sort().join();
  const keys = Object.keys(en).sort() as (keyof typeof en)[];
  for (const dictionary of Object.values(dictionaries)) {
    expect(Object.keys(dictionary).sort()).toEqual(keys);
    expect(keys.filter(key => !dictionary[key].trim() || parameters(dictionary[key]) !== parameters(en[key]))).toEqual([]);
  }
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
  setLocale("zh-TW");
  expect(genreName("Metroidvania")).toBe("類銀河戰士惡魔城");
  expect(genreName("Twin Stick Shooter")).toBe("雙搖桿射擊");
  setLocale("ja");
  expect(genreName("Beat 'Em Up")).toBe("ベルトスクロールアクション");
  expect(genreName("Fighting")).toBe("対戦格闘");
  setLocale(null);
});

test("NSH locale changes format scores and preserve unknown Metacritic genres", () => {
  setLocale("en");
  expect(nf(8.5, 1)).toBe("8.5");
  expect(fmtRatio(3, 10)).toBe("3 / 10");
  setLocale("tr");
  expect(nf(8.5, 1)).toBe("8,5");
  expect(genreName("Action")).toBe("Aksiyon");
  expect(genreName("Console")).toBe("Konsol");
  setLocale("zh-CN");
  expect(genreName("Console")).toBe("主机");
  expect(genreName("New genre")).toBe("New genre");
  setLocale(null);
});

test("Arabic progress and dates keep the count first and use localized months", () => {
  setLocale("ar");
  expect(fmtRatio(3, 10)).toBe("3 من 10");
  const date = new Date(2026, 11, 24, 17, 5);
  expect(dateS(date, { month: "long" })).toBe("ديسمبر");
  expect(dateS(date, { month: "short", year: "numeric" })).toBe("ديسمبر 2026");
  expect(dateS(date, { dateStyle: "medium", timeStyle: "short" })).toBe("24 ديسمبر 2026 17:05");
  expect(dateS("2026-01-01", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })).toBe("1 يناير 2026");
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

test("switching to Arabic mirrors navigation and dialogs and switching back restores them", async () => {
  const testLibrary = JSON.stringify({ games: [], lang: "en", settings: { online: false } });
  const app = await open("../App.tsx", { width: 1220, height: 800, reducedMotion: true, storage: { testLibrary } });
  await app.press("id:settings");
  await app.press("English");
  await app.press("العربية");
  await app.waitFor(ar["menu.settings"]);
  expect(app.layout("id:close")!.x < app.layout("id:settings-panel")!.x + 60).toBe(true);
  await app.press("id:close");
  expect(app.layout("id:library")!.x > app.layout("id:settings")!.x).toBe(true);
  await app.press("id:settings");
  await app.press("العربية");
  await app.press("English");
  await app.waitFor("Settings");
  await app.press("id:close");
  expect(app.layout("id:library")!.x < app.layout("id:settings")!.x).toBe(true);
});
