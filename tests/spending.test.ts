import { expect, open, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { Game, Order } from "../src/core/state";
import { formatSpending, purchaseForGame, spendingSummary } from "../src/services/money";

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
    { year: 2026, month: 5, currency: "USD", minor: 1000, discountMinor: null },
    { year: 2025, month: 1, currency: "USD", minor: 30, discountMinor: 20 },
  ]);
  expect(summary.skipped).toBe(0);
  setLocale("en");
  expect(formatSpending(summary, 2025)).toBe("USD 0.30");
  expect(formatSpending(summary, 2026, 5)).toBe("USD 10.00");
  setLocale(null);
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
    { year: 2026, month: 1, currency: "EUR", minor: 525, discountMinor: null },
    { year: 2026, month: 1, currency: "JPY", minor: 600, discountMinor: null },
    { year: 2026, month: 1, currency: "USD", minor: 1110, discountMinor: null },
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

test("spending report shows the yearly totals and the lowest cost per hour", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800, storage: { testLibrary: JSON.stringify({
    lang: "en", settings: { online: false },
    games: [{ id: "p:HOURLY", name: "Hourly", productId: "HOURLY", source: "xbox", skuIds: ["1"], minutes: 120 }],
    orders: [order("2026-02-01T12:00:00Z", [line("HOURLY", 10)], { totalAmount: 10 })],
  }) } });
  await app.press("id:stats");
  await app.press("id:report-spending");
  await app.waitFor("id:spending-report");
  const total = new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(10);
  const perHour = new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(5);
  expect(app.texts().join(" ")).toContain(total);
  expect(app.texts().join(" ")).toContain(perHour + " per hour");
});
