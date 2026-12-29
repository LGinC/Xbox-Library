import { afterEach, expect, test } from "nsh/test";
import { currentPassesFromProducts, loadProducts, productDetails } from "../src/services/products";

const id = "9NBFGKQLMV33";
const now = Date.UTC(2026, 11, 29);
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const offer = (overrides: object = {}) => ({
  skuId: "0010", listPrice: 14.99, msrp: 49.99, currency: "USD", hasXPriceOffer: false,
  eligibilityInfo: { eligibility: "None" }, availabilityActions: ["Details", "Purchase"],
  endDateUtc: "01/01/2027 09:59:59", ...overrides,
});
const product = (overrides: object = {}) => ({ productSummaries: [{
  productId: id, preferredSkuId: "0010", specificPrices: { purchaseable: [offer()] }, ...overrides,
}] });
async function fails(promise: Promise<unknown>) {
  try { await promise; return false; } catch { return true; }
}

test("product summaries expose the selected price, cloud controls, and per-pass entry dates", () => {
  const result = productDetails(product({
    availableOn: ["PC", "XCloud"], xCloudPropertiesV2: { supportsTouch: true },
    passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { entryDateUTC: "2024-09-26T11:00:00Z" },
      CFQ7TTC0KGQ8: { entryDateUTC: "2025-01-08T00:00:00Z" },
      CFQ7TTC0K5DJ: { entryDateUTC: "2025-02-01T00:00:00Z" },
      CFQ7TTC10QFD: { entryDateUTC: "2026-01-01T00:00:00Z" },
      CFQ7TTC00000: { entryDateUTC: "2026-01-01T00:00:00Z" },
    },
  }), id.toLowerCase(), now);
  expect(result).toEqual({
    price: { current: 14.99, original: 49.99, currency: "USD" }, cloud: true, touch: true,
    entries: [
      { pass: "Game Pass Ultimate", date: Date.parse("2024-09-26T11:00:00Z") },
      { pass: "PC Game Pass", date: Date.parse("2025-01-08T00:00:00Z") },
      { pass: "Game Pass Essential", date: Date.parse("2025-02-01T00:00:00Z") },
      { pass: "Game Pass (Starter Edition)", date: Date.parse("2026-01-01T00:00:00Z") },
    ], checkedAt: now,
  });
});

test("price selection excludes offers for other SKUs, eligibility, and expired or non-purchase offers", () => {
  const invalid = [
    offer({ skuId: "0011", listPrice: 1 }),
    offer({ eligibilityInfo: { eligibility: "GamePass" }, listPrice: 2 }),
    offer({ hasXPriceOffer: true, listPrice: 3 }),
    offer({ availabilityActions: ["Gift"], listPrice: 4 }),
    offer({ endDateUtc: "12/28/2026 23:59:59", listPrice: 5 }),
    offer({ listPrice: "6" }), offer({ listPrice: -1 }),
  ];
  expect(productDetails(product({ specificPrices: { purchaseable: invalid } }), id, now)).toBe(undefined);
  const result = productDetails(product({ specificPrices: { purchaseable: [...invalid, offer()] } }), id, now);
  expect(result?.price).toEqual({ current: 14.99, original: 49.99, currency: "USD" });
  expect(productDetails(product({ specificPrices: { purchaseable: [offer({ listPrice: 0 })] } }), id, now)?.price?.current).toBe(0);
});

test("unknown products and unusable pass dates do not create details", () => {
  let invalid = false;
  try { productDetails({}, id, now); } catch { invalid = true; }
  expect(invalid).toBe(true);
  expect(productDetails(product(), "9NFZHXPSB473", now)).toBe(undefined);
  const result = productDetails(product({
    specificPrices: {}, availableOn: ["PC"], xCloudPropertiesV2: { supportsTouch: true },
    passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { entryDateUTC: "2027-01-01T00:00:00Z" },
      CFQ7TTC0KGQ8: { entryDateUTC: "9999-12-31T00:00:00Z" },
      CFQ7TTC0P85B: { entryDateUTC: "invalid" },
      CFQ7TTC0K6L8: { entryDateUTC: "2025-01-08T00:00:00Z" },
    },
  }), id, now);
  expect(result?.cloud).toBe(false);
  expect(result?.touch).toBe(false);
  expect(result?.entries).toEqual([{ pass: "Game Pass for Console", date: Date.parse("2025-01-08T00:00:00Z") }]);
});

test("ratings retain valid counts and only a valid average when rated", () => {
  const ratingOnly = (ratingCount: unknown, averageRating: unknown) => product({
    specificPrices: {}, ratingCount, averageRating,
  });
  expect(productDetails(ratingOnly(2525, 4.1), id, now)?.rating).toEqual({ count: 2525, average: 4.1 });
  expect(productDetails(ratingOnly(0, 0), id, now)?.rating).toEqual({ count: 0 });
  for (const average of [0, 6, -1, "4.1", NaN, Infinity]) {
    expect(productDetails(ratingOnly(5, average), id, now)?.rating).toEqual({ count: 5 });
  }
  for (const count of [-1, 1.5, "5", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    expect(productDetails(ratingOnly(count, 4.1), id, now)).toBe(undefined);
  }
});

test("current minimum plans exclude future, expired and retired subscriptions", () => {
  const result = currentPassesFromProducts(product({
    includedWithPassesProductIds: ["CFQ7TTC0K6L8", "CFQ7TTC0P85B", "CFQ7TTC0K5DJ", "CFQ7TTC0KGQ8"],
    passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { entryDateUTC: "2025-01-01T00:00:00Z" },
      CFQ7TTC0K5DJ: { entryDateUTC: "2027-01-01T00:00:00Z" },
      CFQ7TTC0KGQ8: { entryDateUTC: "2025-01-01T00:00:00Z", exitDateUTC: "2026-12-01T00:00:00Z" },
    },
  }), now);
  expect(result[id]).toEqual({ console: ["Game Pass Premium"], pc: ["Game Pass Premium"] });
  expect(currentPassesFromProducts(product({ includedWithPassesProductIds: ["CFQ7TTC0K6L8", "unknown"] }), now)[id])
    .toEqual({ console: [], pc: [] });
  expect(currentPassesFromProducts(product({ includedWithPassesProductIds: ["CFQ7TTC0KHS0", "CFQ7TTC0KGQ8"] }), now)[id])
    .toEqual({ console: ["Game Pass Ultimate"], pc: ["PC Game Pass"] });
});

test("product requests use an anonymous POST and the requested product IDs", async () => {
  globalThis.fetch = async (input, init) => {
    expect(String(input)).toBe("https://emerald.xboxservices.com/xboxcomfd/products?locale=en-US");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ productIds: [id] });
    return new Response(JSON.stringify(product()), { status: 200 });
  };
  expect(await loadProducts([id])).toEqual(product());
});

test("invalid IDs, failed requests, and oversized responses are rejected", async () => {
  let requested = false;
  globalThis.fetch = async () => { requested = true; return new Response("", { status: 503 }); };
  expect(await fails(loadProducts([]))).toBe(true);
  expect(await fails(loadProducts(["bad"]))).toBe(true);
  expect(await fails(loadProducts(Array(51).fill(id)))).toBe(true);
  expect(requested).toBe(false);
  expect(await fails(loadProducts([id]))).toBe(true);
  globalThis.fetch = async () => new Response(" ".repeat(2_000_001), { status: 200 });
  expect(await fails(loadProducts([id]))).toBe(true);
});
