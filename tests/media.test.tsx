import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, catalog, game, orders, owned, productId } from "./fixtures/xbox";

const id = "p:" + productId;
const storage = {
  testLibrary: JSON.stringify({
    lang: "zh-CN", settings: { online: true },
    games: [{ id, name: "Racing", productId, source: "xbox", localized: { "zh-CN": { name: "赛车", nameVerified: true } } }],
    mc: { [id]: { status: "notfound", ts: Date.now() } },
    hltb: { [id]: { status: "notfound", ts: Date.now() } },
  }),
};
const shot = (name: string) => ({ ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/" + name });
const trailer = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/preview.m3u8?packagedStreaming=true";
const stream = "https://cdn.trailers.xboxservices.com/trailers/00000000-0000-0000-0000-000000000000/is/content/microsoftassets/preview.m3u8?packagedStreaming=true";
const mediaPlaylist = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST";
const legacy = "https://xbox-mbr.xboxlive.com/old/manifest";
const poster = "https://store-images.s-microsoft.com/preview.jpg";
const clips = [
  { VideoPurpose: "trailer", Caption: "Launch Trailer", HLS: trailer, PreviewImage: { Uri: poster } },
  { VideoPurpose: "trailer", HLS: stream.replace("preview", "gameplay"), PreviewImage: { Uri: "//images.xbox.com/second.jpg" } },
  { VideoPurpose: "trailer", Uri: legacy },
];
const body = { Products: [{ ProductId: productId, LocalizedProperties: [
  { Language: "en-US", ProductDescription: "Racing in Mexico", CMSVideos: clips },
  { Language: "zh-Hans", ProductDescription: "探索墨西哥的开放世界。".repeat(28),
    Images: [shot("first"), shot("first"), shot("second"), { ...shot("cover"), ImagePurpose: "BoxArt" }],
    CMSVideos: [{ ...clips[0], Caption: "首发宣传片" }, ...clips.slice(1)],
  },
] }] };

test("offline details leave an empty cache alone and load after going online", async () => {
  const offline = JSON.parse(storage.testLibrary);
  offline.settings.online = false;
  const app = await open("../App.tsx", { width: 1220, height: 800,
    storage: { testLibrary: JSON.stringify(offline) }, network: { [catalog]: { body } } });
  const catalogRequests = () => app.requests().filter(request => request.url.includes("displaycatalog."));
  await app.press("id:game-" + id);
  await app.waitUntil(() => !app.shows("正在加载媒体内容…"));
  expect(app.shows("id:game-description")).toBe(false);
  expect(app.shows("id:media-retry")).toBe(false);
  expect(catalogRequests().length).toBe(0);
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("联网查询 Xbox、商店、评分、时长和汇率");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.online === true);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(catalogRequests().length).toBe(1);
});

test("offline details use expired cached media and refresh after going online", async () => {
  const start = Date.UTC(2026, 0, 1);
  let calls = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, storage, clock: { time: start },
    network: { [catalog]: () => ({ body: { Products: [{ ProductId: productId, LocalizedProperties: [{
      Language: "zh-CN", ProductDescription: ++calls === 1 ? "缓存介绍" : "更新介绍",
      Images: [{ ...shot("cover"), ImagePurpose: "BoxArt" }, shot("shot")],
      CMSVideos: [{ VideoPurpose: "trailer", HLS: trailer }],
    }] }] } }) } });
  await app.press("id:game-" + id);
  await app.waitFor("缓存介绍");
  await app.press("id:close");
  app.clock!.setSystemTime(start + 8 * 86400000);
  await app.press("id:settings");
  await app.press("联网查询 Xbox、商店、评分、时长和汇率");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.online === false);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("缓存介绍");
  expect(calls).toBe(1);
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("联网查询 Xbox、商店、评分、时长和汇率");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).settings.online === true);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("更新介绍");
  expect(calls).toBe(2);
});

test("damaged Simplified Chinese catalog text falls back to official Traditional Chinese", async () => {
  const productId = "9N1234567890";
  const otherId = "9N1234567891";
  const id = "p:" + productId;
  const title = "遺失星球傳奇版";
  const description = "這個版本包含遊戲本體和追加內容。";
  const games = [
    { id, productId, source: "xbox", name: "Lost Planet", supportedLanguages: ["zh-Hans", "en-US"],
      localized: { "zh-CN": { name: "�????", nameVerified: true } } },
    { id: "p:" + otherId, productId: otherId, source: "xbox", name: "Other Game" },
  ];
  const product = (ProductId: string, Language: string, ProductTitle: string, ProductDescription: string) => ({
    ProductId, LocalizedProperties: [{ Language, ProductTitle, ProductDescription,
      Images: [
        { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
        { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
      ],
      CMSVideos: [{ VideoPurpose: "trailer", HLS: trailer }],
    }],
  });
  const simplified = [product(productId, "zh-Hans", "�????", "????�????"),
    product(otherId, "zh-Hans", "正常游戏", "正常的游戏简介。")];
  const traditional = [product(productId, "zh-Hant", title, description)];
  const app = await open("../App.tsx", {
    width: 1220, height: 900, storage: { testLibrary: JSON.stringify({ games, lang: "zh-CN", settings: { online: true } }) },
    network: { [catalog]: request => ({ body: { Products: (request.url.includes("languages=zh-tw") ? traditional : simplified)
      .filter(item => request.url.includes(item.ProductId)) } }) },
  });
  await app.waitFor("id:game-" + id + " >> text:" + title);
  const requests = () => app.requests().filter(request => request.url.includes("displaycatalog."));
  const simplifiedRequests = requests().filter(request => request.url.includes("languages=zh-cn"));
  const traditionalRequests = () => requests().filter(request => request.url.includes("languages=zh-tw"));
  expect(simplifiedRequests.length).toBe(1);
  expect(simplifiedRequests[0].url).toContain(productId);
  expect(simplifiedRequests[0].url).toContain(otherId);
  expect(traditionalRequests().length).toBe(1);
  expect(traditionalRequests()[0].url).toContain(productId);
  expect(traditionalRequests()[0].url.includes(otherId)).toBe(false);
  const count = requests().length;
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.texts().join(" ")).toContain(description);
  expect(app.texts().join(" ").includes("�")).toBe(false);
  expect(requests().length).toBe(count);
  await app.press("id:details-languages");
  expect(app.shows("id:languages-list >> text:简体中文")).toBe(true);
  await app.press("id:languages-close");
  await app.press("Xbox 商店");
  expect(app.openedUrls()).toContain("https://www.microsoft.com/en-us/store/productId/" + productId);
});

test("damaged descriptions fall back to English if the nearby catalog fails", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, storage, network: {
    [catalog]: request => {
      if (request.url.includes("languages=zh-tw")) return { status: 404 };
      const english = request.url.includes("languages=en-us");
      return { body: { Products: [{ ProductId: productId, LocalizedProperties: [
        { Language: english ? "en-US" : "zh-Hans", ProductTitle: english ? "Racing" : "赛车",
          ProductDescription: english ? "Race on the track." : "??????" },
      ] }] } };
    },
  } });
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.texts().join(" ")).toContain("Race on the track.");
  expect(app.shows("赛车")).toBe(true);
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).map(r => r.url.split("languages=")[1]?.split(",")[0])).toEqual(["zh-cn", "zh-tw", "en-us"]);
});

test("the official website works without other media and never uses the support link", async () => {
  const website = "https://games.example.com/racing?lang=zh#home";
  const product = { ProductId: productId, LocalizedProperties: [
    { Language: "zh-CN", PublisherWebsiteUri: " ", SupportUri: "https://support.example.com/" },
    { Language: "en-US", PublisherWebsiteUri: website },
  ] };
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 740, storage,
    network: { [catalog]: { body: { Products: [product] } } } });
  await app.press("id:game-" + id);
  await app.waitFor("id:official-website");
  expect(app.shows("id:official-website >> text:官方网站")).toBe(true);
  expect(app.shows("id:game-description")).toBe(false);
  expect(app.openedUrls().length).toBe(0);
  await app.press("id:official-website");
  expect(app.openedUrls()).toEqual([website]);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("id:official-website");
  // A catalog without cover, screenshots, or trailers probes the nearby and English locales once.
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(3);
});

test("a cache miss fetches localized media once and stores it separately from game records", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, storage,
    network: { [catalog]: { body }, [trailer]: { status: 404 }, [stream]: { body: mediaPlaylist } } });
  await app.waitFor("id:game-" + id);
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(0);
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.shows("id:official-website")).toBe(false);
  expect(app.texts().join(" ")).toContain("探索墨西哥");
  expect(app.shows("Racing in Mexico")).toBe(false);
  const request = app.requests().find(r => r.url.includes("displaycatalog."))!;
  expect(request.url).toContain("languages=zh-cn,en-us,neutral");
  expect(Object.keys(request.headers).some(key => key.toLowerCase() === "authorization")).toBe(false);
  const collapsed = app.layout("id:game-description")!.height;
  await app.press("id:description-toggle");
  expect(app.layout("id:game-description")!.height > collapsed).toBe(true);
  await app.press("id:description-toggle");
  expect(app.shows("id:screenshot-2")).toBe(false);
  await app.press("id:screenshot-0");
  await app.waitFor("id:screenshot-full");
  expect(app.layout("id:screenshot-full")!.width > 680).toBe(true);
  await app.press("id:screenshot-next");
  expect(app.accessibility("id:screenshot-full")?.name).toBe("截图 2 / 2");
  await app.press("id:screenshot-previous");
  expect(app.accessibility("id:screenshot-full")?.name).toBe("截图 1 / 2");
  await app.press("id:screenshot-close");
  expect(app.shows("id:screenshot-full")).toBe(false);
  await app.waitFor("首发宣传片");
  expect(app.shows("id:trailer-poster-0")).toBe(true);
  expect(app.shows("id:trailer-poster-1")).toBe(true);
  const tile = app.layout("id:play-trailer-0")!;
  const shot = app.layout("id:screenshot-0")!;
  expect([tile.width, tile.height]).toEqual([shot.width, shot.height]);
  expect(app.layout("id:play-trailer-1")!.x > tile.x).toBe(true);
  expect(app.shows("id:trailer-fallback-2")).toBe(true);
  expect(app.requests().some(r => r.url === trailer || r.url === stream)).toBe(false);
  await app.press("id:copy-trailer-0");
  await app.waitFor("label:已复制 · 首发宣传片");
  expect(app.accessibility("id:copy-trailer-0")?.name).toBe("已复制 · 首发宣传片");
  expect(app.clipboard()).toBe(stream);
  expect(app.shows("id:play-trailer-2")).toBe(false);
  await app.press("id:copy-trailer-2");
  expect(app.clipboard()).toBe(legacy);
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(1);
  expect(app.requests().filter(r => r.url === trailer || r.url === stream).map(r => r.url)).toEqual([trailer, stream]);
  expect(app.storage().testLibrary.includes("探索墨西哥")).toBe(false);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.shows("id:screenshot-1")).toBe(true);
  expect(app.shows("首发宣传片")).toBe(true);
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(1);
});

test("a late detail response cannot refill the cache after restoring a backup", async () => {
  let calls = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage, clock: {}, reducedMotion: true,
    network: { [catalog]: () => ({ delay: ++calls === 1 ? 1000 : 0, body }) },
  });
  app.clock!.pause();
  await app.press("id:game-" + id);
  await app.waitUntil(() => calls === 1);
  expect(app.shows("id:game-description")).toBe(false);
  await app.press("id:close");
  const data = new TextEncoder().encode(JSON.stringify({ app: "xbox-metacritic", data: JSON.parse(storage.testLibrary) }));
  app.onPick(() => [{ name: "library.json", data }]);
  app.onDialog(d => d.buttons[1]);
  await app.press("id:settings");
  await app.press("恢复备份");
  await app.waitFor("id:game-" + id);
  await app.clock!.runFor(1100);
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(calls).toBe(2);
});

test("expired details survive a failed refresh and are replaced on the next success", async () => {
  const start = Date.UTC(2026, 0, 1);
  let calls = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage, clock: { time: start },
    network: { [catalog]: () => ++calls === 2 ? { status: 400 } : { body: { Products: [{
      ProductId: productId, LocalizedProperties: [{ Language: "zh-CN", ProductDescription: "介绍 " + calls,
        Images: [
          { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
          { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
        ],
        CMSVideos: [{ VideoPurpose: "trailer", HLS: trailer }] }],
    }] } } },
  });
  for (const day of [0, 6, 8, 9, 10]) {
    app.clock!.setSystemTime(start + day * 86400000);
    await app.press("id:game-" + id);
    await app.waitFor(day < 9 ? "介绍 1" : "介绍 3");
    await app.press("id:close");
  }
  expect(calls).toBe(3);
});

test("a facts-only catalog refresh keeps the existing localized media", async () => {
  let calls = 0;
  const start = Date.UTC(2026, 0, 1);
  const app = await open("../App.tsx", { width: 1220, height: 800, storage, clock: { time: start },
    network: { [catalog]: () => ++calls === 1 ? { body } : { body: { Products: [
      { ProductId: productId, Properties: { Attributes: [{ Name: "60fps" }] } },
    ] } } } });
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  await app.press("id:close");
  app.clock!.setSystemTime(start + 8 * 86400000);
  await app.press("id:game-" + id);
  await app.waitFor("id:store-facts");
  expect(app.shows("id:game-description")).toBe(true);
  expect(app.shows("id:screenshot-0")).toBe(true);
  expect(app.shows("id:play-trailer-0")).toBe(true);
  expect(calls).toBe(2);
});

test("store facts are available without a description and fit a narrow screen", async () => {
  const product = { ProductId: productId, Properties: { Attributes: [
    { Name: "XblLocalMultiPlayer", Minimum: 2, Maximum: 4 }, { Name: "XblOnlineCoop", Maximum: 6 },
    { Name: "XblCrossPlatformMultiPlayer" }, { Name: "SharedSplitScreen", ApplicablePlatforms: ["Xbox"] },
    { Name: "Capability4k", ApplicablePlatforms: ["Xbox"] }, { Name: "CapabilityHDR" },
    { Name: "120fps", ApplicablePlatforms: ["Desktop"] },
  ] }, MarketProperties: [{ OriginalReleaseDate: "2021-11-09", ContentRatings: [
    { RatingSystem: "ESRB", RatingId: "ESRB:T", RatingDescriptors: ["ESRB:Vio"], InteractiveElements: ["ESRB:UseInt"] },
  ] }], LocalizedProperties: [{ Language: "zh-CN",
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
    CMSVideos: [{ VideoPurpose: "trailer", HLS: trailer }] }] };
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 740, storage,
    network: { [catalog]: { body: { Products: [product] } } } });
  await app.press("id:game-" + id);
  await app.waitFor("id:store-facts");
  const text = app.texts().join(" ");
  for (const value of ["本地多人 2–4 人", "在线合作 最多 6 人", "跨平台联机", "共享屏幕或分屏 (Xbox)",
    "4K (Xbox)", "HDR", "120 FPS (PC)", "ESRB T (13+)", "暴力", "用户互动", "2021年11月9日"]) {
    expect(text).toContain(value);
  }
  const card = app.layout("id:store-facts")!;
  expect(card.x >= 0 && card.x + card.width <= 360).toBe(true);
  expect(app.shows("id:game-description")).toBe(false);
  await app.press("id:close");
  await app.press("id:game-" + id);
  await app.waitFor("id:store-facts");
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(1);
});

test("sync seeds localized detail records without another catalog call on open", async () => {
  const product = { ...game, Properties: { Categories: ["Racing"], Attributes: [
    { Name: "XblOnlineCoop", Minimum: 2, Maximum: 6 }, { Name: "Capability4k", ApplicablePlatforms: ["Xbox"] },
  ] }, MarketProperties: [{ OriginalReleaseDate: "2021-11-09T00:00:00Z", ContentRatings: [
    { RatingSystem: "ESRB", RatingId: "ESRB:E", InteractiveElements: ["ESRB:InGamPur"] },
  ] }],
    DisplaySkuAvailabilities: [{ Sku: { ...game.DisplaySkuAvailabilities[0].Sku,
      MarketProperties: [{ SupportedLanguages: ["zh-Hans", "en-US"] }],
    } }],
    LocalizedProperties: body.Products[0].LocalizedProperties.map((fields, i) => ({
      ...fields, ProductTitle: i ? "赛车" : "Forza", DeveloperName: "Test Studio", PublisherName: "Test Label",
      PublisherWebsiteUri: i ? "https://games.example.com/zh/" : "https://games.example.com/en/",
    })) };
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: { ...auth, ...owned, [catalog]: { body: { Products: [product] } },
      [orders]: { body: { items: [{ orderState: "Purchased", currencyCode: "HKD", orderDate: "2023-04-14",
        orderLineItems: [{ productId, billingState: "Charged", totalAmount: "119.50", discountAmount: "-59.50" }] }] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("赛车");
  const requests = () => app.requests().filter(r => r.url.includes("displaycatalog.")).length;
  const count = requests();
  expect(count > 0).toBe(true);
  const saved = JSON.parse(app.storage().testLibrary).games[0];
  expect(saved.genres).toEqual(["Racing"]);
  expect(saved.supportedLanguages).toEqual(["en-us", "zh-hans"]);
  expect(app.shows("id:language-" + id + " >> text:简体中文")).toBe(true);
  expect(saved.developer).toBe("Test Studio");
  expect(saved.releaseDate).toBe("2021-11-09T00:00:00Z");
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.shows("id:store-facts >> text:在线合作 2–6 人")).toBe(true);
  expect(app.shows("id:store-facts >> text:游戏内购买")).toBe(true);
  expect(app.texts().join(" ")).toContain("ESRB E (适合所有年龄)");
  expect(app.shows("id:details-purchase >> text:购买价格  HK$119.50")).toBe(true);
  expect(app.shows("id:details-purchase >> text:优惠金额  HK$59.50")).toBe(true);
  expect(app.shows("id:details-language >> text:简体中文")).toBe(true);
  expect(app.shows("id:details-developer >> text:Test Studio")).toBe(true);
  expect(app.shows("id:details-publisher >> text:Test Label")).toBe(true);
  await app.press("id:official-website");
  expect(app.openedUrls()).toContain("https://games.example.com/zh/");
  expect(app.texts().join(" ")).toContain("探索墨西哥");
  expect(app.shows("id:screenshot-0")).toBe(true);
  await app.press("id:details-languages");
  expect(app.shows("id:languages-list >> text:English")).toBe(true);
  expect(app.shows("id:languages-list >> text:简体中文")).toBe(true);
  expect(requests()).toBe(count);
});

test("large screens open the original screenshot and retry it after both sizes fail", async () => {
  const app = await open("../App.tsx", {
    platform: "windows", width: 2560, height: 1440, storage, network: { [catalog]: { body } }, reducedMotion: true,
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:screenshot-0");
  const original = "https://store-images.*/first";
  await app.failImages(original + "?w=1920");
  await app.press("id:screenshot-0");
  await app.waitFor("id:screenshot-full");
  expect(app.layout("id:screenshot-full")!.width > 1920).toBe(true);
  await app.failImages(original);
  await app.waitFor("id:screenshot-retry");
  expect(app.shows("id:screenshot-preview")).toBe(true);
  await app.press("id:screenshot-retry");
  await app.waitFor("id:screenshot-retry");
  await app.press("id:screenshot-next");
  await app.waitFor("id:screenshot-full");
  expect(app.accessibility("id:screenshot-full")?.name).toBe("截图 2 / 2");
});

test("trailers mount one native player on demand, replay it and return to the same game", async () => {
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage, network: { [catalog]: { body }, [trailer]: { body: mediaPlaylist } }, clock: {}, reducedMotion: true,
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:trailers");
  await app.wait(1100);
  const videos = () => app.count("id:trailer-video");
  expect(videos()).toBe(0);
  expect(app.requests().some(r => r.url === trailer || r.url === stream)).toBe(false);
  await app.press("id:copy-trailer-0");
  await app.waitFor("label:已复制 · 首发宣传片");
  expect(app.clipboard()).toBe(trailer);
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-video");
  expect(videos()).toBe(1);
  expect(app.accessibility("id:trailer-video")?.name).toBe("首发宣传片");
  expect(app.layout("id:trailer-video")!.width > 680).toBe(true);
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(trailer);
  expect(app.requests().filter(r => r.url === trailer || r.url === stream).map(r => r.url)).toEqual([trailer]);
  app.clock!.pause();
  await app.press("id:trailer-replay");
  expect(videos()).toBe(0);
  await app.clock!.runFor(50);
  expect(videos()).toBe(1);
  await app.keyboard.press("Escape");
  await app.clock!.runFor(50);
  expect(videos()).toBe(0);
  expect(app.shows("id:game-description")).toBe(true);
  await app.press("id:play-trailer-1");
  expect(app.accessibility("id:trailer-video")?.name).toBe("宣传片 2");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(stream.replace("preview", "gameplay"));
  await app.press("id:trailer-replay");
  await app.press("id:trailer-close");
  await app.clock!.runFor(50);
  expect(videos()).toBe(0);
  expect(app.requests().filter(r => r.url.includes("displaycatalog.")).length).toBe(1);
  expect(app.storage().testLibrary.includes("cdn.trailers.")).toBe(false);
});

test("native trailer controls hide after inactivity and reappear when the video is tapped", async () => {
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, storage, clock: {}, reducedMotion: true,
    network: { [catalog]: { body }, [trailer]: { body: mediaPlaylist } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-video");
  expect(app.enabled("id:trailer-cc-toggle")).toBe(false);
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(false);
  expect(app.shows("id:trailer-surface")).toBe(false);
  app.clock!.pause();
  await app.clock!.runFor(3001);
  expect(app.shows("id:trailer-surface")).toBe(true);
  await app.press("id:trailer-surface");
  expect(app.shows("id:trailer-surface")).toBe(false);
  await app.press("id:trailer-fullscreen");
  expect(app.shows("id:trailer-fullscreen-close")).toBe(true);
  await app.clock!.runFor(3001);
  expect(app.shows("id:trailer-surface")).toBe(true);
  await app.press("id:trailer-surface");
  expect(app.shows("id:trailer-surface")).toBe(false);
  await app.press("id:trailer-fullscreen-close");
  await app.clock!.runFor(50);
  expect(app.shows("id:trailer-viewer")).toBe(false);
});

test("trailer quality defaults to the best bitrate, copies only the selected CDN link and supports auto", async () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720",
    "low/720.m3u8?token=ok",
    "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080",
    "/medium.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160",
    "https://cdn.trailers.xboxservices.com.evil.example/bad.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080",
    "/best.m3u8",
  ].join("\r\n");
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage, reducedMotion: true,
    network: { [catalog]: { body }, [trailer]: { body: "<html>Unavailable</html>" }, [stream]: { body: master } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-quality");
  expect(app.texts()).toContain("1080p");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe("https://cdn.trailers.xboxservices.com/best.m3u8");
  await app.press("id:trailer-mute");
  await app.press("id:trailer-quality");
  await app.press("720p");
  await app.waitFor("id:trailer-video");
  expect(app.accessibility("id:trailer-copy")?.name).toBe("复制 720p 链接");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(new URL("low/720.m3u8?token=ok", stream).href);
  await app.press("id:trailer-replay");
  await app.waitFor("id:trailer-video");
  expect(app.texts()).toContain("720p");
  expect(app.texts()).toContain("0%");
  await app.press("id:trailer-quality");
  await app.press("自动");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(stream);
  await app.press("id:trailer-close");
  await app.waitUntil(() => !app.shows("id:trailer-viewer"));
  await app.press("id:play-trailer-0");
  await app.waitFor("1080p");
  expect(app.requests().filter(r => r.url === trailer).length).toBe(1);
  expect(app.requests().filter(r => r.url === stream).length).toBe(1);
});

test("trailers default to original audio and let viewers select audio descriptions without changing captions", async () => {
  const chinese = new URL("cn.vtt", trailer).href;
  const english = new URL("en.vtt", trailer).href;
  const vtt = (line: string) => "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n" + line;
  const hls = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="[Original]",LANGUAGE="eng",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="AD zh-hans",LANGUAGE="zho",URI="description.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC en-us",LANGUAGE="eng",URI="en.vtt"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC zh-hans",LANGUAGE="zho",URI="cn.vtt"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="a",SUBTITLES="s"',
    "high.mp4.m3u8",
  ].join("\n");
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, storage, reducedMotion: true,
    network: { [catalog]: { body }, [trailer]: { body: hls }, [chinese]: { body: vtt("示例字幕") }, [english]: { body: vtt("Example") } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-cc");
  await app.waitUntil(() => app.accessibility("id:trailer-cc-toggle")?.selected === true);
  expect(app.enabled("id:trailer-cc-toggle")).toBe(true);
  expect(app.texts()).toContain("原声音轨");
  expect(app.requests().filter(request => request.url === chinese).length).toBe(1);
  expect(app.requests().some(request => request.url === english)).toBe(false);
  await app.press("id:trailer-cc");
  expect(app.shows("CC · 关闭")).toBe(false);
  await app.keyboard.press("Escape");
  await app.press("id:trailer-cc-toggle");
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(false);
  await app.press("id:trailer-audio");
  const description = app.texts().find(text => text.startsWith("画面描述音轨"));
  expect(description).toBeDefined();
  await app.press(description!);
  await app.waitUntil(() => app.texts().includes(description!));
  await app.waitFor("id:trailer-video");
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(false);
  await app.press("id:trailer-audio");
  await app.press("原声音轨");
  await app.waitUntil(() => app.texts().includes("原声音轨"));
  await app.waitFor("id:trailer-video");
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(false);
  expect(app.requests().filter(request => request.url === chinese).length).toBe(1);
  await app.press("id:trailer-fullscreen");
  expect(app.shows("id:trailer-cc")).toBe(false);
  await app.press("id:trailer-cc-toggle");
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(true);
  await app.waitUntil(() => app.requests().filter(request => request.url === chinese).length === 2);
  await app.press("id:trailer-fullscreen-close");
  await app.waitUntil(() => !app.shows("id:trailer-viewer"));
});

for (const [name, nearbyLine, useEnglish] of [
  ["hide a mislabeled Chinese track and use the nearby language", "繁體字幕", false],
  ["hide both mislabeled Chinese tracks and fall back to English", "Example", true],
] as const) {
  test("trailer captions " + name, async () => {
    const chinese = new URL("cn.vtt", trailer).href;
    const nearby = new URL("tw.vtt", trailer).href;
    const english = new URL("en.vtt", trailer).href;
    const hls = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC en-us",LANGUAGE="eng",URI="en.vtt"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC zh-hant",LANGUAGE="zho",URI="tw.vtt"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC zh-hans",LANGUAGE="zho",URI="cn.vtt"',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,SUBTITLES="s"',
      "high.mp4.m3u8",
    ].join("\n");
    const vtt = (line: string) => "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n" + line;
    const app = await open("../App.tsx", {
      platform: "windows", width: 1220, height: 800, storage, reducedMotion: true,
      network: { [catalog]: { body }, [trailer]: { body: hls }, [chinese]: { body: vtt("Example") },
        [nearby]: { body: vtt(nearbyLine) }, [english]: { body: vtt("Example") } },
    });
    await app.press("id:game-" + id);
    await app.waitFor("id:play-trailer-0");
    await app.press("id:play-trailer-0");
    const expected = useEnglish ? [chinese, nearby, english] : [chinese, nearby];
    await app.waitUntil(() => app.requests().some(request => request.url === expected.at(-1)));
    expect(app.requests().map(request => request.url).filter(url => [chinese, nearby, english].includes(url))).toEqual(expected);
    expect(app.shows("id:trailer-cc")).toBe(!useEnglish);
    expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(true);
    if (!useEnglish) {
      expect(app.texts().some(text => /^CC · .*(?:繁体|zh-hant)/.test(text))).toBe(true);
      await app.press("id:trailer-cc");
      expect(app.texts().some(text => /^CC · .*(?:简体|zh-hans)/.test(text))).toBe(false);
    }
  });
}

test("DASH and HLS keep the selected quality across source changes and never copy local manifests", async () => {
  const dash = trailer.replace("preview.m3u8", "clip.mpd");
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "zh-CN", CMSVideos: [{ ...clips[0], DASH: dash }],
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
  }] }] };
  const mpd = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT30S">
    <Period duration="PT30S"><AdaptationSet contentType="video" mimeType="video/mp4">
    <Representation id="1" bandwidth="400000" width="640" height="360"><BaseURL>low.mp4</BaseURL></Representation>
    <Representation id="2" bandwidth="5000000" width="1920" height="1080"><BaseURL>high.mp4</BaseURL></Representation>
    </AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4">
    <Representation id="3" bandwidth="128000"><BaseURL>audio.mp4</BaseURL></Representation>
    </AdaptationSet></Period></MPD>`;
  const hls = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="a"',
    "high.mp4.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360,AUDIO="a"',
    "low.mp4.m3u8",
  ].join("\n");
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, storage, reducedMotion: true,
    network: { [catalog]: { body: product }, [dash]: { body: mpd }, [trailer]: { status: 403 }, [stream]: { body: hls } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.waitFor("1080p");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(new URL("high.mp4", dash).href);
  await app.press("id:trailer-quality");
  await app.press("360p");
  await app.press("id:trailer-switch");
  await app.waitFor("360p");
  expect(app.accessibility("id:trailer-copy")?.name).toBe("复制 360p 视频链接（不含音频）");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(new URL("low.mp4.m3u8", stream).href);
  expect(app.requests().filter(r => /\.(m3u8|mpd)(\?|$)/.test(r.url)).map(r => r.url)).toEqual([dash, trailer, stream]);
  await app.press("id:trailer-close");
});

test("Android skips missing MP4s and uses combined audio and video for split HLS and DASH tracks", async () => {
  const asset = (n: number) => "_media_/ace/ace00000-0000-0000-0000-00000000000" + n;
  const cdn = new URL(asset(1), stream).href;
  const mp4 = new URL(asset(1) + ".mp4", trailer).href;
  const missing = new URL(asset(2) + ".mp4", trailer).href;
  const dash = trailer.replace(".m3u8", ".mpd");
  const captions = new URL("en.vtt", stream).href;
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "zh-CN", CMSVideos: [{ ...clips[0], DASH: dash }],
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
  }] }] };
  const hls = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="CC en-us",LANGUAGE="eng",URI="en.vtt"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="a",SUBTITLES="s"',
    new URL(asset(2) + ".mp4.m3u8", stream).href,
    '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,AUDIO="a"',
    cdn + ".mp4.m3u8",
  ].join("\n");
  const mpd = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static"><Period>
    <AdaptationSet contentType="video"><Representation width="640" height="360" bandwidth="600000">
    <BaseURL>${cdn}-stream.mp4?utm_medium=fmp4_dash</BaseURL></Representation></AdaptationSet>
    <AdaptationSet contentType="audio"><Representation><BaseURL>audio.mp4</BaseURL></Representation></AdaptationSet>
    </Period></MPD>`;
  let available = true;
  const app = await open("../App.tsx", {
    platform: "android", storage, reducedMotion: true, network: {
      [catalog]: { body: product }, [trailer]: { status: 404 }, [stream]: { body: hls }, [dash]: { body: mpd },
      [captions]: { body: "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nExample" },
      ["HEAD " + missing]: { status: 404 }, ["HEAD " + mp4]: () => ({ status: available ? 200 : 404 }),
    },
  });
  await app.waitFor("id:game-" + id);
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-quality");
  await app.waitFor("id:trailer-cc-toggle");
  await app.waitUntil(() => app.requests().some(r => r.method === "GET" && r.url === captions));
  expect(app.enabled("id:trailer-cc-toggle")).toBe(true);
  expect(app.accessibility("id:trailer-cc-toggle")?.selected).toBe(true);
  expect(app.shows("id:trailer-cc")).toBe(false);
  expect(app.requests().filter(r => r.method === "HEAD").map(r => r.url)).toEqual([missing, mp4]);
  expect(app.accessibility("id:trailer-copy")?.name).toBe("复制 360p 链接");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(mp4);
  await app.press("id:trailer-switch");
  await app.waitFor("360p");
  expect(app.requests().filter(r => r.method === "HEAD").map(r => r.url)).toEqual([missing, mp4, mp4]);
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(mp4);
  available = false;
  await app.press("id:trailer-switch");
  await app.waitFor("id:trailer-video");
  expect(app.shows("id:trailer-quality")).toBe(false);
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(stream);
  await app.press("id:trailer-close");
});

test("failed trailer probes leave the clipboard intact and closing details cancels a pending copy", async () => {
  let attempts = 0;
  const app = await open("../App.tsx", { storage, clock: {}, reducedMotion: true,
    network: {
      [catalog]: { body },
      [trailer]: () => ++attempts === 1 ? { status: 403 } : { delay: 1000, body: mediaPlaylist },
      [stream]: { error: "offline" },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:copy-trailer-0");
  await app.press("id:copy-trailer-2");
  expect(app.clipboard()).toBe(legacy);
  await app.press("id:copy-trailer-0");
  await app.waitFor("无法复制链接，请重试。");
  expect(app.clipboard()).toBe(legacy);
  await app.press("id:copy-trailer-0");
  await app.press("id:close");
  await app.wait(1200);
  expect(app.clipboard()).toBe(legacy);
  expect(app.requests().filter(r => /\.(m3u8|mpd)(\?|$)/.test(r.url)).map(r => r.url)).toEqual([trailer, stream, trailer]);
});

test("a timed out DASH probe preserves the query on fallback and retries after both URLs fail", async () => {
  const dash = trailer.replace("preview.m3u8?packagedStreaming=true", "clip.mpd?key=a%2Fb&quality=high");
  const backup = stream.replace("preview.m3u8?packagedStreaming=true", "clip.mpd?key=a%2Fb&quality=high");
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "zh-CN", CMSVideos: [{ VideoPurpose: "Trailer", DASH: dash, PreviewImage: { Uri: poster } }],
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
  }] }] };
  let attempts = 0;
  const app = await open("../App.tsx", {
    platform: "windows", storage, clock: {}, reducedMotion: true,
    network: {
      [catalog]: { body: product },
      [dash]: () => ++attempts === 1 ? { delay: 8000, body: "<MPD></MPD>" } : { status: 404 },
      [backup]: () => attempts === 1 ? { status: 503 } : { body: '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period/></MPD>' },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.wait(5200);
  await app.waitFor("无法播放宣传片。请重试或复制链接。");
  expect(app.shows("id:trailer-video")).toBe(false);
  await app.press("id:trailer-replay");
  await app.waitFor("id:trailer-video");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(backup);
  expect(app.requests().filter(r => /\.(m3u8|mpd)(\?|$)/.test(r.url)).map(r => r.url)).toEqual([dash, backup, dash, backup]);
});

test("a late playlist cannot replace a switched source and a malformed manifest keeps the original URL", async () => {
  const dash = trailer.replace("preview.m3u8", "slow.mpd");
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "zh-CN", CMSVideos: [{ ...clips[0], DASH: dash }],
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
  }] }] };
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, storage, clock: {}, reducedMotion: true,
    network: {
      [catalog]: { body: product }, [trailer]: { status: 404 }, [stream]: { body: "#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=oops\ninvalid.m3u8" },
      [dash]: { delay: 1000, body: '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static"><Period><AdaptationSet contentType="video"><Representation width="640" height="360" bandwidth="600"><BaseURL>late.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>' },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:play-trailer-0");
  await app.press("id:trailer-switch");
  await app.waitFor("id:trailer-video");
  await app.wait(1200);
  expect(app.shows("id:trailer-quality")).toBe(false);
  expect(app.requests().some(r => r.url === stream.replace("preview.m3u8", "slow.mpd"))).toBe(false);
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(stream);
  await app.press("id:trailer-close");
});

test("Windows prefers DASH and keeps the trailer volume when switching to HLS or replaying", async () => {
  const dash = "https://cdn.trailers.xboxservices.com/separate.mpd?packagedStreaming=true";
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "zh-CN", CMSVideos: [{ ...clips[0], DASH: dash }, { ...clips[1], DASH: legacy }],
  }] }] };
  const app = await open("../App.tsx", {
    platform: "windows", width: 1220, height: 800, storage, clock: {}, reducedMotion: true,
    network: { [catalog]: { body: product }, [trailer]: { error: "offline" }, [stream]: { body: mediaPlaylist } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.press("id:copy-trailer-0");
  expect(app.clipboard()).toBe(dash);
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-volume");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(dash);
  await app.drag("label:音量", { x: -31 });
  expect(app.texts()).toContain("75%");
  await app.press("id:trailer-mute");
  expect(app.texts()).toContain("0%");
  expect(app.accessibility("id:trailer-mute")?.name).toBe("取消静音");
  const win = app.window("main");
  const mode = win.state()?.mode;
  const original = app.layout("id:trailer-video")!;
  await app.press("id:trailer-fullscreen");
  expect(win.state()?.mode).toBe("fullScreen");
  expect(app.shows("id:trailer-landscape")).toBe(false);
  expect(app.accessibility("id:trailer-fullscreen")?.name).toBe("退出全屏");
  expect(app.count("id:trailer-video")).toBe(1);
  expect(app.shows("id:trailer-volume")).toBe(false);
  expect(app.layout("id:trailer-video")!.height > original.height).toBe(true);
  await app.keyboard.press("Escape");
  expect(win.state()?.mode).toBe(mode);
  expect(app.layout("id:trailer-video")).toEqual(original);
  expect(app.texts()).toContain("0%");
  app.clock!.pause();
  await app.press("id:trailer-switch");
  expect(app.count("id:trailer-video")).toBe(0);
  await app.clock!.runFor(50);
  expect(app.count("id:trailer-video")).toBe(1);
  expect(app.texts()).toContain("0%");
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(stream);
  await app.press("id:trailer-mute");
  expect(app.texts()).toContain("75%");
  await app.press("id:trailer-replay");
  await app.clock!.runFor(50);
  expect(app.texts()).toContain("75%");
  await app.press("id:trailer-mute");
  await app.drag("label:音量", { x: 31 });
  expect(app.texts()).toContain("25%");
  expect(app.accessibility("id:trailer-mute")?.name).toBe("静音");
  await app.press("id:trailer-close");
  await app.clock!.runFor(50);
  await app.press("id:play-trailer-1");
  expect(app.shows("id:trailer-switch")).toBe(false);
  await app.press("id:trailer-copy");
  expect(app.clipboard()).toBe(clips[1].HLS);
});

test("a failed poster falls back to a screenshot while a separate video track loads, then yields to playback", async () => {
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage, clock: {}, reducedMotion: true,
    network: {
      [catalog]: { body }, [trailer]: { status: 404 },
      [stream]: { body: [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",URI="https://cdn.trailers.xboxservices.com/audio.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=320x180,AUDIO="audio"',
        "https://cdn.trailers.xboxservices.com/video.mp4.m3u8",
      ].join("\n") },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:trailer-poster-0");
  await app.failImages("https://store-images.*/preview.jpg?w=400");
  await app.waitFor("id:trailer-fallback-0");
  expect(app.requests().some(r => r.url === stream)).toBe(false);
  await app.waitFor("id:trailer-frame-0");
  expect(app.requests().filter(r => r.url === stream).length).toBe(1);
  expect(app.requests().some(r => r.url.includes("audio.m3u8"))).toBe(false);
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-video");
  expect(app.count("id:trailer-frame-0")).toBe(0);
  await app.press("id:trailer-close");
  await app.waitUntil(() => !app.shows("id:trailer-viewer"));
  await app.press("id:close");
  await app.wait(1000);
  expect(app.requests().filter(r => r.url === trailer).length).toBe(1);
  expect(app.requests().filter(r => r.url === stream).length).toBe(1);
});

test("a missing poster with no trusted low resolution video track keeps the playable placeholder", async () => {
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [
    { Language: "zh-CN", CMSVideos: [{ VideoPurpose: "trailer", HLS: stream }] },
  ] }] };
  const app = await open("../App.tsx", {
    storage, clock: {}, reducedMotion: true,
    network: {
      [catalog]: { body: product },
      [stream]: { body: [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"',
        '#EXT-X-STREAM-INF:RESOLUTION=320x180,AUDIO="a"',
        "https://cdn.trailers.xboxservices.com.evil.example/preview.mp4.m3u8",
        '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,AUDIO="a"',
        "https://cdn.trailers.xboxservices.com/large.mp4.m3u8",
        "#EXT-X-STREAM-INF:RESOLUTION=320x180",
        "https://cdn.trailers.xboxservices.com/mixed.mp4.m3u8",
      ].join("\n") },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:play-trailer-0");
  await app.wait(1100);
  expect(app.requests().some(r => r.url === stream)).toBe(true);
  expect(app.shows("id:trailer-frame-0")).toBe(false);
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-video");
});

test("translated trailer controls stay visible when a narrow phone rotates", async () => {
  const product = { Products: [{ ProductId: productId, LocalizedProperties: [{
    Language: "en-US", ProductDescription: "Racing in Mexico", CMSVideos: [clips[0], { ...clips[1], DASH: "https://cdn.trailers.xboxservices.com/clip.mpd" }],
  }] }] };
  for (const lang of ["en", "tr"]) {
    const app = await open("../App.tsx", {
      platform: "ios", width: 320, height: 640, safeArea: { top: 24, bottom: 20 },
      storage: { ...storage, testLibrary: JSON.stringify({ ...JSON.parse(storage.testLibrary), lang }) },
      network: {
        [catalog]: { body: product },
        [clips[1].HLS!]: { body: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n/full.m3u8" },
      },
    });
    await app.press("id:game-" + id);
    await app.waitFor("id:trailers");
    await app.press("id:play-trailer-1");
    await app.waitFor("id:trailer-video");
    expect(app.accessibility("id:trailer-video")?.name).toBe(lang === "tr" ? "Fragman 2" : "Trailer 2");
    await app.press("id:trailer-copy");
    expect(app.clipboard()).toBe("https://cdn.trailers.xboxservices.com/full.m3u8");
    await app.press("id:trailer-fullscreen");
    expect(app.shows("id:trailer-landscape")).toBe(true);
    await app.press("id:trailer-fullscreen");
    expect(app.shows("id:trailer-landscape")).toBe(false);
    for (const [width, height] of [[320, 640], [640, 320]]) {
      await app.setViewport(width, height);
      for (const name of ["video", "copy", "quality", "replay", "switch", "mute", "volume", "fullscreen", "close", "cc-toggle"]) {
        const box = app.layout("id:trailer-" + name)!;
        expect(box.width > 0 && box.height > 0 && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
        expect(box.y >= 23 && box.y + box.height <= height - 19).toBe(true);
      }
    }
    await app.press("id:trailer-close");
    await app.waitUntil(() => !app.shows("id:trailer-viewer"));
    expect(app.shows("id:game-description")).toBe(true);
  }
});

test("media can retry on mobile without blocking the rest of the game details", async () => {
  let attempts = 0;
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 740, safeArea: { top: 35, bottom: 48 }, storage,
    network: { [catalog]: () => ++attempts === 1 ? { status: 400 } : { body }, [trailer]: { body: mediaPlaylist } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:media-retry");
  expect(app.shows("id:mark-later")).toBe(true);
  await app.press("id:media-retry");
  await app.waitFor("id:screenshot-1");
  await app.press("id:screenshot-1");
  await app.waitFor("id:screenshot-full");
  for (const name of ["full", "next", "previous", "close"]) {
    const box = app.layout("id:screenshot-" + name)!;
    expect(box.width > 0 && box.x >= 0 && box.x + box.width <= 361).toBe(true);
    expect(box.y >= 34 && box.y + box.height <= 693).toBe(true);
  }
  await app.failImages("https://store-images.*/first");
  await app.press("id:screenshot-previous");
  await app.waitFor("id:screenshot-full");
  await app.failImages("https://store-images.*/first?w=1280");
  await app.waitFor("id:screenshot-retry");
  expect(app.shows("id:screenshot-preview")).toBe(true);
  await app.press("id:screenshot-next");
  await app.waitFor("id:screenshot-full");
  await app.press("id:screenshot-close");
  await app.press("id:play-trailer-0");
  await app.waitFor("id:trailer-video");
  for (const name of ["video", "replay", "copy", "mute", "volume", "fullscreen", "close", "cc-toggle"]) {
    const box = app.layout("id:trailer-" + name)!;
    expect(box.width > 0 && box.x >= 0 && box.x + box.width <= 361).toBe(true);
    expect(box.y >= 34 && box.y + box.height <= 693).toBe(true);
  }
  await app.press("id:trailer-fullscreen");
  expect(app.shows("id:trailer-replay")).toBe(false);
  expect(app.shows("id:trailer-landscape")).toBe(true);
  await app.setViewport(740, 360);
  const video = app.layout("id:trailer-video")!;
  expect([video.width, video.height]).toEqual([740, 360]);
  expect(app.layout("id:trailer-fullscreen")!.y >= 35).toBe(true);
  const fullscreenCC = app.layout("id:trailer-cc-toggle")!;
  expect(fullscreenCC.width > 0 && fullscreenCC.x >= 0 && fullscreenCC.x + fullscreenCC.width <= 740).toBe(true);
  expect(fullscreenCC.y >= 35 && fullscreenCC.y + fullscreenCC.height <= 312).toBe(true);
  await app.press("id:trailer-fullscreen");
  expect(app.accessibility("id:trailer-fullscreen")?.name).toBe("进入全屏");
  expect(app.shows("id:trailer-landscape")).toBe(false);
  await app.press("id:trailer-fullscreen");
  await app.back();
  expect(app.shows("id:trailer-landscape")).toBe(false);
  expect(app.shows("id:trailer-close")).toBe(true);
  expect(app.requests().filter(r => r.url === trailer).length).toBe(1);
  await app.press("id:trailer-close");
  await app.waitUntil(() => !app.shows("id:trailer-viewer"));
  await app.press("id:close");
  expect(attempts).toBe(2);
});

test("Android details can open and zoom the cover and store screenshots", async () => {
  const library = JSON.parse(storage.testLibrary);
  library.games[0].img = "https://store-images.s-microsoft.com/cover";
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 740, safeArea: { top: 35, bottom: 48 },
    storage: { testLibrary: JSON.stringify(library) }, network: { [catalog]: { body } },
  });
  await app.press("id:game-" + id);
  await app.press("id:details-cover");
  await app.waitFor("id:cover-full");
  await app.press("id:cover-zoom-in");
  await app.waitFor("150%");
  await app.press("id:cover-zoom-out");
  await app.waitFor("100%");
  await app.press("id:cover-close");

  await app.press("id:screenshot-0");
  await app.waitFor("id:screenshot-full");
  await app.press("id:screenshot-zoom-in");
  await app.waitFor("150%");
  await app.press("id:screenshot-next");
  await app.waitFor("100%");
  expect(app.accessibility("id:screenshot-full")?.name).toBe("截图 2 / 2");
  await app.back();
  expect(app.shows("id:screenshot-viewer")).toBe(false);
  expect(app.shows("id:close")).toBe(true);
});

for (const platform of ["ios", "android"] as const) {
  test(`${platform} switches screenshots with horizontal swipes without disrupting zoom`, async () => {
    const screenshots = { Products: [{ ProductId: productId, LocalizedProperties: [{
      Language: "zh-Hans", Images: [shot("first"), shot("second"), shot("third")],
    }] }] };
    const app = await open("../App.tsx", {
      platform, width: 360, height: 740, safeArea: { top: 35, bottom: 48 },
      storage, network: { [catalog]: { body: screenshots } },
    });
    await app.press("id:game-" + id);
    await app.waitFor("id:screenshot-1");
    await app.press("id:screenshot-0");
    await app.waitFor("id:screenshot-full");
    const name = () => app.accessibility("id:screenshot-full")?.name;

    await app.drag("id:screenshot-full", { x: -120 });
    expect(name()).toBe("截图 2 / 3");
    await app.drag("id:screenshot-full", { x: -120 });
    expect(name()).toBe("截图 3 / 3");
    await app.drag("id:screenshot-full", { x: -120 });
    expect(name()).toBe("截图 1 / 3");
    await app.drag("id:screenshot-full", { x: 120 });
    expect(name()).toBe("截图 3 / 3");
    await app.drag("id:screenshot-full", { x: 120 });
    expect(name()).toBe("截图 2 / 3");
    await app.drag("id:screenshot-full", { x: 120 });
    expect(name()).toBe("截图 1 / 3");
    await app.drag("id:screenshot-full", { x: -20 });
    expect(name()).toBe("截图 1 / 3");
    await app.drag("id:screenshot-full", { y: 100 });
    expect(name()).toBe("截图 1 / 3");

    await app.press("id:screenshot-zoom-in");
    await app.waitFor("150%");
    await app.drag("id:screenshot-full", { x: -120 });
    expect(name()).toBe("截图 1 / 3");
    expect(app.shows("150%")).toBe(true);
    await app.press("id:screenshot-zoom-out");
    await app.waitFor("100%");
    await app.drag("id:screenshot-full", { x: -120 });
    expect(name()).toBe("截图 2 / 3");
  });
}

test("phone image viewers fill the screen, place navigation on the sides and follow landscape rotation", async () => {
  const app = await open("../App.tsx", {
    platform: "android", width: 360, height: 740, safeArea: { top: 35, bottom: 48 },
    storage, network: { [catalog]: { body } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:screenshot-1");
  await app.press("id:screenshot-0");
  await app.waitFor("id:screenshot-full");
  expect(app.shows("id:screenshot-orientation")).toBe(true);
  const image = app.layout("id:screenshot-full")!;
  expect(image.height > 600).toBe(true);
  expect(image.y >= 34 && image.y + image.height <= 693).toBe(true);
  const previous = app.layout("id:screenshot-previous")!;
  const next = app.layout("id:screenshot-next")!;
  const close = app.layout("id:screenshot-close")!;
  const zoom = app.layout("id:screenshot-zoom-in")!;
  expect(previous.width >= 44 && previous.height >= 44).toBe(true);
  expect(previous.x < 40 && next.x + next.width > 320).toBe(true);
  expect(Math.abs(previous.y + previous.height / 2 - next.y - next.height / 2) < 1).toBe(true);
  expect(close.x > 280 && close.y < 100).toBe(true);
  expect(zoom.y + zoom.height > 600).toBe(true);
  await app.setViewport(740, 360);
  await app.press("id:screenshot-next");
  await app.waitFor("id:screenshot-full");
  expect(app.accessibility("id:screenshot-full")?.name).toBe("截图 2 / 2");
  const landscape = app.layout("id:screenshot-full")!;
  expect(landscape.width).toBe(740);
  expect(Math.abs(landscape.height - 277) <= 1).toBe(true);
  for (const name of ["full", "previous", "next", "close", "zoom-in", "zoom-out"]) {
    const box = app.layout("id:screenshot-" + name)!;
    expect(box.width > 0 && box.height > 0 && box.x >= 0 && box.x + box.width <= 741).toBe(true);
    expect(box.y >= 34 && box.y + box.height <= 360 - 48 + 1).toBe(true);
  }
  await app.press("id:screenshot-close");
  expect(app.shows("id:screenshot-orientation")).toBe(false);
});

const description = "探索墨西哥的开放世界。".repeat(28);
const refreshCatalog = { body: { Products: [{ ProductId: productId, LocalizedProperties: [{
  Language: "zh-Hans", ProductDescription: description,
  Images: [
    { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
    { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
  ],
  CMSVideos: Array.from({ length: 5 }, (_, i) => ({ VideoPurpose: "trailer", Uri: legacy + "/" + i })),
}] }] } };

test("expanded store media stays open while scores refresh", async () => {
  const games = [
    ...JSON.parse(storage.testLibrary).games,
    ...Array.from({ length: 20 }, (_, i) => ({ id: "m:" + i, name: "Title " + i, source: "manual" })),
  ];
  let searches = 0;
  const app = await open("../App.tsx", {
    width: 1220, height: 800,
    storage: { testLibrary: JSON.stringify({ lang: "zh-CN", settings: { online: true }, games }) },
    network: {
      [catalog]: refreshCatalog,
      "GET https://backend.metacritic.com/*/search/*": () => ({
        delay: ++searches <= 5 ? 3500 : 500,
        body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] },
      }),
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.waitUntil(() => searches > 0 && app.shows("id:sync-progress"));
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  const collapsed = app.layout("id:game-description")!.height;
  await app.press("id:description-toggle");
  expect(app.layout("id:game-description")!.height > collapsed).toBe(true);
  const top = app.layout("id:game-description")!.y;
  await app.scroll("id:game-description", 150);
  const scrolled = app.layout("id:game-description")!.y;
  expect(scrolled < top).toBe(true);
  const trailerX = () => app.layout("id:copy-trailer-1")!.x;
  const left = trailerX();
  await app.scroll("id:trailers", 130);
  const offset = trailerX();
  expect(offset < left).toBe(true);
  const saved = () => Object.keys(JSON.parse(app.storage().testLibrary || "{}").mc || {}).length;
  const before = saved();
  await app.waitUntil(() => saved() > before && app.shows("id:sync-progress"), { timeout: 10000 });
  const expectExpandedMedia = () => {
    expect(app.layout("id:game-description")?.y).toBe(scrolled);
    expect(app.texts()).toContain(description);
    expect(trailerX()).toBe(offset);
    expect(app.requests().filter(request => request.url.includes("displaycatalog.")).length).toBe(1);
  };
  expectExpandedMedia();
  await app.waitUntil(() => !app.shows("id:sync-progress"));
  expect(saved() > before).toBe(true);
  expectExpandedMedia();
});

test("manual score refresh preserves an unsaved match and expanded description", async () => {
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage,
    network: {
      [catalog]: refreshCatalog,
      "GET https://backend.metacritic.com/*/search/*": {
        delay: 1000,
        body: { components: [{ meta: { componentName: "search" }, data: { items: [] } }] },
      },
      "GET https://howlongtobeat.com/*": { status: 403 },
    },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  await app.press("id:description-toggle");
  await app.press("id:mark-later");
  await app.type("id:note", "next");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).marks?.[id]?.note === "next");
  expect(app.texts()).toContain(description);
  await app.press("修正匹配");
  await app.type("id:match", "draft only");
  await app.waitUntil(() => app.value("id:match") === "draft only");
  await app.press("刷新评分");
  await app.waitUntil(() => app.shows("id:sync-progress"));
  expect(app.value("id:match")).toBe("draft only");
  await app.waitUntil(() => !app.shows("id:sync-progress") && !!JSON.parse(app.storage().testLibrary).mc?.[id]);
  expect(app.value("id:match")).toBe("draft only");
  expect(app.texts()).toContain(description);
  expect(app.requests().filter(request => request.url.includes("displaycatalog.")).length).toBe(1);
});

test("missing screenshots and trailers fall back to the nearby locale before English", async () => {
  const cover = (name: string) => ({ ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/" + name + ".png" });
  const shot = (name: string) => ({ ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/" + name + ".png" });
  const hero = (caption: string, name: string) => ({ VideoPurpose: "HeroTrailer", Caption: caption,
    HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/" + name + ".m3u8" });
  const local = { Language: "zh-Hans", ProductDescription: "简体介绍", Images: [cover("local-cover")] };
  const nearby = { Language: "zh-Hant", Images: [cover("nearby-cover"), shot("nearby-1"), shot("nearby-2")],
    CMSVideos: [hero("繁體預告", "nearby")] };
  const english = { Language: "en-US", Images: [cover("english-cover"), shot("english-1")],
    CMSVideos: [hero("English trailer", "english")] };
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage,
    network: { [catalog]: request => {
      if (request.url.includes("languages=zh-tw")) {
        return { body: { Products: [{ ProductId: productId, LocalizedProperties: [nearby] }] } };
      }
      if (request.url.includes("languages=en-us,")) {
        return { body: { Products: [{ ProductId: productId, LocalizedProperties: [english] }] } };
      }
      return { body: { Products: [{ ProductId: productId, LocalizedProperties: [local] }] } };
    } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.texts().join(" ")).toContain("简体介绍");
  expect(app.shows("id:screenshot-1")).toBe(true);
  expect(app.accessibility("id:screenshot-1")?.name).toBe("截图 2 / 2");
  expect(app.shows("繁體預告")).toBe(true);
  expect(app.shows("English trailer")).toBe(false);
  const locales = app.requests().filter(request => request.url.includes("displaycatalog."))
    .map(request => request.url.split("languages=")[1]?.split(",")[0]);
  expect(locales).toEqual(["zh-cn", "zh-tw"]);
});

test("English media is used when neither the local nor nearby locale has any", async () => {
  const cover = (name: string) => ({ ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/" + name + ".png" });
  const shot = (name: string) => ({ ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/" + name + ".png" });
  const local = { Language: "zh-Hans", ProductDescription: "简体介绍", Images: [cover("local-cover")] };
  const english = { Language: "en-US", Images: [cover("english-cover"), shot("english-1")],
    CMSVideos: [{ VideoPurpose: "trailer", Caption: "English trailer",
      HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/english.m3u8" }] };
  const app = await open("../App.tsx", {
    width: 1220, height: 800, storage,
    network: { [catalog]: request => {
      if (request.url.includes("languages=zh-tw")) return { body: { Products: [] } };
      if (request.url.includes("languages=en-us,")) {
        return { body: { Products: [{ ProductId: productId, LocalizedProperties: [english] }] } };
      }
      return { body: { Products: [{ ProductId: productId, LocalizedProperties: [local] }] } };
    } },
  });
  await app.press("id:game-" + id);
  await app.waitFor("id:game-description");
  expect(app.texts().join(" ")).toContain("简体介绍");
  expect(app.shows("id:screenshot-0")).toBe(true);
  expect(app.shows("English trailer")).toBe(true);
  const locales = app.requests().filter(request => request.url.includes("displaycatalog."))
    .map(request => request.url.split("languages=")[1]?.split(",")[0]);
  expect(locales).toEqual(["zh-cn", "zh-tw", "en-us"]);
});
