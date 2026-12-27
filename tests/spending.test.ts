import { expect, open, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { Game, Order } from "../src/core/state";
import { formatMinor, purchaseForGame, spendingSummary, spendingTotals } from "../src/services/money";

const date = (value: string) => new Date(value).getTime();
const line = (productId: string, paidAmount?: number | string, fields: object = {}) =>
  ({ productId, skuId: "1", title: productId, billingState: "Charged", paidAmount, ...fields });
const order = (orderDate: string, orderLineItems: Order["orderLineItems"], fields: object = {}): Order => ({
  orderDate: date(orderDate), orderState: "Purchased", currencyCode: "USD", orderLineItems, ...fields,
});
const game = (productId: string, fields: Partial<Game> = {}): Game => ({
  id: productId, name: productId, title: productId, productId, skuIds: ["1"], played: false, sus: false, ...fields,
});

test("spending sums minor units by year and currency and handles partial refunds", () => {
  const orders = [
    order("2025-01-03T12:00:00Z", [line("A", "0.10", { discountAmount: "-0.20" })], { totalAmount: "0.10" }),
    order("2025-01-04T12:00:00Z", [line("B", "0.20")], { totalAmount: "0.20" }),
    order("2026-05-01T12:00:00Z", [line("C", "12.34", { refundAmount: "2.34" })], { totalAmount: "12.34", totalRefundAmount: "2.34" }),
    order("2026-05-02T12:00:00Z", [line("D", "20.00", { billingState: "Refunded" })],
      { orderState: "Refunded", totalAmount: "20.00", totalRefundAmount: "20.00" }),
    order("2026-05-02T12:00:00Z", [line("P", "999")], { orderState: "Pending", totalAmount: "999" }),
  ];
  const summary = spendingSummary(orders, []);
  expect(summary.buckets).toEqual([
    { year: 2026, month: 5, currency: "USD", minor: 1000, discountMinor: null, rateSum: 0, rateCount: 0 },
    { year: 2025, month: 1, currency: "USD", minor: 30, discountMinor: 20, rateSum: 2000 / 30, rateCount: 1 },
  ]);
  expect(summary.skipped).toBe(0);
  setLocale("en");
  expect(formatMinor(spendingTotals(summary, 2025)[0].minor, "USD")).toBe("0.30");
  expect(formatMinor(spendingTotals(summary, 2026, 5)[0].minor, "USD")).toBe("10.00");
  expect(spendingTotals(summary, 2026, 1)).toEqual([]);
  setLocale(null);
});

test("spending rows distinguish missing discounts and unplayed amounts from recorded zeroes", () => {
  const summary = spendingSummary([
    order("2025-01-01", [line("FREE", 0, { discountAmount: 0 })]),
    order("2026-02-01", [line("FULL", 14, { discountAmount: 3 })]),
    order("2026-02-02", [line("PLAYED", 500)], { currencyCode: "JPY" }),
  ], [game("FREE"), game("FULL"), game("PLAYED", { played: true })]);
  expect(spendingTotals(summary)).toEqual([
    { currency:"JPY", minor:500, discountMinor:null, unplayedMinor:null, averageDiscount:null },
    { currency:"USD", minor:1400, discountMinor:300, unplayedMinor:1400, averageDiscount:300 / 17 },
  ]);
  expect(spendingTotals(summary, 2025)).toEqual([
    { currency:"USD", minor:0, discountMinor:null, unplayedMinor:0, averageDiscount:null },
  ]);
});

test("mixed currencies and split payments stay separate and unknown orders are skipped", () => {
  const orders = [
    order("2026-01-01T00:00:00Z", [line("A", "10"), line("B", "5.25", { currencyCode: "EUR" })], { totalAmount: "15.25" }),
    order("2026-01-02T00:00:00Z", [line("C")], { currencyCode: undefined,
      payments: [{ currencyCode: "USD", amount: "1.10" }, { currencyCode: "JPY", amount: "600" }] }),
    order("2026-01-03T00:00:00Z", [line("D")], { totalAmount: undefined }),
    order("2026-01-04T00:00:00Z", [line("E", "10")], { orderState: "Refunded", totalAmount: "10" }),
    order("2026-01-05T00:00:00Z", [line("F", "10")], { orderState: "Cancelled", totalAmount: "10" }),
  ];
  const summary = spendingSummary(orders, []);
  expect(summary.buckets).toEqual([
    { year: 2026, month: 1, currency: "EUR", minor: 525, discountMinor: null, rateSum: 0, rateCount: 0 },
    { year: 2026, month: 1, currency: "JPY", minor: 600, discountMinor: null, rateSum: 0, rateCount: 0 },
    { year: 2026, month: 1, currency: "USD", minor: 1110, discountMinor: null, rateSum: 0, rateCount: 0 },
  ]);
  expect(summary.skipped).toBe(2);
});

test("purchase attribution excludes ambiguous products and uses each currency's minor units", () => {
  const orders = [
    order("2026-02-01T00:00:00Z", [line("A", "1.005")]),
    order("2026-02-01T00:00:00Z", [line("B", "1.2345", { currencyCode: "KWD" })], { currencyCode: "KWD" }),
    order("2026-02-01T00:00:00Z", [line("C", "9")]),
    order("2026-02-01T00:00:00Z", [line("D", "9", { payments: [{ currencyCode: "USD", refundAmount: 2 }] })]),
    order("2026-02-01T00:00:00Z", [line("E", "9")]),
  ];
  const games = [game("A"), game("B", { minutes: 60 }), game("C"), game("C", { id: "copy" }),
    game("D"), game("E", { owned: false, subscription: "GamePass" })];
  const summary = spendingSummary(orders, games);
  expect(summary.games.map(item => [item.game.id, item.currency, item.minor, item.digits])).toEqual([
    ["A", "USD", 101, 2], ["B", "KWD", 1235, 3],
  ]);
  expect(purchaseForGame(games[4], orders)).toBe(null);
});

test("one order with multiple SKUs of a game counts only the owned SKU once", () => {
  const lines = [line("A", 10), line("A", 30, { skuId: "2" }), line("B", 20)];
  const summary = spendingSummary([order("2026-02-01", lines)], [game("A"), game("B"), game("C")]);
  expect(summary.games.map(item => [item.game.id, item.minor])).toEqual([["A", 1000], ["B", 2000]]);
});

test("a refund repeated in order and payment details is subtracted once", () => {
  const summary = spendingSummary([order("2026-01-01T00:00:00Z", [line("A", 10, { refundAmount: 2,
    payments: [{ currencyCode: "USD", amount: 10, refundAmount: 2 }] })], { totalAmount: 10,
    payments: [{ currencyCode: "USD", amount: 10, refundAmount: 2 }] })], []);
  expect(summary.buckets[0].minor).toBe(800);
});

test("unknown line refunds do not become spending or a game purchase", () => {
  const refunded = order("2026-03-01T00:00:00Z", [line("A", 10, { billingState: "Refunded" })], { totalAmount: 10 });
  const previous = order("2025-01-01T00:00:00Z", [line("A", 10)], { totalAmount: 10 });
  const summary = spendingSummary([previous, refunded], [game("A")]);
  expect(summary.skipped).toBe(1);
  expect(summary.games).toEqual([]);
  expect(summary.buckets.length).toBe(1);
});

test("discounts on cancelled lines are excluded", () => {
  const summary = spendingSummary([order("2026-03-01T00:00:00Z", [
    line("A", 10, { discountAmount: 2 }), line("B", 10, { billingState: "Cancelled", discountAmount: 50 }),
  ], { totalAmount: 10 })], []);
  expect(summary.buckets[0].discountMinor).toBe(200);
});

test("discounts use original SKU prices and average eligible lines across months without rounding", () => {
  const summary = spendingSummary([
    order("2025-01-01", [
      line("SALE", 30, { retailPrice: "30.00", listPrice: "15.00", quantity: 2, isTaxIncluded: true, taxAmount: 5 }),
      line("FULL", 10, { retailPrice: 10, listPrice: 10 }),
      line("CODE", 0, { retailPrice: 100, listPrice: 0, discountAmount: 100 }),
      line("UNKNOWN", 2, { listPrice: 2 }),
    ], { totalAmount: 42 }),
    order("2025-02-01", [line("TAX", "8.80", { retailPrice: 10, listPrice: 8, isTaxIncluded: false, taxAmount: "0.80" })]),
    order("2025-03-01", [line("REFUND", 20, { retailPrice: 30 })], { totalAmount: 20, totalRefundAmount: 5 }),
  ], []);
  expect(spendingTotals(summary, 2025)).toEqual([
    { currency: "USD", minor: 6580, discountMinor: 3200, unplayedMinor: null, averageDiscount: 70 / 3 },
  ]);
  expect(spendingTotals(summary, 2025, 1)[0].averageDiscount).toBe(25);
  expect(spendingTotals(summary, 2025, 3)[0].averageDiscount).toBe(null);
});

test("a split payment counts each SKU once and never treats an invalid original price as savings", () => {
  const summary = spendingSummary([
    order("2025-01-01", [
      line("JPY", 300, { currencyCode: "JPY", retailPrice: 500 }),
      line("USD", 3, { currencyCode: "USD", retailPrice: 4 }),
    ], { currencyCode: undefined, payments: [
      { currencyCode: "JPY", amount: 200 }, { currencyCode: "JPY", amount: 100 }, { currencyCode: "USD", amount: 3 },
    ] }),
    order("2025-01-01", [line("BAD", 4, { retailPrice: 3 }), line("QTY", 5, { retailPrice: 15, quantity: 0 })]),
    order("2025-01-01", [line("FREE", 20, { retailPrice: 80 })], { totalAmount: 0 }),
  ], []);
  expect(spendingTotals(summary)).toEqual([
    { currency: "JPY", minor: 300, discountMinor: 200, unplayedMinor: null, averageDiscount: 40 },
    { currency: "USD", minor: 1200, discountMinor: 100, unplayedMinor: null, averageDiscount: 25 },
  ]);
});

test("spending report shows the yearly totals and the lowest cost per hour", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: { testLibrary: JSON.stringify({
    lang: "en", settings: { online: false },
    games: [{ id: "p:HOURLY", name: "Hourly", productId: "HOURLY", source: "xbox", skuIds: ["1"], minutes: 120 }],
    orders: [order("2026-02-01T12:00:00Z", [line("HOURLY", 10)], { totalAmount: 10 })],
  }) } });
  await app.press("id:stats");
  await app.press("id:report-spending");
  await app.waitFor("id:spending-report");
  const perHour = new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(5);
  expect(app.accessibility("id:spending-row-USD")?.name).toContain("10.00");
  expect(app.texts().join(" ")).toContain(perHour + " per hour");
});

test("recap shows every currency without exposing spending when hidden", async () => {
  const currencies = ["USD", "EUR", "GBP", "CAD", "JPY", "KWD", "XAF", "ZZZ"];
  const year = new Date().getFullYear();
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: { testLibrary: JSON.stringify({
    lang: "en", settings: { online: false },
    games: [{ ...game("HOURLY"), id: "p:HOURLY", source: "xbox" }],
    orders: currencies.map(currencyCode => order(`${year}-02-01T12:00:00Z`, [line("HOURLY", 10)], { currencyCode, totalAmount: 10 })),
  }) } });
  await app.press("id:stats");
  await app.press("id:report-recap");
  await app.waitFor("id:recap-poster");
  const poster = () => app.accessibility("id:recap-poster")?.name ?? "";
  const before = app.layout("id:recap-poster")!;
  expect(before.width).toBeGreaterThan(0);
  for (const currency of currencies) expect(poster().includes(currency)).toBe(false);
  await app.press("Show spending");
  const shown = app.layout("id:recap-poster")!;
  for (const currency of currencies) expect(poster()).toContain(currency);
  expect(poster()).toContain("United States US Dollar USD 10.00");
  expect(poster()).toContain("European Union Euro EUR 10.00");
  expect(poster()).toContain("Japan Japanese Yen JPY 10 ");
  expect(poster()).toContain("KWD 10.000");
  expect(poster()).toContain("CFA Franc XAF 10 ");
  expect(poster()).toContain("ZZZ 10.00");
  expect(Math.abs(shown.width - before.width)).toBeLessThan(1);
  expect(shown.height - before.height).toBeGreaterThan(before.width * 0.18);
  await app.press("Show spending");
  const hidden = app.layout("id:recap-poster")!;
  expect(Math.abs(hidden.height - before.height)).toBeLessThan(1);
  expect(poster().includes("US Dollar")).toBe(false);
  for (const currency of currencies) expect(poster().includes(currency)).toBe(false);
});
