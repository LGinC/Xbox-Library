import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { catalog, game, productId } from "./fixtures/xbox";

test("Traditional Chinese uses the Taiwan catalog and prioritizes Traditional over Simplified", async () => {
  const games = [{ id: "race", source: "xbox", name: "Forza", productId, supportedLanguages: ["zh-Hans", "zh-Hant"] }];
  const app = await open("../App.tsx", {
    width: 1220, height: 900, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ games, lang: "zh-TW", settings: { online: true },
      mc: { race: { status: "ok", genres: [], ts: Date.now() } }, hltb: { race: { status: "ok", ts: Date.now() } } }) },
    network: { [catalog]: { body: { Products: [{ ...game, LocalizedProperties: [
      ...game.LocalizedProperties, { Language: "zh-Hant", ProductTitle: "極限競速" },
    ] }] } } },
  });
  await app.waitFor("極限競速");
  expect(app.requests().find(request => request.url.includes("displaycatalog."))!.url).toContain("languages=zh-tw,en-us,neutral");
  expect(app.shows("id:game-race >> text:繁體中文")).toBe(true);
  await app.press("id:game-race");
  await app.press("id:details-languages");
  const position = (name: string) => app.layout("id:languages-list >> text:" + name)!.y;
  expect(position("繁體中文") < position("简体中文")).toBe(true);
});

test("supported language badges follow the app language in list, grid, and details", async () => {
  const games = [
    { id: "hans", name: "Hans", supportedLanguages: ["zh-TW", "zh-Hans", "en-US", "ja-JP", "az", "tr-TR"] },
    { id: "cn", name: "China", supportedLanguages: ["zh-CN"] },
    { id: "zh", name: "Chinese", supportedLanguages: ["zh"] },
    { id: "hant", name: "Traditional", supportedLanguages: ["zh-Hant", "zh-TW"] },
    { id: "hk", name: "Hong Kong", supportedLanguages: ["zh-HK"] },
    { id: "az", name: "Baku", supportedLanguages: ["az-Latn-AZ"] },
    { id: "missing", name: "Unknown" },
  ].map(game => ({ ...game, source: "xbox" }));
  const app = await open("../App.tsx", {
    width: 1600, height: 1100, reducedMotion: true,
    storage: { testLibrary: JSON.stringify({ games, lang: "zh-CN", home: { collapsed: true }, settings: { online: false },
      marks: { hans: { note: "Hans note" }, az: { note: "Baku note" }, missing: { note: "Unknown note" } } }) },
  });

  const local = app.viewStyle("id:language-hans")!.backgroundColor;
  const related = app.viewStyle("id:language-hant")!.backgroundColor;
  expect(!!local && !!related && local !== related).toBe(true);
  function checkChineseBadges() {
    for (const id of ["hans", "cn", "zh"]) {
      expect(app.shows("id:game-" + id + " >> text:简体中文")).toBe(true);
      expect(app.viewStyle("id:language-" + id)?.backgroundColor).toBe(local);
    }
    for (const id of ["hant", "hk"]) {
      expect(app.shows("id:game-" + id + " >> text:繁體中文")).toBe(true);
      expect(app.viewStyle("id:language-" + id)?.backgroundColor).toBe(related);
    }
    for (const id of ["az", "missing"]) {
      expect(app.shows("id:language-" + id)).toBe(false);
    }
  }

  checkChineseBadges();
  await app.press("id:game-hans");
  expect(app.shows("id:details-language >> text:简体中文")).toBe(true);
  expect(app.accessibility("id:details-languages")?.name).toBe("支持语言");
  await app.press("id:details-languages");
  for (const language of ["English", "日本語", "简体中文", "繁體中文"]) {
    expect(app.shows("id:languages-list >> text:" + language)).toBe(true);
  }
  await app.press("id:languages-close");
  expect(app.shows("id:languages-list")).toBe(false);
  expect(app.shows("id:details-language >> text:简体中文")).toBe(true);
  expect(app.value("id:note")).toBe("Hans note");
  await app.press("id:close");
  await app.press("id:game-hant");
  expect(app.shows("id:details-language >> text:繁體中文")).toBe(true);
  expect(app.viewStyle("id:details-language")?.backgroundColor).toBe(related);
  await app.press("id:close");
  await app.press("id:game-az");
  expect(app.shows("id:details-language")).toBe(false);
  await app.press("id:details-languages");
  expect(app.shows("id:languages-list >> text:Azərbaycanca")).toBe(true);
  await app.press("id:languages-close");
  expect(app.value("id:note")).toBe("Baku note");
  await app.press("id:close");
  await app.press("id:game-missing");
  expect(app.shows("id:details-language")).toBe(false);
  await app.press("id:details-languages");
  expect(app.shows("暂无这款游戏的语言信息。")).toBe(true);
  await app.press("id:languages-close");
  expect(app.value("id:note")).toBe("Unknown note");
  await app.press("id:close");
  await app.press("id:grid");
  checkChineseBadges();
  await app.press("id:game-hans");
  expect(app.shows("id:details-language >> text:简体中文")).toBe(true);
  await app.press("id:close");

  await app.press("id:settings");
  await app.press("id:settings-panel >> text:简体中文");
  await app.press("Türkçe");
  await app.waitFor("Ayarlar");
  await app.press("id:close");
  expect(app.shows("id:game-hans >> text:Türkçe")).toBe(true);
  expect(app.shows("id:game-az >> text:Azərbaycanca")).toBe(true);
  expect(app.viewStyle("id:language-az")?.backgroundColor).toBe(related);
  expect(app.shows("id:language-cn")).toBe(false);
  await app.press("id:game-hans");
  expect(app.shows("id:details-language >> text:Türkçe")).toBe(true);
  expect(app.accessibility("id:details-languages")?.name).toBe("Desteklenen diller");
});

test("supported languages can be opened and dismissed on mobile", async () => {
  const games = [{ id: "mobile", name: "Mobile", source: "manual", supportedLanguages: ["en-US", "ja-JP", "zh-CN"] }];
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 740,
    storage: { testLibrary: JSON.stringify({ games, lang: "zh-CN", settings: { online: false }, marks: { mobile: { note: "Mobile note" } } }) } });
  await app.press("id:game-mobile");
  const button = app.layout("id:details-languages")!;
  expect(button.x >= 0 && button.x + button.width <= 360).toBe(true);
  await app.press("id:details-languages");
  expect(app.shows("id:languages-list >> text:日本語")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:languages-list")).toBe(false);
  expect(app.value("id:note")).toBe("Mobile note");
});
