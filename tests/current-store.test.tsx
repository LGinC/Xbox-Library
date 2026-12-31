import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";
import { catalog, game, productId } from "./fixtures/xbox";

const id = "p:" + productId;
const endpoint = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const storage = (online: boolean) => ({ testLibrary: JSON.stringify({
  lang: "en", settings: { online },
  games: [{ id, productId, name: "Forza", source: "xbox", owned: true, localized: { en: { name: "Forza" } } }],
}) });
const catalogGame = { ...game, LocalizedProperties: [{ Language: "en-US", ProductTitle: "Forza",
  ProductDescription: "Store description",
  Images: [
    { ImagePurpose: "BoxArt", Uri: "//store-images.s-microsoft.com/cover.png" },
    { ImagePurpose: "Screenshot", Uri: "//store-images.s-microsoft.com/shot.png" },
  ],
  CMSVideos: [{ VideoPurpose: "trailer", HLS: "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/preview.m3u8" }],
}] };
const product = (price: number) => ({ productSummaries: [{
  productId, preferredSkuId: "0010", availableOn: ["XboxSeriesX", "XCloud"], averageRating: 4.1, ratingCount: 2525,
  xCloudPropertiesV2: { supportsTouch: true },
  specificPrices: { purchaseable: [{ skuId: "0010", eligibilityInfo: { eligibility: "None" },
    availabilityActions: ["Purchase"], listPrice: price, msrp: 50, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z" }] },
  passMetadataByPassProductId: {
    CFQ7TTC0KHS0: { entryDateUTC: "2024-01-02T00:00:00Z" },
    CFQ7TTC0KGQ8: { entryDateUTC: "2024-02-03T00:00:00Z" },
    CFQ7TTC0P85B: { entryDateUTC: "2024-03-04T00:00:00Z" },
  },
}] });
const catalogResponse = { body: { Products: [catalogGame] } };

test("shows current US price, cloud touch and Game Pass dates and refreshes after a mark", async () => {
  let calls = 0;
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, reducedMotion: true,
    storage: storage(true), network: { [catalog]: catalogResponse,
      [endpoint]: () => ({ body: product(++calls === 1 ? 25 : 20) }) } });
  await app.press("id:game-" + id);
  await app.waitFor("id:store-price");
  const text = app.texts().join(" ");
  for (const value of ["USD", "25.00", "50.00", "-50%", english["store.cloud"], english["store.touch"],
    english["store.rating"], "4.1 / 5", "2,525",
    "Game Pass Ultimate  ·  Jan 2, 2024", "PC Game Pass  ·  Feb 3, 2024", "Game Pass Premium  ·  Mar 4, 2024"]) {
    expect(text).toContain(value);
  }
  const request = app.requests().find(item => item.method === "POST" && item.url.includes("emerald.xboxservices.com/xboxcomfd/products"));
  expect(JSON.parse(request!.body!)).toEqual({ productIds: [productId] });
  const card = app.layout("id:current-store")!;
  expect(card.x >= 0 && card.x + card.width <= 360).toBe(true);
  await app.press("id:mark-later");
  await app.waitUntil(() => app.accessibility("id:mark-later")?.selected === true);
  expect(calls).toBe(1);
  await app.waitUntil(() => app.enabled("id:details-refresh-store"));
  await app.press("id:details-refresh-store");
  await app.waitUntil(() => calls === 2 && app.texts().join(" ").includes("20.00"));
  expect(app.texts().join(" ")).toContain("-60%");
});

test("offline details do not request current product data", async () => {
  let calls = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: storage(false),
    network: { [catalog]: catalogResponse, [endpoint]: () => { calls++; return { body: product(25) }; } } });
  await app.press("id:game-" + id);
  await app.wait(500);
  await app.waitUntil(() => !app.shows(english["details.mediaLoading"]));
  expect(calls).toBe(0);
  expect(app.requests().filter(request => request.url.includes("displaycatalog."))).toEqual([]);
  expect(app.shows("id:game-description")).toBe(false);
  expect(app.shows("id:media-retry")).toBe(false);
  expect(app.shows("id:current-store")).toBe(false);
});

test("a failed current product request can be retried", async () => {
  let calls = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: storage(true),
    network: { [catalog]: catalogResponse,
      [endpoint]: () => ++calls === 1 ? { status: 500 } : { body: product(25) } } });
  await app.press("id:game-" + id);
  await app.waitFor("id:store-product-retry");
  await app.press("id:store-product-retry");
  await app.waitFor("id:store-price");
  expect(app.texts().join(" ")).toContain("25.00");
  expect(calls).toBe(2);
});


test("a missing public quote is shown as unknown rather than a zero price", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: storage(true), network: {
    [catalog]: catalogResponse, [endpoint]: { body: { productSummaries: [] } },
  } });
  await app.press("id:game-" + id);
  await app.waitFor("Current price: —");
  expect(app.shows("id:store-price")).toBe(false);
});
