import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { auth, catalog, collections, owned, productId, titleHistory } from "./fixtures/xbox";

const size = { width: 1200, height: 820 };
const products = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const at = Date.UTC(2026, 11, 29);
const storage = { testLibrary: JSON.stringify({ lang: "en", view: "later", games: [{ id: "one", name: "Track", productId, source: "manual" }],
  marks: { one: { later: at } }, mc: { one: { status: "ok", genres: [], ts: at } }, hltb: { one: { status: "ok", ts: at } } }) };
const offer = (price: number) => ({ body: { productSummaries: [{ productId, preferredSkuId: "0010", specificPrices: { purchaseable: [
  { skuId: "0010", eligibilityInfo: { eligibility: "None" }, availabilityActions: ["Purchase"], listPrice: price, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z" },
] } }] } });

test("a watch is independent of Play later, preserves price drops on failure and survives offline restart", async () => {
  let price = 19.99;
  const app = await open("../App.tsx", { ...size, clock: { time: at }, storage, network: {
    [catalog]: { body: { Products: [] } }, [products]: () => price < 0 ? { status: 503 } : offer(price),
  } });
  await app.waitFor("id:discover");
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.press("id:game-one");
  await app.press("id:wish-" + productId);
  await app.waitUntil(() => saved().wishlist?.[productId]?.regions.US?.prices.length === 1);
  await app.press("id:close");
  await app.press("id:discover");
  await app.waitFor("id:discover-wishlist");
  await app.press("id:discover-wishlist");
  await app.waitFor("id:watch-" + productId);
  price = 0;
  await app.press("id:wish-refresh");
  await app.waitFor("id:drop-dot");
  await app.press("id:watch-manage-" + productId);
  await app.press("id:history-" + productId);
  expect(saved().wishlist[productId].regions.US.prices.map((row: number[]) => row[1])).toEqual([19.99, 0]);
  price = -1;
  await app.press("id:wish-refresh");
  await app.waitFor("Some prices could not be updated. Previous records were kept.");
  await app.press("id:library");
  await app.waitFor("id:game-one");
  expect(saved().view).toBe("later");
  expect(saved().marks.one.later).toBe(at);
  const offline = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({ ...saved(), settings: { online: false } }) } });
  await offline.waitFor("id:discover");
  await offline.press("id:discover");
  await offline.waitFor("id:discover-wishlist");
  await offline.press("id:discover-wishlist");
  await offline.waitFor("id:watch-" + productId);
  expect(offline.enabled("id:wish-refresh")).toBe(false);
  expect(offline.requests()).toEqual([]);
  offline.onDialog(d => d.buttons[1]);
  await offline.press("id:watch-manage-" + productId);
  await offline.press("id:wish-" + productId);
  await offline.waitFor("Add games from Store search or game details.");
  expect(JSON.parse(offline.storage().testLibrary).wishlist).toEqual({});
});

test("a delayed watch refresh cannot recreate a removed product", async () => {
  const app = await open("../App.tsx", { ...size, clock: { time: at }, storage: { testLibrary: JSON.stringify({ lang: "en",
    wishlist: { [productId]: { title: "Track", prices: [], checked: 0 } } }) }, network: { [products]: { ...offer(12), delay: 4000 } } });
  await app.waitFor("id:discover");
  app.clock!.pause();
  await app.waitUntil(() => app.requests().some(r => r.url.includes("emerald.xboxservices.com")));
  await app.press("id:discover");
  await app.waitFor("id:discover-wishlist");
  await app.press("id:discover-wishlist");
  await app.press("id:watch-manage-" + productId);
  await app.press("id:wish-" + productId);
  await app.waitFor("Add games from Store search or game details.");
  await app.clock!.runFor(4100);
  expect(JSON.parse(app.storage().testLibrary).wishlist).toEqual({});
});

test("a reported outage is distinguished from an unavailable status service", async () => {
  let outage = true;
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: '{"lang":"en"}' }, network: {
    ...auth, ...owned, [collections]: { status: 403 },
    "GET https://xnotify.xboxlive.com/servicestatusv6/US/en-US": () => outage ? { body:
      "<ServiceStatus><Status><Overall><State>Limited</State><LastUpdated>2026-12-29T07:13:14Z</LastUpdated></Overall></Status><CoreServices><Category><Name>Account</Name><Status><Name>Limited</Name></Status></Category></CoreServices></ServiceStatus>" } : { status: 503 },
  } });
  await app.waitFor("id:discover");
  await app.press("Connect with Xbox");
  await app.waitFor("id:check-xbox");
  await app.press("id:check-xbox");
  await app.waitFor("Xbox reports a disruption");
  expect(app.shows("Limited")).toBe(true);
  outage = false;
  await app.press("id:health-refresh");
  await app.waitFor("Could not check Xbox status. An outage cannot be confirmed.");
  expect(app.shows("Limited")).toBe(false);
});

test("reviews are requested on demand, filtered by stars and independent from Store support", async () => {
  const app = await open("../App.tsx", { ...size, clock: { time: at }, storage, network: {
    [catalog]: { body: { Products: [] } }, [products]: offer(49.99),
    "GET https://emerald.xboxservices.com/xboxcomfd/ratingsandreviews/*": request => {
      const one = request.url.includes("starFilter=1");
      return { body: { totalReviews: one ? 1 : 6, ratingsSummary: { star1Count: 3, star2Count: 2, star3Count: 0, star4Count: 3, star5Count: 4 },
        reviews: [{ productId, rating: one ? 1 : 5, reviewText: one ? "Needs fixes" : "Great game" }] } };
    },
    "GET https://storeedgefd.dsx.mp.microsoft.com/*": { body: { Payload: { ProductId: productId, XboxXpa: true,
      DeveloperName: "Studio", SupportUris: [{ Uri: "javascript:alert()" }] } } },
  } });
  await app.waitFor("id:discover");
  await app.press("id:game-one");
  expect(app.requests().some(r => r.url.includes("ratingsandreviews"))).toBe(false);
  await app.press("id:show-reviews");
  await app.waitFor("Great game");
  await app.press("id:reviews-star-1");
  await app.waitFor("Needs fixes");
  expect(app.shows("Great game")).toBe(false);
  await app.press("id:show-support");
  await app.waitFor("Xbox Play Anywhere");
  expect(app.shows("Support ↗")).toBe(false);
});

test("Store support avoids repeated details while preserving links and missing or different information", async () => {
  const website = "https://studio.example/game";
  const support = "https://studio.example/support";
  const privacy = "https://studio.example/privacy";
  const detail = { body: { Payload: { ProductId: productId, DeveloperName: "Studio", PublisherName: "Label",
    AppWebsiteUrl: website, SupportUris: [{ Uri: support }], PrivacyUrl: privacy } } };
  const media = { body: { Products: [{ ProductId: productId, LocalizedProperties: [{ Language: "en-US",
    ProductDescription: "Store description", PublisherWebsiteUri: website }] }] } };
  const saved = JSON.parse(storage.testLibrary);
  saved.games[0].developer = "Studio";
  saved.games[0].publisher = "Label";
  saved.wishlist = { [productId]: { title: "Track", regions: {} } };
  const app = await open("../App.tsx", { ...size, clock: { time: at }, storage: { testLibrary: JSON.stringify(saved) }, network: {
    [catalog]: media, [products]: offer(49.99), "GET https://storeedgefd.dsx.mp.microsoft.com/*": detail,
  } });
  await app.waitFor("id:discover");
  await app.press("id:game-one");
  await app.waitFor("id:official-website");
  expect(app.requests().some(request => request.url.includes("storeedgefd.dsx.mp.microsoft.com"))).toBe(false);
  await app.press("id:show-support");
  await app.waitFor("Support ↗");
  expect(app.texts().filter(text => text === "Studio").length).toBe(1);
  expect(app.texts().filter(text => text === "Label").length).toBe(1);
  expect(app.shows("text:Developer · Studio")).toBe(false);
  expect(app.shows("text:Publisher · Label")).toBe(false);
  expect(app.shows("text:Official website ↗")).toBe(false);
  expect(app.shows("Privacy policy ↗")).toBe(true);
  await app.press("Support ↗");
  await app.press("Privacy policy ↗");
  expect(app.openedUrls()).toContain(support);
  expect(app.openedUrls()).toContain(privacy);

  await app.press("id:close");
  await app.press("id:discover");
  await app.waitFor("id:discover-wishlist");
  await app.press("id:discover-wishlist");
  await app.waitFor("id:watch-open-" + productId);
  await app.press("id:watch-open-" + productId);
  await app.waitFor("id:official-website");
  await app.press("id:show-support");
  await app.waitFor("Support ↗");
  expect(app.shows("text:Developer · Studio")).toBe(true);
  expect(app.shows("text:Publisher · Label")).toBe(true);
  expect(app.shows("text:Official website ↗")).toBe(false);

  const fallback = JSON.parse(storage.testLibrary);
  fallback.games[0].developer = "Different studio";
  const otherWebsite = "https://other.example/game";
  let recovered = false;
  const missing = await open("../App.tsx", { ...size, clock: { time: at }, storage: { testLibrary: JSON.stringify(fallback) }, network: {
    [catalog]: () => recovered ? { body: { Products: [{ ProductId: productId, LocalizedProperties: [{ Language: "en-US",
      ProductDescription: "Recovered description", PublisherWebsiteUri: otherWebsite }] }] } } : { status: 503 },
    [products]: offer(49.99), "GET https://storeedgefd.dsx.mp.microsoft.com/*": detail,
  } });
  await missing.waitFor("id:discover");
  await missing.press("id:game-one");
  await missing.waitFor("id:media-retry");
  await missing.press("id:show-support");
  await missing.waitFor("Support ↗");
  expect(missing.shows("text:Different studio")).toBe(true);
  expect(missing.shows("text:Developer · Studio")).toBe(true);
  expect(missing.shows("text:Publisher · Label")).toBe(true);
  expect(missing.shows("text:Official website ↗")).toBe(true);
  expect(missing.shows("Privacy policy ↗")).toBe(true);
  recovered = true;
  await missing.press("id:media-retry");
  await missing.waitFor("id:official-website");
  expect(missing.shows("text:Official website ↗")).toBe(true);
  await missing.press("Official website ↗");
  await missing.press("id:official-website");
  expect(missing.openedUrls()).toContain(website);
  expect(missing.openedUrls()).toContain(otherWebsite);
});

test("the phone discovery tabs expose the wishlist offline without contacting Xbox", async () => {
  const app = await open("../App.tsx", { width: 360, height: 720, platform: "android", storage: {
    testLibrary: JSON.stringify({ lang: "en", settings: { online: false } }),
  } });
  await app.waitFor("id:discover");
  await app.press("id:discover");
  await app.waitFor(english["leaving.offline"]);
  await app.scroll("id:discover-navigation", 500);
  await app.press("id:discover-wishlist");
  await app.waitFor(english["wish.empty"]);
  expect(app.requests()).toEqual([]);
});

const live = {
  ...auth, ...owned,
  "GET https://profile.xboxlive.com/*": { body: { profileUsers: [{ id: "456", settings: [
    { id: "Gamertag", value: "RaceFan" }, { id: "Gamerscore", value: "420" }, { id: "Bio", value: "Rally driver" },
  ] }] } },
  "GET https://userpresence.xboxlive.com/*": { body: { xuid: "456", state: "Online", devices: [{ type: "PC",
    titles: [{ name: "Speed", id: 42, state: "active", activity: { richPresence: "Lap 2" } }] }] } },
};
const englishUser = { testLibrary: JSON.stringify({ lang: "en", settings: { online: true } }) };

test("private activity stays on the active account, uses the Live ticket and is forgotten on sign-out", async () => {
  const url = "https://gameclipscontent-d3017.xboxlive.com/race.mp4?sig=temporary";
  const app = await open("../App.tsx", { ...size, storage: englishUser, network: {
    ...live, [titleHistory]: { body: { titles: [{ titleId: 42, type: "Game", name: "Speed", devices: ["PC"] }] } },
    "GET https://peoplehub.xboxlive.com/*": req => req.url.includes("recentplayers") ? { status: 403 } :
      { body: { people: [{ gamertag: req.url.includes("playedTitle(42)") ? "CoDriver" : "Pilot", presenceState: "Online" }] } },
    "GET https://gameclipsmetadata.xboxlive.com/users/me/titles/42/clips*": { body: {
      gameClips: [{ xuid: "456", titleId: 42, titleName: "Race clip", userCaption: "Finish", gameClipUris: [{ uri: url }] }],
    } },
    "GET https://screenshotsmetadata.xboxlive.com/users/me/screenshots*": { body: {
      screenshots: [{ xuid: "456", titleName: "Photo finish", screenshotUris: [{ uri: "https://example.test/image" }] }],
    } },
  } });
  await app.waitFor("id:discover");
  await app.waitFor("Connect with Xbox");
  await app.press("Connect with Xbox");
  await app.waitFor("Speed · Lap 2 · PC");
  expect(app.shows("420 G")).toBe(true);
  expect(app.requests().some(r => r.url.includes("peoplehub"))).toBe(false);
  await app.press("id:game-t:42");
  await app.press("id:social-played");
  await app.waitFor("CoDriver");
  await app.press("id:social-clips");
  await app.waitFor("Race clip");
  await app.press("label:Race clip · Finish");
  expect(app.openedUrls()).toContain(url);
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("id:settings-community");
  await app.waitFor("Rally driver");
  await app.press("id:social-recent");
  await app.waitFor(english["social.restricted"]);
  await app.press("id:social-friends");
  await app.waitFor("Pilot");
  await app.press("id:social-screenshots");
  await app.waitFor(english["social.unavailable"]);
  const privateCalls = app.requests().filter(r => /peoplehub|metadata\.xboxlive|profile\.xboxlive|userpresence/.test(r.url));
  expect(privateCalls.every(r => Object.values(r.headers).includes("XBL3.0 x=live;live-token"))).toBe(true);
  expect(/RaceFan|CoDriver|Pilot|temporary|Rally driver/.test(app.storage().testLibrary)).toBe(false);
  await app.press("id:settings-tool-back");
  await app.waitFor("Sign out");
  await app.press("Sign out");
  await app.waitFor(english["auth.signedOut"]);
  expect(app.shows("id:player-card")).toBe(false);
  expect(app.shows("Photo finish")).toBe(false);
});

test("each console uses its own installs and storage, and history merging is explicit and does not grant a license", async () => {
  const ok = { errorCode: "OK" };
  const app = await open("../App.tsx", { ...size, storage: englishUser, network: {
    ...live,
    "GET https://xccs.xboxlive.com/lists/devices?*": { body: { status: ok, result: [
      { id: "A", name: "Den", consoleType: "XboxOne" }, { id: "B", name: "Lounge", consoleType: "XboxSeries" },
    ] } },
    "GET https://xccs.xboxlive.com/lists/installedApps?*": req => ({ body: { status: ok, result: req.url.endsWith("=A") ?
      [{ isGame: true, oneStoreProductId: productId, name: "Racing" }] : [{ isGame: true, titleId: 72, name: "Loaned" }] } }),
    "GET https://xccs.xboxlive.com/lists/storageDevices?*": req => req.url.endsWith("=A") ? { body: { status: ok,
      result: [{ storageDeviceName: "Internal", totalSpaceBytes: 500e9, freeSpaceBytes: 100e9 }] } } : { status: 403 },
    "GET https://achievements.xboxlive.com/users/xuid(456)/history/titles*": req => req.url.includes("continuationToken=a%2Bb") ?
      { body: { titles: [{ titleId: 72, earnedAchievements: 1, currentGamerscore: 20 }] } } :
      { body: { titles: [], pagingInfo: { continuationToken: "a+b" } } },
    "POST https://titlehub.xboxlive.com/*": { body: { titles: [{ titleId: 72, name: "Loaned", type: "Game", devices: ["XboxOne"],
      productId: "9NBFGKQLMV33", displayImage: "https://images.xbox.com/test", stats: { minutesPlayed: 33 }, achievement: { totalAchievements: 9 } }] } },
  } });
  await app.waitFor("id:discover");
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:library-tools");
  await app.press("id:tool-installs");
  await app.waitFor("id:installs-game-0");
  expect(app.accessibility("id:installs-game-0")?.name).toBe("Forza");
  expect(app.texts().join(" ")).toContain("Internal");
  await app.press("id:installs-console-1");
  await app.waitFor("Loaned");
  expect(app.shows(english["installs.noStorage"])).toBe(true);
  expect(app.texts().join(" ").includes("Internal")).toBe(false);
  await app.press("id:settings");
  await app.press("id:settings-history");
  await app.waitUntil(() => app.enabled("id:history-scan"));
  await app.press("id:history-scan");
  await app.waitFor("id:history-entry-t:72");
  await app.press("id:settings-tool-back");
  await app.press("id:settings-history");
  expect(app.shows("id:history-save")).toBe(false);
  expect(saved().games.length).toBe(1);
  await app.press("id:history-scan");
  await app.waitFor("id:history-entry-t:72");
  await app.press("id:history-save");
  await app.waitFor(english["historyAudit.saved"]);
  const entry = saved().games.find((g: { id: string }) => g.id === "t:72");
  expect([entry.owned, entry.ach.cur, entry.ach.total, entry.minutes]).toEqual([false, 1, 9, 33]);
  await app.press("id:close");
  await app.press("id:library");
  await app.waitFor("id:game-t:72");
});
