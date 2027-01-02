import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { calendarDay, periodStart, renewal } from "../src/services/pass-value";

const now = new Date(2026, 5, 15, 12).getTime();
const day = 86_400_000;
const productId = "9NBFGKQLMV33";
const another = "9NBLGGH42THS";
const games = [
  { id: "a", source: "xbox", name: "Orbit", productId, gamePass: true, owned: false, minutes: 12_000 },
  { id: "b", source: "xbox", name: "Owned", productId: "9NBLGGH42TH1", gamePass: true, owned: true, minutes: 50_000, lastPlayed: now - day },
];
const data = { view: "stats", lang: "en", statsPrefs: { scope: "owned" }, games,
  marks: { a: { status: "finished", statusAt: now - day } },
  activity: { since: now - 5 * day, log: [{ at: now - 2 * day, changes: [
    { id: "a", name: "Orbit", minutes: 120, added: false, points: 0, achievements: 0 },
    { id: "b", name: "Owned", minutes: 300, added: false, points: 0, achievements: 0 },
  ] }] },
  orders: [{ orderDate: now - 40 * day, orderState: "Purchased", currencyCode: "USD", totalAmount: 15, totalRefundAmount: 3,
    orderLineItems: [{ productId: "CFQ7TTC0KHS0", title: "Game Pass Ultimate", paidAmount: 15, billingState: "Charged", skuId: "1" }] }],
};

test("local windows include today; invalid dates, currency precision and amounts are rejected", () => {
  expect(calendarDay(periodStart(0, now))).toBe("2026-01-01");
  expect(calendarDay(periodStart(30, now))).toBe("2026-05-17");
  expect(calendarDay(periodStart(90, now))).toBe("2026-03-18");
  expect(calendarDay(periodStart(365, now))).toBe("2025-06-16");
  expect(renewal("2028-02-29", "10,50", "usd")?.minor).toBe(1050);
  expect(renewal("2026-02-29", "10", "USD")).toBe(undefined);
  expect(renewal("2026-06-01", "10.01", "JPY")).toBe(undefined);
  for (const fee of ["0", "-1", "1e6", "1,000.1", "Infinity"]) expect(renewal("2026-06-01", fee, "USD")).toBe(undefined);
});

test("offline value analysis isolates confirmed play, avoids duplicate and future fees, and persists corrections", async () => {
  const storage = { testLibrary: JSON.stringify({ ...data, settings: { online: false, passBudget: { confirmed: [], renewals: [
    { date: calendarDay(now - 40 * day), currency: "USD", minor: 1500 },
    { date: calendarDay(now + day), currency: "EUR", minor: 8800 },
  ] } } }) };
  const app = await open("../App.tsx", { platform: "android", width: 360, height: 800, clock: { time: now }, storage });
  await app.press("id:report-pass");
  await app.waitFor("id:pass-confirm-a");
  const text = () => app.texts().join(" ");
  const saved = () => JSON.parse(app.storage().testLibrary).settings.passBudget;
  expect(app.shows("id:copy-summary")).toBe(false);
  expect(app.shows("id:pass-confirm-b")).toBe(false);
  expect(text()).toContain("12.00");
  expect(text().includes("6.00 per hour")).toBe(false);
  await app.press("id:pass-confirm-a");
  await app.waitUntil(() => text().includes("6.00 per hour"));
  expect(text()).toContain("12.00 per game finished");
  expect(saved().confirmed).toEqual(["a"]);
  await app.press("id:pass-period-30");
  await app.waitUntil(() => app.shows("id:pass-cost") && !text().includes("6.00 per hour"));
  expect(text()).toContain("—");
  await app.type("id:pass-fee", "9.50");
  await app.press("id:pass-save");
  await app.waitUntil(() => text().includes("4.75 per hour"));
  expect(saved().renewals[2]).toEqual({ date: calendarDay(now), currency: "USD", minor: 950 });
  expect(app.enabled("id:pass-save")).toBe(false);
  await app.press("id:pass-delete-" + calendarDay(now));
  await app.waitUntil(() => saved().renewals.length === 2);
  await app.press("id:pass-confirm-a");
  await app.waitUntil(() => saved().confirmed.length === 0);
  for (const id of ["pass-currency", "pass-fee", "pass-confirm-a"]) {
    const box = app.layout("id:" + id)!;
    expect(box.x >= 0 && box.x + box.width <= 361).toBe(true);
  }
  expect(app.requests().some(r => r.url.includes("emerald.xboxservices.com"))).toBe(false);
});

test("plan comparison is opt-in, excludes purchases and handles PC alternatives and missing prices", async () => {
  const storage = { testLibrary: JSON.stringify({ ...data, orders: [], games: [...games,
    { id: "c", name: "Coast", source: "xbox", productId: another, owned: false, lastPlayed: now - day }],
    settings: { online: true, markets: ["US"], passBudget: { confirmed: ["a", "b", "c"], renewals: [] } } }) };
  const endpoint = "POST https://emerald.xboxservices.com/xboxcomfd/products*";
  const app = await open("../App.tsx", { width: 1150, height: 800, clock: { time: now }, storage, network: {
    [endpoint]: { body: { productSummaries: [
      { productId, availableOn: ["XboxOne", "PC"], includedWithPassesProductIds: ["CFQ7TTC0KHS0", "CFQ7TTC0KGQ8"],
        preferredSkuId: "1", specificPrices: { purchaseable: [{ skuId: "1", eligibilityInfo: { eligibility: "None" },
          availabilityActions: ["Purchase"], listPrice: 40, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z" }] } },
      { productId: another, availableOn: ["XboxOne", "PC"], includedWithPassesProductIds: ["CFQ7TTC0KHS0", "CFQ7TTC0P85B"] },
    ] } },
  } });
  await app.press("id:report-pass");
  await app.waitUntil(() => app.enabled("id:pass-check"));
  const requests = () => app.requests().filter(req => req.url.includes("emerald.xboxservices.com/xboxcomfd/products"));
  expect(requests().length).toBe(0);
  await app.press("id:pass-check");
  await app.waitFor("id:pass-ultimate");
  const text = () => app.texts().join(" ");
  expect(text()).toContain("40.00");
  expect(text()).toContain("1 / 2 priced");
  expect(text()).toContain("Only on Ultimate among these four plans · Orbit");
  expect(text()).toContain("Lost if switching from Ultimate · Orbit");
  await app.press("id:pass-pc");
  expect(text()).toContain("Only on Ultimate among these four plans · —");
  expect(text()).toContain("Lost if switching from Ultimate · Coast");
  expect(requests().length).toBe(1);
  expect(JSON.parse(requests()[0].body!).productIds.sort()).toEqual([productId, another].sort());
  await app.wake();
  expect(text()).toContain("1 / 2 priced");
  expect(requests().length).toBe(1);
});
