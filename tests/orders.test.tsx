import { expect, open, test } from "nsh/test";
import { auth, owned, game, catalog, collections, orders, titleHistory, productActions, productId } from "./fixtures/xbox";

const next = orders.slice(4, -1) + "?continuationToken=page%2B2%3D";
const action = (owned: boolean) => ({ productActions: [{
  productActions: [{ actionType: "Install" }],
  skuActionsBySkuId: { "0001": owned ? [] : [{ actionType: "BuyToOwn" }] },
}] });
const charged = (productId: string) => ({ productId, productType: "Game", billingState: "Charged" });

test("orders follow :443 links, fill gaps in Collections and keep prices without payment credentials", async () => {
  const original = "C17KKS83S9GS", classic = "C1SDBNRFXT1D", played = "BAAAAAAAAAA2", returned = "BAAAAAAAAAA3";
  const legacy = (ProductId: string, ProductTitle: string) => ({
    ProductId, ProductKind: "Game", LocalizedProperties: [{ ProductTitle }],
    Properties: { PackageFamilyName: "Xbox360BackwardCompatibil." + ProductId },
    DisplaySkuAvailabilities: [
      { Sku: { SkuId: "0001", Properties: { IsTrial: false } } },
      { Sku: { SkuId: "0004", Properties: { IsTrial: true } } },
    ],
  });
  const products = [game, legacy(original, "Ninja Gaiden Black"), legacy(classic, "Gears of War 2"), legacy(played, "Played")];
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [titleHistory]: { body: { titles: [{
        devices: ["Xbox360", "XboxOne"], detail: { availabilities: [{ ProductId: played }] },
      }] } },
      [orders]: request => request.url === next
        ? { body: { items: [{ orderState: "Refunded", orderLineItems: [
          { ...charged(classic.toLowerCase()), skuId: "0001" }, charged(returned), { ...charged("BAAAAAAAAAA4"), billingState: "Refunded" },
        ] }] } }
        : { body: { items: [{
          orderState: "Purchased", orderId: "private-order", paymentInstrument: "private-payment",
          currencyCode: "USD", totalAmount: "12.50", billingAddress: { street: "private-address" },
          orderLineItems: [charged(productId), charged(played), charged(returned), { ...charged(original), skuId: "0001", title: "Original edition" }],
        }], "@nextLink": next.replace("microsoft.com/", "microsoft.com:443/") } },
      [productActions]: request => ({ body: action(!request.url.includes(returned)) }),
      [catalog]: request => ({ body: { Products: products.filter(p => request.url.includes(p.ProductId)) } }),
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const pages = app.requests().filter(r => r.url.includes("purchase.mp.microsoft.com"));
  expect(pages.map(page => page.url)).toEqual([orders.slice(4, -1), next]);
  for (const page of pages) expect(Object.values(page.headers)).toContain("XBL3.0 x=store;store-token");
  const checks = app.requests().filter(r => r.url.includes("emerald.xboxservices.com"));
  expect(checks.length).toBe(4);
  for (const id of [original, classic, played, returned]) expect(checks.filter(r => r.url.includes(id)).length).toBe(1);
  const { games, orders: savedOrders } = JSON.parse(app.storage().testLibrary);
  const purchase = savedOrders.find((order: { orderState: string }) => order.orderState === "Purchased");
  expect(purchase.totalAmount).toBe("12.50");
  expect(purchase.currencyCode).toBe("USD");
  expect(purchase.orderLineItems[3].originalTitle).toBe("Original edition");
  expect(games.length).toBe(4);
  const item = (id: string) => games.find((g: { productId: string }) => g.productId === id);
  expect(item(original).devices).toEqual(["XboxOriginal"]);
  expect(item(original).name).toBe("Ninja Gaiden Black");
  expect(item(original).skuIds).toEqual(["0001"]);
  expect(item(classic).skuIds).toEqual(["0001"]);
  expect(item(classic).devices).toEqual(["Xbox360"]);
  expect(item(classic).owned).toBe(true);
  expect(item(played).devices).toEqual(["Xbox360"]);
  expect(item(returned)).toBe(undefined);
  expect(JSON.stringify(app.storage()).includes("private-")).toBe(false);
});

test("orders bind only verified full SKUs across pages and reject mismatched catalog data", async () => {
  const first = "BAAAAAAAAAA1", second = "BAAAAAAAAAA2", other = "BAAAAAAAAAA3";
  const line = (skuId: string) => ({ ...charged(productId), skuId });
  const sku = (SkuId: string, BigId: string, PlatformName: string, IsTrial = false) => ({
    Sku: { SkuId, Properties: {
      IsTrial, BundledSkus: [{ BigId }], Packages: [{ PlatformDependencies: [{ PlatformName }] }],
    } },
  });
  const extras = [first, second, other].map(ProductId => ({
    ProductId, ProductKind: "Durable", LocalizedProperties: [{ ProductTitle: ProductId }],
    MarketProperties: [{ RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: productId }] }],
  }));
  let mismatch = false;
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [] } },
      [orders]: request => request.url === next
        ? { body: { items: [{ orderState: "Purchased", orderLineItems: [line("0017"), line("0010")] }] } }
        : { body: { items: [{ orderState: "Purchased", orderLineItems: [line("0010"), line("0011"), line("0012")] }], "@nextLink": next } },
      [productActions]: { body: { productActions: [{ skuActionsBySkuId: {
        "0010": [{ actionType: "Install" }], "0017": [{ actionType: "Install" }],
        "0011": [{ actionType: "BuyToOwn" }], "0012": [{ actionType: "Install" }],
      } }] } },
      [catalog]: request => ({ body: { Products: request.url.includes(productId)
        ? [{ ...game, DisplaySkuAvailabilities: [
          sku("0011", other, "Windows.Xbox"), sku("0012", other, "Windows.Xbox", true),
          sku("0010", first, "Windows.Desktop"), sku(mismatch ? "0099" : "0017", second, "Windows.Desktop"),
        ] }]
        : extras.filter(p => request.url.includes(p.ProductId)) } }),
      "POST https://api.igdb.com/v4/games": { body: [] },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const saved = app.storage().testLibrary;
  const data = JSON.parse(saved);
  expect(data.games.length).toBe(1);
  expect(data.games[0].skuIds).toEqual(["0010", "0017"]);
  expect(data.games[0].devices).toEqual(["PC"]);
  expect(data.extras.map((item: { productId: string }) => item.productId)).toEqual([first, second]);
  expect(data.extras[0].devices).toEqual(["PC"]);
  expect(app.requests().some(r => r.url.includes(other))).toBe(false);
  expect(app.requests().filter(r => r.url.includes("emerald.xboxservices.com")).length).toBe(1);
  mismatch = true;
  await app.press("id:connect");
  await app.waitFor("sync.incomplete");
  expect(app.storage().testLibrary).toBe(saved);
});

test("order SKUs bind directly to Collections products and preserve the license and acquisition date", async () => {
  const acquiredDate = "2020-01-01T00:00:00Z";
  let gold = false;
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: () => ({ body: { items: [{
        productKind: "Game", productId, status: "Active", acquiredDate,
        ...(gold ? { licensingRequired: true, skuId: "0002" } : {}),
      }] } }),
      [orders]: { body: { items: [{ orderState: "Purchased", orderLineItems: [{ ...charged(productId), skuId: "0001" }] }] } },
      [catalog]: { body: { Products: [{ ...game, DisplaySkuAvailabilities: ["0001", "0002"].map(SkuId => ({
        Sku: { ...game.DisplaySkuAvailabilities[0].Sku, SkuId },
      })) }] } },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const stored = () => JSON.parse(app.storage().testLibrary).games[0];
  expect(stored().skuIds).toEqual(["0001"]);
  expect(stored().acquired).toBe(acquiredDate);
  expect(stored().owned).toBe(true);
  gold = true;
  await app.press("id:connect");
  await app.waitFor("connected");
  expect(stored().skuIds).toEqual(["0001"]);
  expect(stored().owned).toBe(false);
  expect(stored().subscription).toBe("GamesWithGold");
  expect(app.requests().some(r => r.url.includes("emerald.xboxservices.com"))).toBe(false);
});

test("a failed, looping or off-site order page leaves the complete library untouched", async () => {
  let failure = "";
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [orders]: request => {
        if (!failure) return { body: { items: [] } };
        if (failure === "offline" && request.url === next) return { status: 403 };
        return { body: { items: [], "@nextLink": failure === "external" ? "https://example.org/orders" : next } };
      },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const saved = app.storage().testLibrary;
  for (failure of ["offline", "loop", "external"]) {
    await app.press("id:connect");
    await app.waitFor(failure === "offline" ? "HTTP 403" : "sync.incomplete");
    expect(app.storage().testLibrary).toBe(saved);
  }
  expect(app.requests().some(r => r.url.includes("example.org"))).toBe(false);
  expect(app.requests().filter(r => r.url === next).length).toBe(2);
});

test("family shared console games without SKUs remain in the library", async () => {
  const xboxOne = "9NBLGGH4R340", xboxSeries = "9NBLGGH4R341";
  const products = [
    [xboxOne, "Family One", "ConsoleGen8"],
    [xboxSeries, "Family Series", "ConsoleGen9"],
  ].map(([ProductId, ProductTitle, generation]) => ({
    ProductId, ProductKind: "Game",
    LocalizedProperties: [{ Language: "en-US", ProductTitle }],
    Properties: { XboxConsoleGenCompatible: [generation] },
    DisplaySkuAvailabilities: [
      { Sku: { SkuId: "0001", Properties: { IsTrial: false, Packages: [
        { PlatformDependencies: [{ PlatformName: "Windows.Xbox" }] },
      ] } } },
      { Sku: { SkuId: "0002", Properties: { IsTrial: true, Packages: [
        { PlatformDependencies: [{ PlatformName: "Windows.Desktop" }] },
      ] } } },
    ],
  }));
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [xboxOne, xboxSeries].map(productId => ({
        productKind: "Game", status: "Active", productId, sharingSource: "Family",
      })) } },
      [orders]: { body: { items: [] } },
      [titleHistory]: { body: { titles: [] } },
      [catalog]: request => ({ body: { Products: products.filter(product => request.url.includes(product.ProductId)) } }),
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const { games } = JSON.parse(app.storage().testLibrary);
  expect(games.length).toBe(2);
  const item = (id: string) => games.find((game: { productId: string }) => game.productId === id);
  expect(item(xboxOne).devices).toEqual(["XboxOne"]);
  expect(item(xboxSeries).devices).toEqual(["XboxSeries"]);
  expect(item(xboxOne).skuIds).toBe(undefined);
  expect(item(xboxSeries).skuIds).toBe(undefined);
  expect(app.requests().some(request => request.url.includes("emerald.xboxservices.com"))).toBe(false);
});
