import { expect, open, test, type StubRequest } from "nsh/test";
import { availableLocales, t } from "nsh/i18n";
import { auth, owned, game, catalog, collections, orders, productId } from "./fixtures/xbox";

const secondId = "9NBLGGH4R316";
const returnedId = "9NBLGGH4R317";
const line = (productId: string, skuId: string, title: string, billingState = "Charged") => ({
  productType: "Game", productId, skuId, title, billingState,
});

const purchases = [
  {
    orderId: "private-order-first", paymentInstrument: { accountNumber: "private-payment-first" },
    orderState: "Purchased", orderDate: "2024-07-15T12:00:00Z", purchaseDate: "1990-01-01T12:00:00Z",
    currencyCode: "USD", totalAmount: "109.25",
    orderLineItems: [{ ...line(productId, "0001", "Old Forza title"), quantity: 1, isTaxIncluded: true, taxAmount: 0,
      retailPrice: "156.40", listPrice: "78.20", totalAmount: "78.20" },
      { ...line(secondId, "0019", "Old second title"), currencyCode: "EUR", quantity: 1, isTaxIncluded: true,
        taxAmount: 0, retailPrice: "62.10", listPrice: "31.05", totalAmount: 31.05 }],
  },
  {
    orderId: "private-order-second", paymentInstrument: { accountNumber: "private-payment-second" },
    orderState: "Purchased", orderDate: "2023-07-15T12:00:00Z",
    currencyCode: "USD", totalAmount: 0,
    orderLineItems: [{ ...line(productId, "0021", "Old Forza title"), quantity: 1, isTaxIncluded: true,
      taxAmount: 0, retailPrice: 20, listPrice: 0, totalAmount: 0 }],
  },
  {
    orderId: "private-order-third", paymentInstrument: { accountNumber: "private-payment-third" },
    orderState: "Refunded", orderDate: "2022-07-15T12:00:00Z",
    currencyCode: "GBP", totalRefundAmount: "12.50",
    orderLineItems: [line(productId, "0021", "Old Forza title", "Refunded"),
      line(returnedId, "0042", "Returned game from order", "Refunded")],
  },
];

const products = [
  { ...game, DisplaySkuAvailabilities: ["0001", "0021"].map(SkuId => ({
    Sku: { ...game.DisplaySkuAvailabilities[0].Sku, SkuId },
  })) },
  { ...game, ProductId: secondId, LocalizedProperties: [{ Language: "en-US", ProductTitle: "Second Catalog Game" }],
    DisplaySkuAvailabilities: [{ Sku: { ...game.DisplaySkuAvailabilities[0].Sku, SkuId: "0019" } }] },
];

const network = {
  ...auth, ...owned,
  [collections]: { body: { items: [productId, secondId].map(id => ({
    productKind: "Game", productId: id, status: "Active",
  })) } },
  [orders]: { body: { items: [...purchases].reverse() } },
  [catalog]: (request: StubRequest) => ({ body: { Products: products.filter(item => request.url.includes(item.ProductId)) } }),
};

const desktop = { width: 1100, height: 1400 };
const storage = { testLibrary: JSON.stringify({ lang: "en", settings: { online: false } }) };

function orderGroups(texts: string[]) {
  const starts = ["2022", "2023", "2024"].map(year => ({ year, index: texts.findIndex(text => text.includes(year)) }));
  expect(starts.every(start => start.index >= 0)).toBe(true);
  return Object.fromEntries(starts.map(start => {
    const next = starts.filter(other => other.index > start.index).reduce((end, other) => Math.min(end, other.index), texts.length);
    return [start.year, texts.slice(start.index, next).join(" ")];
  }));
}

function hasMoney(text: string, currency: string, value: string) {
  const compact = text.replace(/\s/g, "");
  return compact.includes(currency + value) || compact.includes(value + currency);
}

function expectMoney(text: string, currency: string, value: string) {
  expect(hasMoney(text, currency, value)).toBe(true);
}

test("order history keeps each purchase and refund grouped with its date, items and SKU", async () => {
  const app = await open("../App.tsx", { ...desktop, storage, network });
  await app.waitFor("Connect with Xbox");
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:later-p:" + productId);
  await app.press("id:tab-later");
  await app.waitUntil(() => app.shows("id:game-p:" + productId) && !app.shows("id:game-p:" + secondId));
  await app.press("id:orders");
  await app.waitFor("id:order-search");

  const groups = orderGroups(app.texts());
  const history = app.texts().join(" ");
  expect(history.indexOf("2024") < history.indexOf("2023") && history.indexOf("2023") < history.indexOf("2022")).toBe(true);
  expect(groups["2024"]).toContain("Forza");
  expect(groups["2024"]).toContain("Second Catalog Game");
  expect(groups["2024"]).toContain("0001");
  expect(groups["2024"]).toContain("0019");
  expect(groups["2023"]).toContain("Forza");
  expect(groups["2023"]).toContain("0021");
  expect(groups["2023"].includes("Second Catalog Game")).toBe(false);
  expect(groups["2022"]).toContain("Forza");
  expect(groups["2022"]).toContain("Returned game from order");
  expect(groups["2022"]).toContain("0042");
  expect(groups["2022"]).toContain("Refunded");
  expectMoney(groups["2024"], "USD", "109.25");
  expectMoney(groups["2024"], "USD", "78.20");
  expectMoney(groups["2024"], "EUR", "31.05");
  expectMoney(groups["2024"], "USD", "156.40");
  expectMoney(groups["2024"], "EUR", "62.10");
  expect(groups["2024"]).toContain("Original price");
  expect(groups["2024"]).toContain("50%");
  expectMoney(groups["2023"], "USD", "0.00");
  expect(groups["2023"].includes("Original price") || groups["2023"].includes("100%") ||
    hasMoney(groups["2023"], "USD", "20.00")).toBe(false);
  expectMoney(groups["2022"], "GBP", "12.50");
  expect(app.texts().some(text => text.includes("1990") || text.includes("Old Forza title"))).toBe(false);

  const saved = JSON.stringify(app.storage());
  for (const secret of ["private-order-first", "private-order-second", "private-order-third",
    "private-payment-first", "private-payment-second", "private-payment-third"]) {
    expect(saved.includes(secret)).toBe(false);
  }

  await app.type("id:order-search", "Second Catalog Game");
  let visible = app.texts().join(" ");
  expect(visible).toContain("Second Catalog Game");
  expect(visible).toContain("2024");
  expectMoney(visible, "USD", "109.25");
  expectMoney(visible, "EUR", "31.05");
  expect(visible.includes("2023") || visible.includes("2022")).toBe(false);
  await app.clear("id:order-search");
  await app.type("id:order-search", "0021");
  visible = app.texts().join(" ");
  expect(visible).toContain("2023");
  expect(visible).toContain("2022");
  expect(visible.includes("2024")).toBe(false);
  await app.clear("id:order-search");
  await app.type("id:order-search", "0001");
  visible = app.texts().join(" ");
  expect(visible).toContain("2024");
  expect(visible.includes("2023") || visible.includes("2022")).toBe(false);

  await app.clear("id:order-search");
  await app.type("id:order-search", returnedId.toLowerCase());
  expect(app.shows("Returned game from order")).toBe(true);
  expect(app.shows("Second Catalog Game")).toBe(false);
  await app.press("id:library");
  await app.waitUntil(() => app.shows("id:game-p:" + productId));
  expect(app.shows("id:game-p:" + secondId)).toBe(false);
  const reopened = await open("../App.tsx", { ...desktop, storage: app.storage() });
  await reopened.press("id:orders");
  await reopened.waitFor("id:order-search");
  const restored = orderGroups(reopened.texts());
  expect(restored["2024"]).toContain("Second Catalog Game");
  expect(restored["2022"]).toContain("Returned game from order");
  expect(restored["2022"]).toContain("0042");
  expectMoney(restored["2024"], "USD", "109.25");
  expectMoney(restored["2024"], "USD", "78.20");
  expectMoney(restored["2024"], "EUR", "31.05");
  expectMoney(restored["2024"], "USD", "156.40");
  expectMoney(restored["2024"], "EUR", "62.10");
  expect(restored["2024"]).toContain("Original price");
  expect(restored["2024"]).toContain("50%");
  expectMoney(restored["2023"], "USD", "0.00");
  expect(restored["2023"].includes("Original price") || restored["2023"].includes("100%") ||
    hasMoney(restored["2023"], "USD", "20.00")).toBe(false);
  expectMoney(restored["2022"], "GBP", "12.50");
});

test("orders only show and search completed or disputed order states", async () => {
  const visible = ["Purchased", "Refunded", "RefundFailed", "ChargedBack"];
  const hidden = ["Editing", "CheckingOut", "Abandoned", "Canceled", "Ordered", "Unknown", null];
  const receipts = [...visible, ...hidden].map((orderState, index) => ({
    orderDate: new Date(Date.UTC(2024, 0, index + 1)).toISOString(), orderState,
    orderLineItems: [line(productId, String(index).padStart(4, "0"),
      `${index < visible.length ? "Allowed" : "Excluded"} ${orderState ?? "Missing"}`)],
  }));
  const openOrders = (orders: typeof receipts) => open("../App.tsx", {
    ...desktop, storage: { testLibrary: JSON.stringify({
      games: [], orders, view: "orders", lang: "en", settings: { online: false },
    }) },
  });
  const app = await openOrders(receipts);
  await app.waitFor("Allowed Purchased");
  expect(app.shows(t("orders.count", { count: 4, locale: "en" }))).toBe(true);
  for (const state of visible) expect(app.shows(`Allowed ${state}`)).toBe(true);
  for (const state of hidden) expect(app.shows(`Excluded ${state ?? "Missing"}`)).toBe(false);

  await app.type("id:order-search", "Excluded");
  await app.waitFor(t("orders.noMatches", { locale: "en" }));
  expect(app.shows(t("orders.count", { count: 0, locale: "en" }))).toBe(true);
  await app.clear("id:order-search");
  await app.type("id:order-search", "Allowed RefundFailed");
  await app.waitFor("Allowed RefundFailed");
  expect(app.shows(t("orders.count", { count: 1, locale: "en" }))).toBe(true);
  expect(app.shows("Allowed Purchased")).toBe(false);

  const empty = await openOrders(receipts.slice(visible.length));
  await empty.waitFor("id:orders-empty");
  expect(empty.shows(t("orders.count", { count: 0, locale: "en" }))).toBe(true);
});
test("missing amounts or currencies do not create a zero price or inherit another order's currency", async () => {
  const incomplete = [
    { orderDate: "2031-01-01", orderState: "Purchased", currencyCode: "USD",
      orderLineItems: [line(productId, "0001", "No price")] },
    { orderDate: "2030-01-01", orderState: "Purchased", totalAmount: "55.25",
      orderLineItems: [{ ...line(secondId, "0019", "No currency"), paidAmount: "55.25" }] },
  ];
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    games: [], orders: incomplete, view: "orders", lang: "en", settings: { online: false },
  }) } });
  await app.waitFor("id:order-search");
  const visible = app.texts().join(" ");
  expect(visible).toContain("No price");
  expect(visible).toContain("No currency");
  expect(visible.includes("0.00")).toBe(false);
  expect(hasMoney(visible, "USD", "55.25")).toBe(false);
});

test("split payments and unit prices keep their currencies on a narrow screen", async () => {
  const width = 360;
  const receipt = {
    orderDate: "2025-01-01", orderState: "Purchased",
    payments: [{ currencyCode: "USD", amount: 5 }, { currencyCode: "JPY", paymentAmount: "600" }],
    orderLineItems: [{ ...line(productId, "0001", "极限竞速：地平线 5 标准版"), currencyCode: "HKD", unitPrice: 79 }],
  };
  const app = await open("../App.tsx", { platform: "android", width, height: 740, storage: { testLibrary: JSON.stringify({
    games: [], orders: [receipt], view: "orders", lang: "zh-CN", settings: { online: false },
  }) } });
  await app.waitFor("id:order-search");
  const payments = app.texts().find(text => text.includes("USD"))!;
  const unit = app.texts().find(text => text.includes("单价"))!;
  expectMoney(payments, "USD", "5.00");
  expectMoney(payments, "JPY", "600");
  expectMoney(unit, "HKD", "79.00");
  for (const text of [payments, unit]) {
    const box = app.layout("text:" + text)!;
    expect(box.width > 0 && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
  }
});

for (const platform of ["ios", "android"] as const) {
  test(`${platform} scrolls orders horizontally and vertically`, async () => {
    const receipts = Array.from({ length: 20 }, (_, index) => ({
      orderDate: new Date(Date.UTC(2025, 0, 30 - index)).toISOString(), orderState: "Purchased",
      currencyCode: "USD", totalAmount: 123.45 + index,
      orderLineItems: [{ ...line("9NBLGGH4R" + String(index).padStart(3, "0"),
        String(index).padStart(4, "0"), "Order item " + String(index).padStart(2, "0")), unitPrice: 7 + index }],
    }));
    const app = await open("../App.tsx", { platform, width: 360, height: 740, clock: {}, storage: { testLibrary: JSON.stringify({
      games: [], orders: receipts, view: "orders", lang: "en", settings: { online: false },
    }) } });
    await app.waitFor("Order item 00");
    const search = app.layout("id:order-search")!;
    const detail = () => app.layout("text:9NBLGGH4R000")!;
    const before = detail();
    expect(before.clipped).toBe(true);
    for (const value of ["123.45", "7.00"]) {
      const price = app.texts().find(text => hasMoney(text, "USD", value))!;
      expect(app.layout("text:" + price)!.clipped).toBe(false);
    }
    await app.drag("Order item 00", { x: -90 });
    expect(detail().x < before.x).toBe(true);
    expect(app.openedUrls()).toEqual([]);
    expect(app.layout("id:order-search")!.x).toBe(search.x);
    await app.scroll("id:orders-horizontal", -2000);
    expect(detail().x).toBe(before.x);
    await app.scroll("id:orders-horizontal", 2000);
    expect(detail().clipped).toBe(false);
    expect(app.layout("text:SKU 0000")!.clipped).toBe(false);
    await app.press("text:SKU 0000");
    expect(app.openedUrls()[0]).toContain("9NBLGGH4R000");
    const row = app.layout("text:Order item 02")!.y;
    await app.scroll("id:order-list", 72);
    expect(app.layout("text:Order item 02")!.y < row).toBe(true);
    await app.type("id:order-search", "0010");
    await app.waitUntil(() => app.shows("Order item 10") && !app.shows("Order item 02"));
  });
}

test("Windows orders keep reporting scroll offsets for the virtualized list", async () => {
  const receipts = Array.from({ length: 75 }, (_, index) => ({
    orderDate: new Date(Date.UTC(2025, 0, 30 - index)).toISOString(), orderState: "Purchased",
    currencyCode: "USD", totalAmount: 123.45 + index,
    orderLineItems: [{ ...line("9NBLGGH4R" + String(index).padStart(3, "0"),
      String(index).padStart(4, "0"), "Order item " + String(index).padStart(2, "0")), unitPrice: 7 + index }],
  }));
  const app = await open("../App.tsx", { platform: "windows", width: 1100, height: 640, clock: {}, storage: { testLibrary: JSON.stringify({
    games: [], orders: receipts, view: "orders", lang: "en", settings: { online: false },
  }) } });
  await app.waitFor("Order item 00");
  const row = app.layout("text:Order item 02")!.y;
  await app.scroll("id:order-list", 300);
  expect(app.layout("text:Order item 02")!.y < row).toBe(true);
  await app.wheel("id:order-list", { y: 20000 });
  await app.waitUntil(() => app.layout("text:Order item 74")?.clipped === false);
  expect(app.layout("text:Order item 00")?.clipped ?? true).toBe(true);
  await app.wheel("id:order-list", { y: -20000 });
  await app.waitUntil(() => app.layout("text:Order item 00")?.clipped === false);
  await app.type("id:order-search", "0074");
  await app.waitFor("Order item 74");
  expect(app.shows("Order item 00")).toBe(false);
});

test("restoring the same sync timestamp clears receipts from the open orders page", async () => {
  const data = { games: [], view: "orders", lang: "en", sync: { libAt: 1000 }, settings: { online: false } };
  const app = await open("../App.tsx", {
    ...desktop, storage: { testLibrary: JSON.stringify({ ...data, orders: purchases }) },
  });
  await app.waitFor("id:order-search");
  app.onPick(() => [{ name: "library.json", data: new TextEncoder().encode(JSON.stringify({ app: "xbox-metacritic", data })) }]);
  app.onDialog(d => d.buttons[1]);
  await app.press("id:settings");
  await app.press("Restore backup");
  await app.waitUntil(() => JSON.parse(app.storage().testLibrary).orders.length === 0);
  expect(app.shows("id:orders-empty")).toBe(true);
  expect(app.shows("Old Forza title")).toBe(false);
});

test("the orders page is reachable with an empty library and mobile navigation stays inside the screen", async () => {
  const width = 360, height = 740;
  const safeArea = { top: 35, bottom: 48 };
  const app = await open("../App.tsx", { platform: "android", width, height, safeArea, storage });
  for (const id of ["library", "discover", "stats", "orders", "settings"]) {
    const box = app.layout("id:" + id)!;
    expect(!!box && box.width > 0 && box.height > 0 && !box.hidden).toBe(true);
    expect(box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
    expect(box.y >= safeArea.top - 1 && box.y + box.height <= height - safeArea.bottom + 1).toBe(true);
  }
  await app.press("id:orders");
  await app.waitFor("id:orders-empty");
  await app.press("id:library");
  await app.waitFor("Connect with Xbox");
  expect(app.shows("id:dice")).toBe(false);
  await app.press("id:library-tools");
  expect(app.enabled("id:dice")).toBe(false);
  expect(app.shows("id:tool-hunter")).toBe(true);
  expect(app.shows("id:tool-series")).toBe(true);
  expect(app.shows("id:tool-installs")).toBe(true);
});

test("the translated navigation fits on both sides of desktop layout changes", async () => {
  for (const lang of availableLocales()) {
    const library = JSON.stringify({ lang, games: [{ id: "m:halo", name: "Halo", source: "manual" }], settings: { online: false } });
    const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: library } });
    expect(app.accessibility("id:library")?.name).toBe(t("library", { locale: lang }));
    for (const width of [320, 640, 760, 940, 1160]) {
      await app.setViewport(width, 740);
      const box = app.layout("id:settings")!;
      expect(box.x >= -1 && box.x + box.width <= width + 1).toBe(true);
      expect(app.layout("id:library")!.x > box.x).toBe(lang === "ar");
    }
  }
});
