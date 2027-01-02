import { expect, test, type StubRequest } from "nsh/test";
import { open } from "./openApp";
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

test("orders show and search all states except intermediate states", async () => {
  const visible = ["Purchased", "Refunded", "RefundFailed", "ChargedBack", "Absense", "Abandoned", "Canceled", "Cancelled", "Unknown", null];
  const hidden = ["Editing", "CheckingOut", "Ordered", "Pending"];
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
  expect(app.shows(t("orders.count", { count: visible.length, locale: "en" }))).toBe(true);
  for (const state of visible) expect(app.shows(`Allowed ${state ?? "Missing"}`)).toBe(true);
  for (const state of hidden) expect(app.shows(`Excluded ${state ?? "Missing"}`)).toBe(false);

  await app.type("id:order-search", "Excluded");
  await app.waitFor(t("orders.noMatches", { locale: "en" }));
  expect(app.shows(t("orders.count", { count: 0, locale: "en" }))).toBe(true);
  await app.clear("id:order-search");
  await app.type("id:order-search", "Allowed Absense");
  await app.waitFor("Allowed Absense");
  expect(app.shows("Absense")).toBe(true);
  expect(app.shows(t("orders.count", { count: 1, locale: "en" }))).toBe(true);
  expect(app.shows("Allowed Purchased")).toBe(false);

  const empty = await openOrders(receipts.slice(visible.length));
  await empty.waitFor("id:orders-empty");
  expect(empty.shows(t("orders.count", { count: 0, locale: "en" }))).toBe(true);
});

test("orders combine local dates, status and original currency filters", async () => {
  const receipts = [
    { orderDate: new Date(2025, 0, 1, 0, 30).toISOString(), orderState: "Absense", currencyCode: "USD", totalAmount: 10,
      payments: [{ currencyCode: "JPY", amount: 100 }],
      localPrice: { currency: "GBP", totalMinor: 800, lines: [800], rates: { USD: { rate: 1.25, date: "2025-01-01" } } },
      orderLineItems: [{ ...line(productId, "0001", "Local boundary"), currencyCode: "EUR", totalAmount: 10 }] },
    { orderDate: "2025-02-01T00:00:00Z", orderState: "Purchased", currencyCode: "USD",
      orderLineItems: [line(productId, "0002", "February purchase")] },
    { orderDate: "2024-05-01T00:00:00Z", orderState: "Canceled", currencyCode: "USD",
      orderLineItems: [line(productId, "0003", "Canceled order")] },
    { orderDate: "2024-05-02T00:00:00Z", orderState: "Cancelled", currencyCode: "USD",
      orderLineItems: [line(productId, "0004", "Cancelled order")] },
    { orderState: null, currencyCode: "GBP", orderLineItems: [line(productId, "0005", "Missing status")] },
    { orderDate: "2023-01-01T00:00:00Z", orderState: "Mystery", currencyCode: "GBP",
      orderLineItems: [line(productId, "0006", "Mystery order")] },
    { orderDate: "2020-01-01T00:00:00Z", orderState: "Pending", currencyCode: "CHF",
      orderLineItems: [line(productId, "0007", "Pending order")] },
  ];
  const app = await open("../App.tsx", { ...desktop, clock: { time: Date.UTC(2027, 0, 1) }, storage: { testLibrary: JSON.stringify({
    games: [], orders: receipts, view: "orders", lang: "en", settings: { online: false },
  }) } });
  const choose = async (id: string, label: string) => {
    await app.press("id:" + id);
    await app.press("text:" + label);
  };
  const count = (value: number) => app.shows(t("orders.count", { count: value, locale: "en" }));
  await app.waitFor("Local boundary");
  expect(count(6)).toBe(true);
  await choose("order-year", "2025");
  await choose("order-month", "January");
  await app.type("id:order-search", "no such order");
  await choose("order-state", "Absense");
  await choose("order-currency", "EUR");
  await app.clear("id:order-search");
  await app.waitFor("Local boundary");
  expect(count(1)).toBe(true);
  for (const currency of ["JPY", "USD"]) {
    await choose("order-currency", currency);
    expect(app.shows("Local boundary") && count(1)).toBe(true);
  }
  await choose("order-currency", "GBP");
  await app.waitFor(t("orders.noMatches", { locale: "en" }));
  expect(count(0)).toBe(true);
  for (const id of ["order-year", "order-month", "order-state", "order-currency", "orders-clear-filters", "order-search"]) {
    expect(app.shows("id:" + id)).toBe(true);
  }
  await app.press("id:order-currency");
  for (const currency of ["USD", "EUR", "JPY", "GBP"]) expect(app.shows("text:" + currency)).toBe(true);
  expect(app.shows("text:CHF")).toBe(false);
  await app.press("text:EUR");
  await app.waitFor("Local boundary");
  await app.type("id:order-search", "no such order");
  await app.waitFor(t("orders.noMatches", { locale: "en" }));
  await app.press("id:order-state");
  for (const value of ["Absense", "Mystery", t("orders.cancelled", { locale: "en" }), t("orders.unknown", { locale: "en" })]) {
    expect(app.shows("text:" + value)).toBe(true);
  }
  expect(app.shows("text:Pending")).toBe(false);
  await app.press("text:Mystery");
  await app.press("id:orders-clear-filters");
  expect(count(6)).toBe(true);
  expect(app.shows("Local boundary") && app.shows("February purchase")).toBe(true);

  await app.type("id:order-search", "no such order");
  await choose("order-state", "Mystery");
  await app.clear("id:order-search");
  await app.waitFor("Mystery order");
  expect(count(1)).toBe(true);
  await app.type("id:order-search", "no such order");
  await choose("order-state", t("orders.unknown", { locale: "en" }));
  await app.clear("id:order-search");
  await app.waitFor("Missing status");
  expect(count(1)).toBe(true);
  await app.type("id:order-search", "no such order");
  await choose("order-state", t("orders.cancelled", { locale: "en" }));
  await app.clear("id:order-search");
  await app.waitFor("Canceled order");
  expect(app.shows("Cancelled order") && count(2)).toBe(true);
  await app.press("id:orders-clear-filters");
  expect(count(6)).toBe(true);
});

test("orders sort dates in both directions, keeping ties and undated orders stable", async () => {
  const receipts = [
    { orderState: "Purchased", currencyCode: "USD", orderLineItems: [line(productId, "0000", "Undated")] },
    { orderDate: "2025-01-01", orderState: "Purchased", currencyCode: "USD", orderLineItems: [line(productId, "0001", "Equal first")] },
    { orderDate: "2024-01-01", orderState: "Purchased", currencyCode: "USD", orderLineItems: [line(productId, "0002", "Earlier")] },
    { orderDate: "2025-01-01", orderState: "Purchased", currencyCode: "USD", orderLineItems: [line(productId, "0003", "Equal second")] },
    { orderDate: "2026-01-01", orderState: "Refunded", currencyCode: "EUR", orderLineItems: [line(productId, "0004", "Newest")] },
  ];
  const app = await open("../App.tsx", { ...desktop, storage: { testLibrary: JSON.stringify({
    games: [], orders: receipts, view: "orders", lang: "en", settings: { online: false },
  }) } });
  const order = (titles: string[]) => {
    const texts = app.texts();
    const positions = titles.map(title => texts.indexOf(title));
    expect(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1]))).toBe(true);
  };
  await app.waitFor("Equal first");
  order(["Newest", "Equal first", "Equal second", "Earlier", "Undated"]);
  await app.press("id:order-sort");
  await app.press("text:" + t("orders.oldest", { locale: "en" }));
  order(["Earlier", "Equal first", "Equal second", "Newest", "Undated"]);
  await app.press("id:order-currency");
  await app.press("text:USD");
  order(["Earlier", "Equal first", "Equal second", "Undated"]);
  expect(app.shows("Newest")).toBe(false);
  await app.press("id:order-sort");
  await app.press("text:" + t("orders.newest", { locale: "en" }));
  order(["Equal first", "Equal second", "Earlier", "Undated"]);
  await app.press("id:order-sort");
  await app.press("text:" + t("orders.oldest", { locale: "en" }));
  await app.press("id:orders-clear-filters");
  order(["Newest", "Equal first", "Equal second", "Earlier", "Undated"]);
});

test("order filters fit a narrow screen at a larger font scale", async () => {
  const width = 360;
  const app = await open("../App.tsx", { platform: "android", width, height: 900, fontScale: 1.6, storage: { testLibrary: JSON.stringify({
    games: [], orders: purchases, view: "orders", lang: "en", settings: { online: false },
  }) } });
  await app.waitFor("id:order-list");
  for (const id of ["order-year", "order-month", "order-state", "order-currency", "order-sort", "orders-clear-filters", "order-search", "orders-horizontal"]) {
    const box = app.layout("id:" + id)!;
    expect(!!box && !box.hidden && box.width > 0 && box.height > 0 && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
  }
  expect(app.layout("id:order-list")!.width > app.layout("id:orders-horizontal")!.width).toBe(true);
  expect(app.layout("id:order-year")!.y).toBe(app.layout("id:order-month")!.y);
  expect(app.layout("id:order-state")!.y).toBe(app.layout("id:order-currency")!.y);
  expect(app.layout("id:order-state")!.y > app.layout("id:order-year")!.y).toBe(true);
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

for (const [width, fontScale] of [[1100, 1], [640, 1.5]]) {
  test(`Windows orders keep their identities while scrolling across pages at ${width}px and ${fontScale} font scale`, async () => {
    const receipts = Array.from({ length: 75 }, (_, index) => ({
      orderDate: new Date(2025, 0, 1, 0, 74 - index).toISOString(),
      orderState: index % 5 === 0 || index === 32 ? "Absense" : "Purchased",
      currencyCode: index % 10 === 9 ? "EUR" : "USD", totalAmount: 123.45 + index,
      orderLineItems: [{ ...line("9NBLGGH4R" + String(index).padStart(3, "0"),
        String(index).padStart(4, "0"), "Order item " + String(index).padStart(2, "0") +
          (index % 4 === 1 ? " with a long title to wrap across the receipt row ".repeat(3) : "")), unitPrice: 7 + index }],
    }));
    const app = await open("../App.tsx", { platform: "windows", width, fontScale, height: 640, clock: {}, storage: { testLibrary: JSON.stringify({
      games: [], orders: [...receipts, { orderDate: new Date(2025, 0, 1).getTime() - 1, orderState: "Purchased",
        currencyCode: "USD", orderLineItems: [line(productId, "9999", "Previous local year")] }], view: "orders", lang: "en", settings: { online: false },
    }) } });
    await app.waitFor("Order item 00");
    await app.press("id:order-year");
    await app.press("text:2025");
    await app.press("id:order-month");
    await app.press("text:January");
    expect(app.shows("Previous local year")).toBe(false);
    await app.press("id:order-currency");
    await app.press("text:USD");
    await app.waitUntil(() => app.shows(t("orders.count", { count: 68, locale: "en" })));
    const seen = new Set<number>();
    for (let step = 0; step < 120; step++) {
      const viewport = app.layout("id:order-list")!;
      const texts = app.texts();
      const visible = texts.flatMap(text => {
        const match = /^Order item (\d{2})(?: |$)/.exec(text);
        if (!match) return [];
        const index = Number(match[1]);
        const title = app.layout("text:" + text);
        return title && !title.hidden && Math.min(title.y + title.height, viewport.y + viewport.height) - Math.max(title.y, viewport.y) >= 16
          ? [{ index, title }] : [];
      });
      expect(visible.length > 0).toBe(true);
      for (const { index, title } of visible) {
        expect(title.x >= viewport.x && title.x + title.width <= viewport.x + viewport.width + 1).toBe(true);
        seen.add(index);
        const product = "9NBLGGH4R" + String(index).padStart(3, "0");
        const sku = "SKU " + String(index).padStart(4, "0");
        const label = texts.find(text => text.includes(product) && text.includes(sku));
        expect(!!label && app.layout("text:" + label)!.y >= title.y).toBe(true);
      }
      if (seen.has(74)) break;
      await app.wheel("id:order-list", { y: 180 });
    }
    expect(seen.has(34) && seen.has(35) && seen.has(74)).toBe(true);
    expect(app.layout("text:Order item 00")?.clipped ?? true).toBe(true);
    for (let step = 0; step < 120 && app.layout("text:Order item 00")?.clipped !== false; step++) {
      await app.wheel("id:order-list", { y: -180 });
    }
    expect(app.layout("text:Order item 00")?.clipped).toBe(false);
    for (let step = 0; step < 60 && app.layout("text:Order item 74")?.clipped !== false; step++) {
      await app.wheel("id:order-list", { y: 400 });
    }
    await app.press("id:order-sort");
    await app.press("text:" + t("orders.oldest", { locale: "en" }));
    await app.waitUntil(() => app.layout("text:Order item 74")?.clipped === false);
    expect(app.layout("text:Order item 74")!.y < app.layout("id:order-list")!.y + 150).toBe(true);
    await app.type("id:order-search", "0074");
    await app.waitFor("Order item 74");
    expect(app.shows("Order item 00")).toBe(false);
  }, 90000);
}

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
