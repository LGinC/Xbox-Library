import { expect, test } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { catalog, productId } from "./fixtures/xbox";

const endpoint = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const rates = "GET https://api.frankfurter.dev/v2/rates*";
const clock = { time: Date.UTC(2026, 11, 29, 12) };
const games = [{ id: "one", name: "Forza", productId, source: "manual" }];
const storage = (markets: string[]) => ({ testLibrary: JSON.stringify({ lang: "en", games, settings: { markets, localCurrency: "USD" } }) });
function offer(currency: string, price: number, msrp: number) {
  return { body: { productSummaries: [{ productId, preferredSkuId: "0010", availableOn: ["XboxSeriesX", "PC"],
    specificPrices: { purchaseable: price < 0 ? [] : [{ skuId: "0010", currency, listPrice: price, msrp,
      availabilityActions: ["Purchase"], eligibilityInfo: { eligibility: "None" }, endDateUtc: "2099-01-01T00:00:00Z" }] } }] } };
}

test("a comparison sorts by converted prices, scopes languages by SKU and does not guess exclusivity on network failure", async () => {
  let failed = true;
  const app = await open("../App.tsx", { width: 360, height: 820, platform: "android", reducedMotion: true, clock,
    storage: storage(["US", "JP", "HK"]), network: {
      [endpoint]: req => req.url.includes("ja-JP") ? offer("JPY", 1500, 3000) : req.url.includes("zh-HK") ?
        failed ? { status: 503 } : offer("HKD", -1, 200) : offer("USD", failed ? 20 : -1, 40),
      [catalog]: req => ({ body: { Products: [{ ProductId: productId, DisplaySkuAvailabilities: [{ Sku: { SkuId: "0010",
        MarketProperties: [{ SupportedLanguages: req.url.includes("market=JP") ? ["zh-Hant"] : ["en"] }] } }] }] } }),
      [rates]: { body: [{ base: "USD", quote: "JPY", rate: 150, date: "2026-12-28" }] },
    } });
  await app.press("id:game-one");
  await app.waitFor("id:store-price");
  expect(app.requests().some(r => r.url.includes("ja-JP"))).toBe(false);
  await app.press("id:show-markets");
  await app.waitFor("id:market-JP");
  const jp = app.layout("id:market-JP")!;
  expect(jp.y < app.layout("id:market-US")!.y && jp.x >= 0 && jp.x + jp.width <= 360).toBe(true);
  const text = app.texts().join(" ");
  for (const value of ["JPY", "1,500", "3,000", "-50%", "10.00", "2026-12-28", "繁體中文", english["market.noChinese"], english["store.failed"]]) {
    expect(text).toContain(value);
  }
  expect(app.shows(english["market.only"])).toBe(false);
  await app.press("id:market-link-JP");
  expect(app.openedUrls()).toContain("https://www.microsoft.com/ja-jp/store/productId/" + productId);
  failed = false;
  await app.press("id:market-refresh");
  await app.waitFor(english["market.only"]);
  expect(app.shows(english["market.unavailable"])).toBe(true);
});

test("choosing a default and favorites changes Store requests and keeps goals and history independent", async () => {
  let yen = 1500;
  const app = await open("../App.tsx", { width: 1200, height: 880, clock, storage: storage(["US"]), network: {
    [endpoint]: req => req.url.includes("ja-JP") ? offer("JPY", yen, 3000) : offer("USD", 19.99, 25),
    [catalog]: { body: { Products: [] } },
  } });
  const saved = () => JSON.parse(app.storage().testLibrary);
  const history = () => saved().wishlist[productId].regions;
  await app.press("id:settings");
  await app.press("id:add-market");
  await app.press("JP · Japan · JPY");
  await app.waitFor("id:remove-market-JP");
  await app.press("id:store-market");
  await app.press("JP · Japan · JPY");
  await app.waitFor("id:remove-market-US");
  await app.press("id:close");
  expect(saved().settings.markets).toEqual(["JP", "US"]);
  await app.press("id:game-one");
  await app.waitFor("id:store-price");
  expect(app.texts().join(" ")).toContain("1,500");
  await app.press("id:wish-" + productId);
  await app.waitUntil(() => saved().wishlist?.[productId]?.regions.US?.prices.length === 1);
  await app.press("id:close");
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  await app.press("id:watch-manage-" + productId);
  const jp = productId + "-JP", us = productId + "-US";
  await app.press("id:goal-" + jp);
  await app.type("id:target-price-" + jp, "1500.5");
  expect(app.enabled("id:goal-save-" + jp)).toBe(false);
  await app.press("id:goal-" + jp);
  await app.press("id:goal-" + jp);
  await app.type("id:target-price-" + jp, "0");
  await app.type("id:target-discount-" + jp, "60");
  yen = 1450;
  await app.press("id:wish-refresh");
  await app.waitUntil(() => history().JP.prices.at(-1)[1] === 1450 && app.enabled("id:goal-save-" + jp));
  await app.press("id:goal-save-" + jp);
  await app.waitUntil(() => history().JP.discount === 60);
  expect(history().JP.targetMinor).toBe(0);
  expect(app.shows("id:drop-dot")).toBe(false);
  yen = 1300;
  await app.press("id:wish-refresh");
  await app.waitUntil(() => history().JP.prices.at(-1)[1] === 1300);
  expect(app.shows("id:drop-dot")).toBe(false);
  yen = 1200;
  await app.press("id:wish-refresh");
  await app.waitFor("id:drop-dot");
  expect(app.texts().join(" ")).toContain(english["market.reached"]);
  expect(history().JP.prices.map((r: number[]) => r[1])).toEqual([1500, 1450, 1300, 1200]);
  expect(history().US.prices).toEqual([[history().US.prices[0][0], 19.99, "USD"]]);
  yen = -1;
  await app.press("id:wish-refresh");
  await app.waitFor(english["market.unavailable"]);
  expect(app.shows("id:drop-dot")).toBe(false);
  await app.press("id:goal-" + us);
  await app.type("id:target-price-" + us, "19,99");
  await app.press("id:goal-save-" + us);
  await app.waitFor("id:drop-dot");
  expect(history().US.targetMinor).toBe(1999);
  await app.press("id:settings");
  await app.press("id:remove-market-US");
  await app.press("id:close");
  await app.waitUntil(() => !app.shows("id:drop-dot"));
  expect(history().US.targetMinor).toBe(1999);
  expect(history().JP.prices.length).toBe(4);
});
