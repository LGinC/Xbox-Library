const endpoint = "https://emerald.xboxservices.com/xboxcomfd/products?locale=en-US";
// shortcut: only verified pass IDs are labelled; add new plans after confirming their names.
export const passes = new Map([
  ["CFQ7TTC0KHS0", "Game Pass Ultimate"], ["CFQ7TTC0KGQ8", "PC Game Pass"],
  ["CFQ7TTC0P85B", "Game Pass Premium"], ["CFQ7TTC0K5DJ", "Game Pass Essential"],
  ["CFQ7TTC10QFD", "Game Pass (Starter Edition)"], ["CFQ7TTC0K6L8", "Game Pass for Console"],
]);

export function minimumPasses(ids: string[], isPc: boolean) {
  const tier = ["CFQ7TTC0K5DJ", "CFQ7TTC0P85B", "CFQ7TTC0KHS0"].find(id => ids.includes(id));
  return [tier === "CFQ7TTC0KHS0" && isPc && ids.includes("CFQ7TTC0KGQ8") ? undefined : tier,
    isPc && ids.includes("CFQ7TTC0KGQ8") ? "CFQ7TTC0KGQ8" : undefined,
    ids.includes("CFQ7TTC10QFD") ? "CFQ7TTC10QFD" : undefined]
    .filter((id): id is string => !!id).map(id => passes.get(id)!);
}

export function currentPassesFromProducts(body: unknown, now = Date.now()): Record<string, { console: string[]; pc: string[] }> {
  const summaries = (body as { productSummaries?: unknown })?.productSummaries;
  if (!Array.isArray(summaries)) throw new Error("Invalid product data");
  const result: ReturnType<typeof currentPassesFromProducts> = {};
  for (const item of summaries) {
    const id = typeof item?.productId === "string" ? item.productId.toUpperCase() : "";
    if (!/^[A-Z0-9]{12}$/.test(id)) continue;
    const included = new Set(Array.isArray(item.includedWithPassesProductIds)
      ? item.includedWithPassesProductIds.filter((id: unknown) => typeof id === "string").map((id: string) => id.toUpperCase()) : []);
    const ids = [...passes.keys()].filter(pass => {
      const metadata = item.passMetadataByPassProductId?.[pass];
      const entry = utcDate(metadata?.entryDateUTC), exit = utcDate(metadata?.exitDateUTC);
      if (entry > now || exit <= now) return false;
      return (entry > 0 && entry <= now) || included.has(pass);
    });
    result[id] = { console: minimumPasses(ids, false), pc: minimumPasses(ids, true) };
  }
  return result;
}

export type StoreProduct = {
  price?: { current: number; original?: number; currency: string };
  rating?: { average?: number; count: number };
  cloud: boolean;
  touch: boolean;
  entries: { pass: string; date: number }[];
  checkedAt: number;
};

export function utcDate(raw: unknown) {
  if (typeof raw !== "string") return NaN;
  const iso = raw.replace(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2})$/, "$3-$1-$2T$4Z");
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(iso) ? Date.parse(iso) : NaN;
}

export async function loadProducts(ids: string[], signal?: AbortSignal): Promise<unknown> {
  if (!ids.length || ids.length > 50 || ids.some(id => !/^[a-z0-9]{12}$/i.test(id))) {
    throw new Error("Invalid product IDs");
  }
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch(endpoint, {
    method: "POST", credentials: "omit", redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      "MS-CV": "XboxLibrary.1.0", "MsApiVersion": "1.0",
      "Accept": "application/json", "Content-Type": "application/json",
    },
    body: JSON.stringify({ productIds: ids }),
  });
  if (!response.ok) throw new Error("Store product request failed");
  const body = await response.text();
  if (body.length > 2_000_000) throw new Error("Store product response too large");
  return JSON.parse(body);
}

export function productDetails(body: unknown, id: string, now = Date.now()): StoreProduct | undefined {
  const summaries = (body as { productSummaries?: unknown })?.productSummaries;
  if (!Array.isArray(summaries)) throw new Error("Invalid product data");
  const item = summaries.find(item => typeof item?.productId === "string" && item.productId.toUpperCase() === id.toUpperCase());
  if (!item) return;
  const prices = item.specificPrices?.purchaseable;
  const sku = item.preferredSkuId ?? item.optimalSkuId;
  let price: StoreProduct["price"];
  if (typeof sku === "string" && Array.isArray(prices)) {
    for (const offer of prices) {
      if (!offer || offer.skuId !== sku || offer.eligibilityInfo?.eligibility !== "None" ||
          offer.hasXPriceOffer === true || !Array.isArray(offer.availabilityActions) || !offer.availabilityActions.includes("Purchase") ||
          typeof offer.listPrice !== "number" || !Number.isFinite(offer.listPrice) || offer.listPrice < 0 ||
          offer.listPrice >= Number.MAX_SAFE_INTEGER / 100 || typeof offer.currency !== "string" || !/^[A-Z]{3}$/.test(offer.currency)) continue;
      const end = utcDate(offer.endDateUtc);
      if (!Number.isFinite(end) || end <= now || (price && (price.currency !== offer.currency || price.current <= offer.listPrice))) continue;
      price = { current: offer.listPrice, currency: offer.currency,
        original: typeof offer.msrp === "number" && Number.isFinite(offer.msrp) && offer.msrp > offer.listPrice &&
          offer.msrp < Number.MAX_SAFE_INTEGER / 100 ? offer.msrp : undefined };
    }
  }
  const entries: StoreProduct["entries"] = [];
  for (const [passId, pass] of passes) {
    const date = utcDate(item.passMetadataByPassProductId?.[passId]?.entryDateUTC);
    if (Number.isFinite(date) && date > 0 && date <= now) entries.push({ pass, date });
  }
  const rating = Number.isSafeInteger(item.ratingCount) && item.ratingCount >= 0 ? {
    count: item.ratingCount,
    ...(item.ratingCount > 0 && typeof item.averageRating === "number" && Number.isFinite(item.averageRating) &&
      item.averageRating > 0 && item.averageRating <= 5 ? { average: item.averageRating } : {}),
  } : undefined;
  const cloud = Array.isArray(item.availableOn) && item.availableOn.includes("XCloud");
  if (!price && !rating && !cloud && !entries.length) return;
  return { price, ...(rating ? { rating } : {}), cloud, touch: cloud && item.xCloudPropertiesV2?.supportsTouch === true, entries, checkedAt: now };
}
