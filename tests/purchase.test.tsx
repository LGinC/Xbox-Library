import { expect, test } from "nsh/test";
import { open } from "./openApp";

const product = (id: string, skuIds?: string[]) => ({ id: "p:" + id, productId: id, name: id, source: "xbox", skuIds });
const charged = (productId: string, skuId: string | null, paidAmount?: number | string) => ({
  productId, skuId, billingState: "Charged", paidAmount,
});
const order = (date: string, lines: object[], fields: object = {}) => ({
  orderDate: date, orderState: "Purchased", currencyCode: "USD", orderLineItems: lines, ...fields,
});
const options = (games: object[], orders: object[], lang = "en") => ({
  width: 1220, height: 800,
  storage: { testLibrary: JSON.stringify({ games, orders, lang, settings: { online: false } }) },
});

test("purchase details use the most recent charged line for the owned SKU", async () => {
  const games = [product("SALE", ["0001"]), product("OTHER", ["0002"])];
  const orders = [
    order("2023-01-01", [charged("SALE", "0001", 25)]),
    order("2024-01-01", [{ ...charged("SALE", "0001", 0), discountAmount: "-10.50" }, charged("OTHER", "0002", 99)], { totalAmount: 999 }),
    order("2025-01-01", [charged("SALE", "9999", 80)]),
    order("2026-01-01", [{ ...charged("SALE", "0001", 70), billingState: "Refunded" }], { orderState: "Refunded" }),
    order("2026-02-01", [{ ...charged("SALE", "0001", 60), billingState: "Pending" }]),
  ];
  const app = await open("../App.tsx", options(games, orders));
  await app.press("id:game-p:SALE");
  expect(app.shows("id:details-purchase")).toBe(true);
  const texts = app.texts().join(" ");
  expect(texts).toContain(new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(0));
  expect(texts.includes("10.50") || texts.includes("Discount") || texts.includes("Original price") || texts.includes("Full price")).toBe(false);
  expect(texts.includes("999.00") || texts.includes("80.00") || texts.includes("70.00")).toBe(false);
});

test("purchase details show the historical SKU price and savings for a paid game", async () => {
  const app = await open("../App.tsx", options([product("SALE", ["0001"])], [
    order("2024-01-01", [{ ...charged("SALE", "0001", 15), retailPrice: "20.00", listPrice: "15.00" }]),
  ]));
  await app.press("id:game-p:SALE");
  for (const text of ["Purchase price  $15.00", "-25%", "Original price  $20.00", "Discount  $5.00", "USD"]) {
    expect(app.shows("id:details-purchase >> text:" + text)).toBe(true);
  }
  expect(app.texts().some(text => text.includes("≈") || text.includes("exchange rate"))).toBe(false);
});

test("a full-price foreign purchase without a matching quote never shows a previous currency", async () => {
  const app = await open("../App.tsx", options([product("FULL")], [
    order("2024-01-01", [{ ...charged("FULL", "1", 12), retailPrice: 12 }], {
      localPrice: { currency: "JPY", rates: { USD: { date: "2024-01-01", rate: .01 } }, totalMinor: 1200, lines: [1200] },
    }),
  ], "zh-CN"));
  await app.press("id:game-p:FULL");
  expect(app.shows("id:details-purchase >> text:原价购入")).toBe(true);
  expect(app.shows("id:details-purchase >> text:CNY · 暂无历史汇率")).toBe(true);
  expect(app.texts().some(text => text.includes("JPY") || text.includes("优惠金额"))).toBe(false);
});

test("a long rate message fits on mobile and a free redemption needs no quote", async () => {
  const app = await open("../App.tsx", {
    ...options([product("PAID"), product("FREE")], [
      order("2024-01-01", [charged("PAID", "1", 10), { ...charged("FREE", "1", 0), retailPrice: 20 }]),
    ], "de"), platform: "android", width: 360,
  });
  await app.press("id:game-p:PAID");
  const card = app.layout("id:details-purchase")!;
  const missing = "id:details-purchase >> text:EUR · Historischer Wechselkurs nicht verfügbar";
  const hint = app.layout(missing)!;
  expect(hint.x >= card.x && hint.x + hint.width <= card.x + card.width).toBe(true);
  await app.press("id:close");
  await app.press("id:game-p:FREE");
  const zero = new Intl.NumberFormat("de", { style: "currency", currency: "EUR", currencyDisplay: "code" }).format(0);
  expect(app.shows("id:details-purchase >> text:" + zero)).toBe(true);
  expect(app.shows(missing)).toBe(false);
  expect(app.shows("id:details-purchase >> text:Vollpreis")).toBe(false);
  expect(app.shows("id:details-purchase >> text:" + (-1).toLocaleString("de", { style: "percent" }))).toBe(false);
});

test("purchase details omit ambiguous versions, refunds, order totals, and missing currency", async () => {
  const games = [product("MULTI"), product("TOTAL", ["1"]), product("MISSING", ["1"]),
    product("REFUNDED", ["1"]), product("WRONGSKU", ["1"]), product("MIXED", ["1"]),
    product("TIED", ["1"]), product("PARTIAL", ["1"])];
  const orders = [
    order("2024-01-01", [charged("MULTI", "1", 10)]),
    order("2025-01-01", [charged("MULTI", "2", 20)]),
    order("2024-01-01", [charged("TOTAL", "1")], { totalAmount: 18 }),
    order("2024-01-01", [charged("MISSING", "1", 19)], { currencyCode: null }),
    order("2024-01-01", [{ ...charged("REFUNDED", "1", 20), refundAmount: 3 }]),
    order("2024-01-01", [charged("WRONGSKU", "2", 21)]),
    order("2024-01-01", [{ ...charged("MIXED", "1", 22), payments: [{ currencyCode: "EUR", amount: 5 }] }]),
    order("2024-01-01", [charged("TIED", "1", 23)]),
    order("2024-01-01", [charged("TIED", "1", 24)]),
    order("2024-01-01", [charged("PARTIAL", "1", 25)], { totalRefundAmount: 3 }),
  ];
  const app = await open("../App.tsx", options(games, orders));
  for (const id of ["MULTI", "TOTAL", "MISSING", "REFUNDED", "WRONGSKU", "MIXED", "TIED", "PARTIAL"]) {
    await app.press("id:game-p:" + id);
    expect(app.shows("id:details-purchase")).toBe(false);
    await app.press("id:close");
  }
});

test("purchase details format an unambiguous line in the app language", async () => {
  const app = await open("../App.tsx", options([product("SINGLE")], [
    order("2024-01-01", [{ ...charged("SINGLE", "1", "42.50"), currencyCode: "EUR", discountAmount: 0 }]),
  ], "tr"));
  await app.press("id:game-p:SINGLE");
  expect(app.shows("id:details-purchase")).toBe(true);
  expect(app.texts().join(" ")).toContain(new Intl.NumberFormat("tr", { style: "currency", currency: "EUR" }).format(42.5));
});

test("purchase details show cost per hour when playtime is available", async () => {
  const app = await open("../App.tsx", options([{ ...product("HOURLY", ["1"]), minutes: 120 }], [
    order("2024-01-01", [charged("HOURLY", "1", 10)]),
  ]));
  await app.press("id:game-p:HOURLY");
  expect(app.shows("id:details-purchase >> text:Full price")).toBe(false);
  const hourly = new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(5);
  expect(app.texts().join(" ")).toContain(hourly + " per hour");
});
