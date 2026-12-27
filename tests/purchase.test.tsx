import { expect, open, test } from "nsh/test";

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
  expect(texts).toContain(new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(10.5));
  expect(texts.includes("999.00") || texts.includes("80.00") || texts.includes("70.00")).toBe(false);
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
  const hourly = new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(5);
  expect(app.texts().join(" ")).toContain(hourly + " per hour");
});
