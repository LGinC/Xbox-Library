import { expect, open, test } from "nsh/test";
import { convertMinor, localSpending, localTotals } from "../src/services/exchange";
import type { Order } from "../src/core/state";
import { currencyForLanguage } from "../src/ui/currency";

const api = "GET https://api.frankfurter.dev/v2/rates*";
const quote = (rate: number, date = "2024-06-07") => ({ rate, date });
const receipt = (productId: string, currencyCode: string, totalAmount: number, date = "2024-06-08"): Order => ({
  orderDate: Date.parse(date), orderState: "Purchased", currencyCode, totalAmount,
  orderLineItems: [{ productId, skuId: "0001", title: productId, billingState: "Charged", totalAmount }],
});
const size = { width: 1180, height: 940, reducedMotion: true };
const library = {
  view: "orders", lang: "zh-CN", settings: { online: true },
  games: [{ name: "Price check", source: "xbox", id: "p:PAID", productId: "PAID", skuIds: ["0001"] }],
  orders: [receipt("PAID", "USD", 10), receipt("DOMESTIC", "CNY", 5), receipt("FREE", "HKD", 0),
    receipt("PAID2", "USD", 4, "2024-06-10")],
};

test("conversion rounds in the target minor units, including zero and three digit currencies", () => {
  expect(convertMinor(100, "USD", "CNY", quote(.125))).toBe(800);
  expect(convertMinor(1, "USD", "CNY", quote(.4))).toBe(3);
  expect(convertMinor(-1, "USD", "CNY", quote(.4))).toBe(-3);
  expect(convertMinor(100, "JPY", "KWD", quote(400))).toBe(250);
  expect(convertMinor(101, "KWD", "JPY", quote(.002))).toBe(51);
  expect(convertMinor(1, "EUR", "USD", quote(0))).toBe(null);
  expect(convertMinor(1, "EUR", "USD")).toBe(null);
  expect(convertMinor(0, "EUR", "USD")).toBe(0);
  expect(convertMinor(1, "EUR", "EUR")).toBe(1);
  expect(["zh-CN","zh-TW","en","pt","ja","de","ar"].map(currencyForLanguage)).toEqual(["CNY","TWD","USD","BRL","JPY","EUR","SAR"]);
});

test("local totals convert net amounts after refunds and never add a stale or partial conversion", () => {
  const localPrice = { currency: "CNY", rates: { USD: quote(.125) }, totalMinor: 8000, lines: [8000] };
  const totals = localSpending([
    { ...library.orders[0], totalRefundAmount: 2, localPrice }, library.orders[1],
    { ...receipt("MIX", "USD", 10), currencyCode: undefined, totalAmount: undefined, localPrice,
      payments: [{ currencyCode:"USD", amount:5 }, { currencyCode:"EUR", amount:2 }] },
    receipt("NOQUOTE", "GBP", 7, "2023-03-03"),
  ], "CNY");
  expect(localTotals(totals, 2024).total).toBe(6900);
  expect(localTotals(totals, 2024).missing).toBe(1);
  expect(localTotals(totals, 2024).amounts.has("USD")).toBe(false);
  expect(localTotals(totals).missing).toBe(2);
  expect(localTotals(totals, 2023).total).toBe(null);
  expect(localTotals(localSpending([{ ...library.orders[0], localPrice }], "EUR")).total).toBe(null);
});

test("orders persist historical rates and amounts, show estimates offline and use each day's rate in spending", async () => {
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify(library) }, network: {
    [api]: { body: [
      { base:"CNY", quote:"USD", ...quote(.125) },
      { base:"CNY", quote:"USD", ...quote(.2, "2024-06-10") },
      { base:"EUR", quote:"USD", ...quote(.5, "2024-06-08") },
      { base:"CNY", quote:"USD", ...quote(-1, "2024-06-08") },
    ] },
  } });
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.waitUntil(() => saved().orders[0].localPrice?.totalMinor === 8000);
  expect(saved().orders[0].localPrice).toEqual({ currency: "CNY", rates: { USD: quote(.125) }, totalMinor: 8000, lines: [8000] });
  expect(saved().orders[3].localPrice.totalMinor).toBe(2000);
  expect(saved().orders[2].localPrice).toBe(undefined);
  expect(app.texts().join(" ")).toContain("≈ CNY");
  const calls = app.requests().filter(r => r.url.includes("frankfurter.dev"));
  expect(calls.map(r => r.url)).toEqual(["https://api.frankfurter.dev/v2/rates?from=2024-05-25&to=2024-06-24&base=CNY&quotes=USD"]);
  expect(calls[0].headers.Authorization).toBe(undefined);

  const reopened = await open("../App.tsx", { ...size, storage: app.storage() });
  await reopened.waitFor("id:order-search");
  expect(reopened.texts().join(" ")).toContain("80.00");
  expect(reopened.requests().some(r => r.url.includes("frankfurter.dev"))).toBe(false);

  const offline = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({ ...saved(), settings: { online:false } }) } });
  await offline.waitFor("id:order-search");
  expect(offline.texts().join(" ")).toContain("80.00");
  await offline.press("id:stats");
  await offline.press("id:report-spending");
  await offline.waitFor("id:spending-local-total");
  expect(offline.texts().join(" ")).toContain("105.00");
  expect(offline.accessibility("id:spending-row-USD")?.name).toContain("100.00");
  await offline.press("id:library");
  await offline.press("id:game-p:PAID");
  expect(offline.texts().join(" ")).toContain("80.00");
  expect(offline.requests().some(r => r.url.includes("frankfurter.dev"))).toBe(false);
});

test("an open game detail updates only its own order line and follows the selected currency", async () => {
  const purchase = receipt("OTHER", "USD", 30);
  purchase.orderLineItems.push({ ...library.orders[0].orderLineItems[0], retailPrice: 20 });
  purchase.totalAmount = 40;
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({
    ...library, view: "all", orders: [purchase],
  }) }, network: { [api]: req => {
    const yen = req.url.includes("base=JPY");
    return { delay: 1000, body: [{ base: yen ? "JPY" : "CNY", quote: "USD", ...quote(yen ? .01 : .125) }] };
  } } });
  const estimate = (code: string, value: number) => "id:details-purchase >> text:≈ " +
    new Intl.NumberFormat("zh-CN", { style: "currency", currency: code, currencyDisplay: "code" }).format(value);
  await app.press("id:game-p:PAID");
  expect(app.shows("id:details-purchase >> text:CNY · 正在获取历史汇率…")).toBe(true);
  await app.waitFor(estimate("CNY", 80));
  expect(app.shows("id:details-purchase >> text:-50%")).toBe(true);
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("id:local-currency");
  await app.press("JPY · 日元");
  await app.press("id:close");
  await app.press("id:game-p:PAID");
  expect(app.shows(estimate("CNY", 80))).toBe(false);
  await app.waitFor(estimate("JPY", 1000));
  expect(app.shows("id:details-purchase >> text:-50%")).toBe(true);
  expect(app.requests().filter(r => r.url.includes("frankfurter.dev")).length).toBe(2);
});

test("a manual currency replaces the saved conversion and survives language changes until auto is selected", async () => {
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({
    ...library, games: [], orders: [library.orders[0]],
  }) }, network: { [api]: req => {
    const base = req.url.includes("base=JPY") ? "JPY" : "CNY";
    return { body: [{ base, quote:"USD", ...quote(base === "JPY" ? .01 : .125) }] };
  } } });
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.waitUntil(() => saved().orders[0].localPrice?.currency === "CNY");
  await app.press("id:settings");
  await app.press("id:local-currency");
  await app.press("JPY · 日元");
  await app.waitUntil(() => saved().orders[0].localPrice?.currency === "JPY");
  expect(saved().orders[0].localPrice.totalMinor).toBe(1000);
  expect(saved().settings.localCurrency).toBe("JPY");
  await app.press("简体中文");
  await app.press("English");
  await app.waitFor("Settings");
  expect(saved().orders[0].localPrice.currency).toBe("JPY");
  await app.press("id:local-currency");
  await app.press("Match app language · USD");
  await app.waitUntil(() => !saved().orders[0].localPrice);
  expect(saved().settings.localCurrency).toBe("auto");
  await app.press("English");
  await app.press("简体中文");
  await app.waitUntil(() => saved().orders[0].localPrice?.currency === "CNY");
  expect(saved().orders[0].localPrice.totalMinor).toBe(8000);
  await app.press("id:close");
  expect(app.texts().join(" ")).toContain("80.00");
});

test("one unsupported currency cannot prevent other quotes or count as a zero estimate", async () => {
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({
    ...library, orders: [receipt("OK","USD",10), receipt("MISSING","ZZZ",3), receipt("OLD","JPY",10)],
  }) }, network: { [api]: request => request.url.includes("ZZZ") ? {status:422} : { body:[
    {base:"CNY", quote:"USD", ...quote(.125)},
    {base:"CNY", quote:"JPY", ...quote(20,"2024-05-24")},
    {base:"CNY", quote:"JPY", ...quote(20,"2024-06-23")},
  ] } } });
  const saved = () => JSON.parse(app.storage().testLibrary).orders;
  await app.waitUntil(() => saved()[0].localPrice?.totalMinor === 8000);
  expect(saved()[1].localPrice).toBe(undefined);
  expect(saved()[2].localPrice).toBe(undefined);
  await app.waitUntil(() => app.texts().join(" ").includes("暂无历史汇率"));
  await app.press("id:stats");
  await app.press("id:report-spending");
  await app.waitFor("有 2 笔订单缺少汇率，未计入折算合计。");
  expect(app.texts().join(" ")).toContain("80.00");
  expect(app.accessibility("id:spending-row-ZZZ")?.name).toContain("3.00");
});

test("rates around the order date, including a later date or the previous year, are reused", async () => {
  const app = await open("../App.tsx", { ...size, storage: { testLibrary: JSON.stringify({
    ...library, games: [], orders: [
      receipt("EARLY", "USD", 10, "2024-01-01"),
      receipt("FWD", "USD", 10, "2024-06-08"),
      receipt("TIE", "GBP", 10, "2024-06-08"),
    ],
  }) }, network: { [api]: { body: [
    { base: "CNY", quote: "USD", ...quote(.14, "2023-12-29") },
    { base: "CNY", quote: "USD", ...quote(.2, "2024-06-09") },
    { base: "CNY", quote: "GBP", ...quote(.1, "2024-06-07") },
    { base: "CNY", quote: "GBP", ...quote(.11, "2024-06-09") },
  ] } } });
  const saved = () => JSON.parse(app.storage().testLibrary).orders;
  await app.waitUntil(() => saved().every((order: { localPrice?: unknown }) => order.localPrice));
  expect(saved()[0].localPrice.totalMinor).toBe(7143);
  expect(saved()[0].localPrice.rates.USD.date).toBe("2023-12-29");
  expect(saved()[1].localPrice.totalMinor).toBe(5000);
  expect(saved()[1].localPrice.rates.USD.date).toBe("2024-06-09");
  expect(saved()[2].localPrice.totalMinor).toBe(10000);
  expect(saved()[2].localPrice.rates.GBP.date).toBe("2024-06-07");
  const urls = app.requests().filter(r => r.url.includes("frankfurter.dev")).map(r => r.url);
  expect(urls).toEqual(["https://api.frankfurter.dev/v2/rates?from=2023-12-18&to=2024-06-22&base=CNY&quotes=GBP,USD"]);
});

test("transient rate failures are retried and the orders page offers a retry", async () => {
  let calls = 0;
  const app = await open("../App.tsx", { ...size, clock: {}, storage: { testLibrary: JSON.stringify({
    ...library, games: [], orders: [receipt("PAID", "USD", 10, "2024-06-08")],
  }) }, network: {
    [api]: () => {
      calls++;
      return calls <= 3 ? { status: 503 } : { body: [{ base: "CNY", quote: "USD", ...quote(.125, "2024-06-08") }] };
    },
  } });
  const saved = () => JSON.parse(app.storage().testLibrary).orders;
  await app.waitFor("id:orders-rates-retry");
  expect(calls).toBe(3);
  expect(saved()[0].localPrice).toBe(undefined);
  expect(app.texts().join(" ")).toContain("部分历史汇率暂时无法获取。");
  await app.press("id:orders-rates-retry");
  await app.waitUntil(() => saved()[0].localPrice?.totalMinor === 8000);
  expect(calls).toBe(4);
  await app.waitUntil(() => !app.shows("id:orders-rates-retry"));
  expect(app.texts().join(" ")).toContain("80.00");
});
