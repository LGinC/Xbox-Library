import { expect, test } from "nsh/test";
import { open } from "./openApp";

const game = (productId: string, minutes = 0) => ({
  id: "p:" + productId, name: productId, productId, source: "xbox", skuIds: ["1"], minutes,
});
const order = (year: number, productId: string, currencyCode: string, paidAmount: number, discountAmount?: number) => ({
  orderDate: new Date(`${year}-03-01T12:00:00Z`).getTime(), orderState: "Purchased", currencyCode, totalAmount: paidAmount,
  orderLineItems: [{ productId, skuId: "1", title: productId, billingState: "Charged", paidAmount, discountAmount }],
});
const library = JSON.stringify({
  lang: "zh-CN", settings: { online: false, rule: false },
  games: [game("OLD"), game("NEW", 30), game("JAPAN", 60)],
  orders: [order(2025, "OLD", "USD", 12, 3), order(2026, "NEW", "USD", 20, 2),
    order(2026, "JAPAN", "JPY", 1234), order(2026, "UNKNOWN", "ZZZ", 7.5)],
});

async function openSpending(width: number, platform?: "android", data = library, fontScale = 1) {
  const app = await open("../App.tsx", { width, height: 800, platform, fontScale, storage: { testLibrary: data } });
  await app.waitFor("id:stats");
  await app.press("id:stats");
  await app.press("id:report-spending");
  await app.waitFor("id:spending-report");
  return app;
}

test("spending analysis localizes currencies and filters yearly totals", async () => {
  const app = await openSpending(1220);
  const usd = () => app.accessibility("id:spending-row-USD")?.name ?? "";
  for (const text of ["美国", "美元", "USD", "已知净消费 32.00", "已知折扣 5.00", "已购未玩游戏 12.00"]) {
    expect(usd()).toContain(text);
  }
  expect(!!app.layout("id:spending-flag-USD")).toBe(true);
  expect(app.accessibility("id:spending-row-JPY")?.name).toContain("日本");
  expect(app.accessibility("id:spending-row-JPY")?.name).toContain("日元");
  expect(app.accessibility("id:spending-row-JPY")?.name).toContain("1,234");

  await app.press("id:spending-row-USD");
  const year2025 = app.accessibility("id:spending-year-USD-2025")?.name ?? "";
  for (const text of ["2025", "12.00", "3.00"]) expect(year2025).toContain(text);
  const year2026 = app.accessibility("id:spending-year-USD-2026")?.name ?? "";
  for (const text of ["2026", "20.00", "2.00"]) expect(year2026).toContain(text);
  await app.press("id:spending-row-USD");

  await app.press("id:spending-year");
  await app.press("text:2025");
  for (const text of ["美国", "美元", "USD", "已知净消费 12.00", "已知折扣 3.00", "已购未玩游戏 12.00"]) {
    expect(usd()).toContain(text);
  }
  expect(app.shows("id:spending-row-JPY")).toBe(false);
  expect(app.shows("id:spending-row-ZZZ")).toBe(false);

  await app.press("id:spending-year");
  await app.press("text:2026");
  expect(usd()).toContain("已知净消费 20.00");
  expect(usd()).toContain("已知折扣 2.00");
  expect(app.shows("id:spending-row-JPY")).toBe(true);
});

test("spending analysis fits a phone and keeps unknown currencies readable", async () => {
  const width = 360;
  const app = await openSpending(width, "android");
  for (const id of ["spending-report", "spending-row-USD", "spending-flag-USD", "spending-row-ZZZ"]) {
    const box = app.layout("id:" + id);
    expect(!!box && box.width > 0 && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
  }
  const unknown = app.accessibility("id:spending-row-ZZZ")?.name ?? "";
  expect(unknown).toContain("ZZZ");
  expect(unknown).toContain("7.50");
  expect(!!app.layout("id:spending-flag-ZZZ")).toBe(false);
});

const pricedOrder = (year: number, productId: string, paid: number, retailPrice?: number, currencyCode = "USD") => ({
  orderDate: new Date(`${year}-03-01T12:00:00Z`).getTime(), orderState: "Purchased", currencyCode, totalAmount: paid,
  orderLineItems: [{ productId, skuId: "1", title: productId, billingState: "Charged", currencyCode,
    quantity: 1, retailPrice, listPrice: paid, totalAmount: paid, isTaxIncluded: true, taxAmount: 0 }],
});
const discountedLibrary = JSON.stringify({
  lang: "zh-CN", settings: { online: false, rule: false },
  games: [game("SALE"), game("FULL"), game("CODE"), game("UNKNOWN")],
  orders: [pricedOrder(2024, "SALE", 30, 50), pricedOrder(2025, "FULL", 20, 20),
    pricedOrder(2025, "CODE", 0, 100), pricedOrder(2025, "UNKNOWN", 1200, undefined, "JPY"),
    { ...pricedOrder(2025, "REFUND", 10, 100), orderState: "Refunded", totalRefundAmount: 10,
      orderLineItems: [{ ...pricedOrder(2025, "REFUND", 10, 100).orderLineItems[0], billingState: "Refunded", refundAmount: 10 }] }],
});

test("average discount excludes free and refunded orders in yearly totals", async () => {
  const app = await openSpending(1220, undefined, discountedLibrary);
  const usd = () => app.accessibility("id:spending-row-USD")?.name ?? "";
  expect(usd()).toContain("已知折扣 20.00");
  expect(usd()).toContain("平均优惠率 20%");
  expect(app.accessibility("id:spending-row-JPY")?.name).toContain("平均优惠率 —");

  await app.press("id:spending-row-USD");
  expect(app.accessibility("id:spending-year-USD-2024")?.name).toContain("平均优惠率 40%");
  expect(app.accessibility("id:spending-year-USD-2025")?.name).toContain("平均优惠率 0%");
  await app.press("id:spending-row-USD");

  await app.press("id:spending-year");
  await app.press("text:2025");
  expect(usd()).toContain("平均优惠率 0%");
  await app.press("id:spending-year");
  await app.press("text:2024");
  expect(usd()).toContain("平均优惠率 40%");
});

test("average discount stays readable on a phone", async () => {
  const width = 360;
  const app = await openSpending(width, "android", discountedLibrary);
  const row = app.layout("id:spending-row-USD");
  expect(!!row && row.width > 0 && row.x >= 0 && row.x + row.width <= width + 1).toBe(true);
  expect(app.accessibility("id:spending-row-USD")?.name).toContain("平均优惠率 20%");
  await app.press("id:spending-row-USD");
  const yearly = app.layout("id:spending-year-USD-2024");
  expect(!!yearly && yearly.width > 0 && yearly.x >= 0 && yearly.x + yearly.width <= width + 1).toBe(true);
  expect(app.accessibility("id:spending-year-USD-2024")?.name).toContain("平均优惠率 40%");
});

for (const [width, platform, fontScale] of [[1220, undefined, 1], [360, "android", 1.6]] as const) {
  test(`yearly spending stays visible while scrolling at ${width}px and font scale ${fontScale}`, async () => {
    const years = Array.from({ length: 32 }, (_, index) => 1995 + index);
    const amount = (year: number) => year === 2026 ? 12345 : year - 1994;
    const data = JSON.stringify({
      lang: "zh-CN", settings: { online: false, rule: false },
      games: years.map(year => game("GAME" + year)),
      orders: years.map(year => ({ ...order(year, "GAME" + year, "USD", amount(year)),
        orderDate: new Date(year, 0, 1).getTime() })),
    });
    const app = await openSpending(width, platform, data, fontScale);
    await app.press("id:spending-row-USD");

    function visible(id: string) {
      const box = app.layout(id), viewport = app.layout("id:stats-page");
      return !!box && !!viewport &&
        Math.min(box.y + box.height, viewport.y + viewport.height) - Math.max(box.y, viewport.y) >= Math.min(box.height, 32);
    }
    function checkVisibleYears() {
      const rows = years.flatMap(year => {
        const id = "id:spending-year-USD-" + year, box = app.layout(id);
        return box && visible(id) ? [{ year, id, box }] : [];
      }).sort((a, b) => a.box.y - b.box.y);
      expect(rows.length > 0).toBe(true);
      for (const row of rows) {
        const name = app.accessibility(row.id)?.name ?? "";
        expect(name).toContain(String(row.year));
        expect(name).toContain("USD");
        expect(name).toContain(amount(row.year).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
        expect(row.box.width > 0 && row.box.x >= 0 && row.box.x + row.box.width <= width + 1).toBe(true);
      }
      for (let index = 1; index < rows.length; index++) {
        expect(rows[index].year).toBe(rows[index - 1].year - 1);
        expect(Math.abs(rows[index].box.y - rows[index - 1].box.y - rows[index - 1].box.height) < 2).toBe(true);
      }
    }

    for (let index = 0; index < 12 && !visible("id:spending-year-USD-2026"); index++) {
      await app.wheel("id:stats-page", { y: 320 });
    }
    expect(visible("id:spending-year-USD-2026")).toBe(true);
    checkVisibleYears();
    for (let index = 0; index < 48 && !visible("id:spending-year-USD-1995"); index++) {
      await app.wheel("id:stats-page", { y: 320 });
      checkVisibleYears();
    }
    expect(visible("id:spending-year-USD-1995")).toBe(true);
    for (let index = 0; index < 48 && !visible("id:spending-year-USD-2026"); index++) {
      await app.wheel("id:stats-page", { y: -320 });
      checkVisibleYears();
    }
    expect(visible("id:spending-year-USD-2026")).toBe(true);
    for (let index = 0; index < 12 && !visible("id:spending-row-USD"); index++) {
      await app.wheel("id:stats-page", { y: -320 });
    }
    expect(visible("id:spending-row-USD")).toBe(true);
    await app.press("id:spending-row-USD");
    for (let index = 0; index < 12 && !visible("id:spending-year"); index++) {
      await app.wheel("id:stats-page", { y: -320 });
    }
    expect(visible("id:spending-year")).toBe(true);
    await app.press("id:spending-year");
    await app.press("text:1995");
    expect(app.accessibility("id:spending-row-USD")?.name).toContain("已知净消费 1.00");
  }, 60000);
}
