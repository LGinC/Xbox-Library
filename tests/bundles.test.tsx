import { expect, open, test } from "nsh/test";
import { auth, owned, catalog, collections, orders, productActions, titleHistory, userStats } from "./fixtures/xbox";

const pack = "BAAAAAAAAAA1";
const fish = "BAAAAAAAAAA2";
const fish2 = "BAAAAAAAAAA3";
const standard = "BAAAAAAAAAA4";
const deluxe = "BAAAAAAAAAA5";
const extra = "BAAAAAAAAAA6";

function product(id: string, title: string, children: string[] = [], titleId?: number) {
  return {
    ProductId: id,
    ProductKind: "Game",
    LocalizedProperties: [{ Language: "en-US", ProductTitle: title }],
    AlternateIds: titleId ? [{ IdType: "XboxTitleId", Value: titleId }] : [],
    Properties: { XboxConsoleGenCompatible: ["ConsoleGen8", "ConsoleGen9"] },
    DisplaySkuAvailabilities: [{ Sku: { SkuId: "0001", Properties: {
      BundledSkus: children.map(BigId => ({ BigId })),
      Packages: children.length ? [] : [{ PlatformDependencies: [{ PlatformName: "Windows.Xbox" }] }],
    } } }],
  };
}

const products = [
  product(pack, "The Rumble Fish - Complete Pack", [fish, fish2]),
  product(fish, "The Rumble Fish +"),
  product(fish2, "The Rumble Fish 2"),
  product(standard, "The Sinking City Remastered", [], 721),
  product(deluxe, "The Sinking City Remastered - Deluxe Edition", [standard, extra]),
  { ...product(extra, "Deluxe Upgrade"), ProductKind: "Durable", MarketProperties: [{
    RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: standard }],
  }] },
];

async function sync(licenses: string[], purchased: string, history: object[] = []) {
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: licenses.map(productId => ({ productKind: "Game", productId, status: "Active" })) } },
      [orders]: { body: { items: [{ orderState: "Purchased", orderLineItems: [{
        productId: purchased, productType: "Game", billingState: "Charged", skuId: "0001",
      }] }] } },
      [productActions]: { body: { productActions: [{ skuActionsBySkuId: { "0001": [{ actionType: "Install" }] } }] } },
      [catalog]: request => ({ body: { Products: products.filter(item => request.url.includes(item.ProductId)) } }),
      [titleHistory]: { body: { titles: history } },
      [userStats]: { body: { statlistscollection: [{ stats: [{ titleid: "721", value: "123" }] }] } },
      "POST https://api.igdb.com/v4/games": { body: [] },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  return JSON.parse(app.storage().testLibrary);
}

for (const licenses of [[fish, fish2], []]) {
  test(`a multi-game pack shows its games ${licenses.length ? "with" : "without"} separate licenses`, async () => {
    const data = await sync(licenses, pack);
    expect(data.games.map((game: { productId: string }) => game.productId).sort()).toEqual([fish, fish2].sort());
    expect(data.games.every((game: { owned: boolean }) => game.owned)).toBe(true);
    expect(data.games.map((game: { name: string }) => game.name).sort()).toEqual(["The Rumble Fish +", "The Rumble Fish 2"].sort());
    expect(data.orders[0].orderLineItems).toEqual([{
      productId: pack, skuId: "0001", productType: "Game", title: "The Rumble Fish - Complete Pack", billingState: "Charged",
    }]);
  });
}

test("a purchased deluxe SKU replaces its base game and keeps its play history", async () => {
  const data = await sync([standard], deluxe, [{
    titleId: 721,
    name: "The Sinking City Remastered",
    type: "Game",
    devices: ["XboxOne"],
    detail: { availabilities: [{ ProductId: standard }] },
    titleHistory: { lastTimePlayed: "2026-10-01T12:00:00Z" },
    achievement: { currentAchievements: 3, totalAchievements: 20 },
  }]);
  expect(data.games.length).toBe(1);
  expect(data.games[0].productId).toBe(deluxe);
  expect(data.games[0].name).toBe("The Sinking City Remastered - Deluxe Edition");
  expect(data.games[0].skuIds).toEqual(["0001"]);
  expect(data.games[0].baseProductIds).toEqual([standard]);
  expect(data.games[0].titleId).toBe("721");
  expect(data.games[0].played).toBe(true);
  expect(data.games[0].minutes).toBe(123);
  expect(data.games[0].ach.cur).toBe(3);
});

test("unnamed owned games and add-ons use Store IDs as names", async () => {
  const unnamed = [
    { ...product(standard, ""), LocalizedProperties: [] },
    { ...product(extra, "   "), ProductKind: "Durable", MarketProperties: [{
      RelatedProducts: [{ RelationshipType: "addOnParent", RelatedProductId: standard }],
    }] },
  ];
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [collections]: { body: { items: [
        { productKind: "Game", productId: standard, status: "Active" },
        { productKind: "Durable", productId: extra, status: "Active" },
      ] } },
      [catalog]: request => ({ body: { Products: unnamed.filter(item => request.url.includes(item.ProductId)) } }),
      [productActions]: { body: { productActions: [{ skuActionsBySkuId: { "0001": [{ actionType: "Install" }] } }] } },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games.length).toBe(1);
  expect(data.games[0].productId).toBe(standard);
  expect(data.games[0].name).toBe(standard);
  expect(data.games[0].owned).toBe(true);
  expect(data.extras.length).toBe(1);
  expect(data.extras[0].productId).toBe(extra);
  expect(data.extras[0].name).toBe(extra);
  expect(data.extras[0].parentProductId).toBe(standard);
  expect(data.extras[0].owned).toBe(true);
});
