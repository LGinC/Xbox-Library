import { expect, open, test } from "nsh/test";
import { availableLocales, setLocale, t } from "nsh/i18n";
import { genreName, nf } from "../src/core/i18n.js";

test("NSH discovers the bundled languages and interpolates named parameters", () => {
  const tags = availableLocales();
  expect(tags.map(locale => t("language.name", { locale }))).toEqual(["English", "Türkçe", "简体中文"]);
  expect(t("fact", { locale: "tr", played: 3, achievements: 12 })).toBe("3 oyun oynadın ve 12 başarım açtın.");
  expect(t("hltb.error", { locale: "zh-CN", reason: "HTTP 403" })).toBe("HowLongToBeat 错误：HTTP 403");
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
  const app = await open("../App.tsx", { ...size, storage: { library } });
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
