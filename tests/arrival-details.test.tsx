import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { catalog } from "./fixtures/xbox";

const feed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const firstId = "9NQPJ4M6SMDF", secondId = "9P54Q8W3TF4W";
const start = Date.parse("2027-01-01T12:00:00Z");
const trailer = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/upcoming.m3u8";
const catalogUrl = "GET https://catalog.gamepass.com/sigls/v3*";
const productUrl = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const storage = { testLibrary: JSON.stringify({
  lang: "en", settings: { online: true }, games: [{ id: "owned", name: "Owned Game", source: "manual", owned: true }],
  mc: { owned: { status: "ok", genres: [], ts: start } }, hltb: { owned: { status: "ok", ts: start } },
}), "gamepass.leaving.US.en-US.v1": JSON.stringify({ console: [], pc: [], exitDates: {}, plans: {}, titles: {},
  detailsFailed: false, checkedAt: start }) };
const products = { productSummaries: [
  { productId: firstId, title: "Upcoming Port", releaseDate: "2023-01-01T00:00:00Z", availableOn: ["XboxSeriesX", "PC"],
    passMetadataByPassProductId: { CFQ7TTC0KHS0: { entryDateUTC: "2027-01-03T12:00:00Z" },
      CFQ7TTC0KGQ8: { entryDateUTC: "2027-01-03T12:00:00Z" } } },
  { productId: secondId, title: "Second Game", availableOn: ["XboxSeriesX"],
    passMetadataByPassProductId: { CFQ7TTC0KHS0: { entryDateUTC: "2027-01-04T12:00:00Z" } } },
] };
const media = (id: string, description: string) => ({ Products: [{
  ProductId: id,
  Properties: { Attributes: [{ Name: "Capability4k" }] },
  MarketProperties: [{ OriginalReleaseDate: "2024-06-04T00:00:00Z", ContentRatings: [
    { RatingSystem: "ESRB", RatingId: "ESRB:T" },
  ] }],
  LocalizedProperties: [{ Language: "en-US", ProductDescription: description,
    Images: [
      { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
      { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
    ],
    CMSVideos: [{ VideoPurpose: "trailer", Caption: "Official Trailer", HLS: trailer,
      PreviewImage: { Uri: "//store-images.s-microsoft.com/preview.png" } }],
  }],
}] });
const feeds = (url: string) => ({ body: [{ siglId: feed },
  ...(url.includes("platformContext=pc") ? [] : [{ id: firstId }, { id: secondId }])] });

test("public upcoming details show store media without adding the game to the library", async () => {
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, reducedMotion: true,
    clock: { time: start }, storage, network: {
      [catalogUrl]: request => feeds(request.url), [productUrl]: { body: products },
      [catalog]: { body: media(firstId, "The first upcoming game description.") },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-open-" + firstId);
  await app.press("id:arrival-open-" + firstId);
  await app.waitFor("id:game-description");
  expect(app.shows("id:catalog-details")).toBe(true);
  expect(app.shows("The first upcoming game description.")).toBe(true);
  expect(app.shows("id:screenshot-0")).toBe(true);
  expect(app.shows("id:play-trailer-0")).toBe(true);
  expect(app.shows("id:store-facts")).toBe(true);
  const text = app.texts().join(" ");
  for (const value of ["Upcoming Port", "Xbox Series X|S", "PC", "Jun 4, 2024", "4K", "ESRB T", english["app.xboxStore"]]) {
    expect(text).toContain(value);
  }
  expect(app.requests().some(request => request.url.includes("displaycatalog.") && request.url.includes(firstId))).toBe(true);
  expect(app.requests().some(request => request.url === trailer)).toBe(false);
  for (const id of ["current-store", "details-purchase", "mark-later", "mark-played", "rate-1", "note", "hide"]) {
    expect(app.shows("id:" + id)).toBe(false);
  }
  expect(app.shows("Metacritic")).toBe(false);
  expect(app.shows("HowLongToBeat")).toBe(false);
  const panel = app.layout("id:catalog-details")!;
  expect(panel.width > 0 && panel.x >= 0 && panel.x + panel.width <= 360).toBe(true);
  await app.press("label:" + english["app.xboxStore"]);
  expect(app.openedUrls()).toContain("https://www.microsoft.com/en-us/store/productId/" + firstId);
  await app.press("id:close");
  expect(app.shows("id:catalog-details")).toBe(false);
  expect(app.shows("id:arrival-open-" + firstId)).toBe(true);
  expect(app.requests().some(request => /metacritic\.com|howlongtobeat\.com|purchase\.mp\.microsoft\.com/.test(request.url))).toBe(false);
  expect(JSON.parse(app.storage().testLibrary).games.map((game: { id: string }) => game.id)).toEqual(["owned"]);
});

test("upcoming media can retry and a second product never shows the first description", async () => {
  let firstAttempts = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, reducedMotion: true,
    clock: { time: start }, storage, network: {
      [catalogUrl]: request => feeds(request.url), [productUrl]: { body: products },
      [catalog]: request => {
        if (request.url.includes(firstId)) {
          return ++firstAttempts === 1 ? { status: 400 } : { body: media(firstId, "First game only.") };
        }
        return { body: media(secondId, "Second game only.") };
      },
    } });
  await app.press("id:stats");
  await app.press("id:stats-pass-arrivals");
  await app.waitFor("id:arrival-open-" + firstId);
  await app.press("id:arrival-open-" + firstId);
  await app.waitFor("id:media-retry");
  await app.press("id:media-retry");
  await app.waitFor("First game only.");
  expect(firstAttempts).toBe(2);
  await app.press("id:close");
  await app.press("id:arrival-open-" + secondId);
  await app.waitFor("Second game only.");
  expect(app.shows("First game only.")).toBe(false);
  expect(app.requests().some(request => request.url.includes("displaycatalog.") && request.url.includes(secondId))).toBe(true);
  expect(JSON.parse(app.storage().testLibrary).games.map((game: { id: string }) => game.id)).toEqual(["owned"]);
});
