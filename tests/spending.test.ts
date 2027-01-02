import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { setLocale } from "nsh/i18n";
import { formatMinor } from "../src/services/money";

const date = (value: string) => new Date(value).getTime();
const line = (productId: string, paidAmount?: number | string, fields: object = {}) =>
  ({ productId, skuId: "1", title: productId, billingState: "Charged", paidAmount, ...fields });
const order = (orderDate: string, orderLineItems: object[], fields: object = {}) => ({
  orderDate: date(orderDate), orderState: "Purchased", currencyCode: "USD", orderLineItems, ...fields,
});

test("spending formats fractional and missing minor units", () => {
  setLocale("en");
  expect(formatMinor(30, "USD")).toBe("0.30");
  expect(formatMinor(1000, "USD")).toBe("10.00");
  expect(formatMinor(null, "USD")).toBe("—");
  setLocale(null);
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
    games: [{ id: "p:HOURLY", name: "Hourly", productId: "HOURLY", source: "xbox", skuIds: ["1"] }],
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
