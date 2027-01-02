import { expect, test, type StubRequest } from "nsh/test";
import { open } from "./openApp";
import english from "../locales/en.json";
import { catalog } from "./fixtures/xbox";

const base = "9NNX1VVR3KNQ", deluxe = "9P1HX37NMJLT", premium = "9MTLKM2DJMZ2";
const pass = "9PF9WS5LKK8F", expansion = "9PNSZ7GMWCQZ", upgrade = "9MZ0SR207MG8";
const separateDlc = "9MWHGB7HR6TT", pc = "9N423C013B1F";
const detail = "GET https://emerald.xboxservices.com/xboxcomfd/products/*";
const batch = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
const product = (productId: string, title: string, price: number, bundledProductIds: string[] = [], productKind = "Game") => ({
  productId, title, productKind, bundledProductIds, availableOn: ["XboxOne", "XboxSeriesX"], preferredSkuId: "0010",
  specificPrices: { purchaseable: [{ skuId: "0010", listPrice: price, currency: "HKD", endDateUtc: "2099-01-01T00:00:00Z",
    eligibilityInfo: { eligibility: "None" }, availabilityActions: ["Purchase"] }] },
});
const storage = (online = true) => ({ testLibrary: JSON.stringify({
  lang: "en", settings: { online, markets: ["HK", "US"] }, sync: { libAt: 1700000000000 },
  games: [{ id: "p:" + base, name: "Forza", productId: base, source: "xbox", owned: true, devices: ["XboxOne", "XboxSeries"] }],
  extras: [{ name: "Car Pass", productId: pass, parentProductId: base, owned: true }],
}) });
const media = { body: { Products: [{ ProductId: base, LocalizedProperties: [{ Language: "en-US", ProductTitle: "Forza" }] }] } };
const detailId = (r: StubRequest) => r.url.split("/products/")[1].split("?")[0];

test("library comparison uses the default market and suggests only a compatible pack covering the missing DLC", async () => {
  const rows: Record<string, object> = {
    [base]: { ...product(base, "Forza", 299), bundlesBySeed: [deluxe, premium], hasAddOns: true },
    [deluxe]: product(deluxe, "Deluxe Edition", 399, [base, pass]),
    [premium]: product(premium, "Premium Edition", 499, [base, pass, expansion]),
    [pass]: { ...product(pass, "Car Pass", 169, [], "Durable"), bundlesBySeed: [deluxe, pc, upgrade] },
    [expansion]: { ...product(expansion, "Hot Wheels", 149, [], "Durable"), bundlesBySeed: [upgrade] },
    [upgrade]: product(upgrade, "Console Extras", 89, [pass, expansion]),
    [pc]: { ...product(pc, "PC Upgrade", 9, [pass, expansion]), availableOn: ["PC"] },
    [separateDlc]: product(separateDlc, "Welcome Pack", 38, [], "Durable"),
  };
  const app = await open("../App.tsx", { width: 360, height: 820, platform: "android", reducedMotion: true,
    storage: storage(), network: {
      [catalog]: media,
      [detail]: r => ({ body: { productSummaries: [rows[detailId(r)]] } }),
      [batch]: r => ({ body: { productSummaries: JSON.parse(r.body!).productIds.map((id: string) => rows[id]) } }),
      "GET https://storeedgefd.dsx.mp.microsoft.com/v9.0/products/*": { body: { Payload: { AddOns: [
        { ProductType: "Durable", ProductId: separateDlc, ParentProductIds: [base] },
        { ProductType: "Durable", ProductId: "9PCR7TSM1S96", ParentProductIds: [pc] },
      ] } } },
    } });
  await app.press("id:game-p:" + base);
  await app.waitFor("id:show-editions");
  expect(app.requests().some(r => r.url.includes("/xboxcomfd/products/"))).toBe(false);
  await app.press("id:show-editions");
  await app.waitFor("id:edition-upgrade-" + premium);
  const text = app.texts().join(" ");
  for (const expected of ["Deluxe Edition", "Premium Edition", "Car Pass", "Hot Wheels", "Welcome Pack", "HKD", "149.00", "89.00",
    "Xbox One", "Xbox Series X|S", "PC Upgrade", "2 / 3", "66.67%", english["editions.duplicate"], english["editions.overlap"]]) {
    expect(text).toContain(expected);
  }
  expect(text).toContain(english["editions.upgrade"] + "  Console Extras");
  expect(text).toContain("350.00");
  expect(app.shows("id:edition-separate-" + pc)).toBe(false);
  expect(app.shows("id:edition-warning-" + pc)).toBe(false);
  expect(text.includes(english["export.columns.owned"] + "  0 / 2")).toBe(false);
  expect(app.shows("id:edition-separate-" + deluxe)).toBe(false);
  expect(app.shows("id:edition-warning-" + deluxe)).toBe(true);
  expect(app.requests().filter(r => r.url.includes("/xboxcomfd/products/")).every(r => r.url.includes("locale=zh-HK"))).toBe(true);
  expect(app.requests().some(r => r.body?.includes("9PCR7TSM1S96"))).toBe(false);
  const panel = app.layout("id:editions")!;
  expect(panel.width > 0 && panel.x >= 0 && panel.x + panel.width <= 360).toBe(true);
  await app.press("id:edition-store-" + premium);
  expect(app.openedUrls()).toContain("https://www.microsoft.com/zh-hk/store/productId/" + premium);
});

test("preview retries an invalid product response and shows a standalone game's platforms without granting ownership", async () => {
  let attempts = 0;
  const app = await open("../App.tsx", { width: 1220, height: 850, storage: { testLibrary: JSON.stringify({
    lang: "en", games: [], settings: { online: true, markets: ["JP"] },
  }) }, network: {
    "GET https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest*": { body: { Results: [{ Products: [
      { ProductId: base, Title: "Forza", Type: "Game" },
    ] }] } },
    "GET https://displaycatalog.mp.microsoft.com/v7.0/products*": media,
    [detail]: () => ({ body: { productSummaries: [attempts++ ? { ...product(base, "Standalone", 777), availableOn: ["PC"] } :
      product(deluxe, "Wrong product", 1)] } }),
  } });
  await app.press("id:discover");
  await app.press("id:discover-search");
  await app.type("id:store-query", "Forza");
  await app.press("id:store-find");
  await app.waitFor("id:store-preview-" + base);
  await app.press("id:store-preview-" + base);
  await app.waitFor("id:catalog-details");
  await app.press("id:show-editions");
  await app.waitFor(english["store.failed"]);
  await app.press("id:editions-refresh");
  await app.waitFor(english["editions.none"]);
  const text = app.texts().join(" ");
  expect(text).toContain("Standalone");
  expect(text).toContain("Platforms: PC");
  expect(text).toContain(english["arrivals.unknown"]);
  expect(text.includes("777")).toBe(false);
  expect(app.shows("id:edition-warning-" + base)).toBe(false);
  expect(JSON.parse(app.storage().testLibrary).games).toEqual([]);
});

test("a missing component must not turn a partially owned bundle into a duplicate or a deal", async () => {
  let partial = true;
  const root = { ...product(base, "Forza", 299), editions: [premium] };
  const bundle = product(premium, "Premium", 180, [base, expansion]);
  const dlc = product(expansion, "Hot Wheels", 249, [], "Durable");
  const app = await open("../App.tsx", { width: 1200, height: 820, storage: storage(), network: {
    [catalog]: media,
    [detail]: r => ({ body: { productSummaries: [detailId(r) === base ? root : detailId(r) === premium ? bundle : dlc] } }),
    [batch]: r => ({ body: { productSummaries: r.body?.includes(expansion) ? partial ? [] : [dlc] : [root] } }),
  } });
  await app.press("id:game-p:" + base);
  await app.press("id:show-editions");
  await app.waitFor(english["arrivals.partial"]);
  expect(app.shows(english["editions.overlap"])).toBe(true);
  expect(app.shows("id:edition-separate-" + premium)).toBe(false);
  partial = false;
  await app.press("id:editions-refresh");
  await app.waitFor("id:edition-separate-" + premium);
  expect(app.texts().join(" ")).toContain("69.00");
  expect(app.shows(english["arrivals.partial"])).toBe(false);
});

test("offline details never start an edition lookup", async () => {
  const app = await open("../App.tsx", { width: 1200, height: 820, storage: storage(false), network: { [catalog]: media } });
  await app.press("id:game-p:" + base);
  await app.waitFor("id:mark-later");
  expect(app.shows("id:show-editions")).toBe(false);
  expect(app.requests().some(r => r.url.includes("/xboxcomfd/products/"))).toBe(false);
});
