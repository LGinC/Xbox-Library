import { afterEach, expect, test } from "nsh/test";
import { arrivalDays, arrivalsCatalog, arrivalsFromProducts } from "../src/services/arrivals";

const feedId = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const firstId = "9NBFGKQLMV33";
const secondId = "9NFZHXPSB473";
const pastId = "9NQPJ4M6SMDF";
const otherId = "9N5NPMGBPCCR";
const now = Date.parse("2026-12-29T00:00:00Z");
const firstDate = "2027-01-07T17:00:00Z";
const laterDate = "2027-01-14T00:00:00Z";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

async function fails(promise: Promise<unknown>) {
  try { await promise; return false; } catch { return true; }
}

test("upcoming entries use platform-specific dates and plans from the requested products", () => {
  const games = arrivalsFromProducts({ productSummaries: [
    { productId: firstId, title: "Cross Platform", availableOn: ["XboxOne", "XboxSeriesX", "PC"],
      releaseDate: "2027-01-06T00:00:00Z", passMetadataByPassProductId: {
        CFQ7TTC0K6L8: { entryDateUTC: firstDate }, CFQ7TTC0KHS0: { entryDateUTC: firstDate },
        CFQ7TTC0KGQ8: { entryDateUTC: firstDate }, CFQ7TTC0P85B: { entryDateUTC: laterDate },
      } },
    { productId: pastId, title: "Already Added", availableOn: ["XboxSeriesX"],
      passMetadataByPassProductId: { CFQ7TTC0KHS0: { entryDateUTC: "2026-12-01T00:00:00Z" } } },
    { productId: otherId, title: "Not in Feed", availableOn: ["PC"],
      passMetadataByPassProductId: { CFQ7TTC0KGQ8: { entryDateUTC: firstDate } } },
  ] }, [firstId, pastId], now);
  expect(games.map(game => game.id)).toEqual([firstId]);
  const game = games[0];
  expect(game.title).toBe("Cross Platform");
  const firstXbox = game.entries.find(entry => entry.date === Date.parse(firstDate) && entry.platforms.includes("Xbox Series X|S"));
  expect(firstXbox?.platforms.includes("Xbox One")).toBe(true);
  expect(firstXbox?.plans.includes("Game Pass Ultimate")).toBe(true);
  expect(firstXbox?.plans.includes("Game Pass Premium")).toBe(false);
  expect(game.entries.some(entry => entry.date === Date.parse(laterDate) && entry.platforms.includes("Xbox Series X|S") &&
    entry.plans.includes("Game Pass Premium"))).toBe(true);
  expect(game.entries.some(entry => entry.date === Date.parse(firstDate) && entry.platforms.includes("PC") &&
    entry.plans.includes("PC Game Pass"))).toBe(true);
  expect(game.entries.some(entry => entry.plans.includes("Game Pass for Console"))).toBe(false);
});

test("pending dates and independent plans remain distinct from platform availability", () => {
  const games = arrivalsFromProducts({ productSummaries: [
    { productId: firstId, title: "Console Only", availableOn: ["XboxSeriesX"], passMetadataByPassProductId: {
      CFQ7TTC0K6L8: { entryDateUTC: firstDate }, CFQ7TTC0KGQ8: { entryDateUTC: firstDate },
    } },
    { productId: secondId, title: "Pending", availableOn: ["PC"], passMetadataByPassProductId: {
      CFQ7TTC0KGQ8: { entryDateUTC: "9998-12-30T00:00:00Z" },
      CFQ7TTC10QFD: { entryDateUTC: "9999-12-31T00:00:00Z" },
    } },
  ] }, [firstId, secondId], now);
  expect(games.map(game => game.id)).toEqual([firstId, secondId]);
  expect(games[0].entries.some(entry => entry.platforms.includes("PC"))).toBe(false);
  expect(games[0].entries.some(entry => entry.plans.includes("Game Pass for Console"))).toBe(false);
  expect(games[1].entries.every(entry => entry.date === undefined)).toBe(true);
  expect(games[1].entries.some(entry => entry.plans.includes("PC Game Pass"))).toBe(true);
  expect(games[1].entries.some(entry => entry.plans.includes("Game Pass (Starter Edition)"))).toBe(true);
});

test("invalid and expired products are excluded while missing metadata stays pending", () => {
  for (const body of [null, {}, { productSummaries: null }]) {
    let invalid = false;
    try { arrivalsFromProducts(body, [firstId], now); } catch { invalid = true; }
    expect(invalid).toBe(true);
  }
  const games = arrivalsFromProducts({ productSummaries: [
    { productId: firstId, title: "Existing Game", releaseDate: "2024-05-01T00:00:00Z", availableOn: ["PC"],
      passMetadataByPassProductId: { CFQ7TTC0KGQ8: { entryDateUTC: firstDate } } },
    { productId: secondId, title: "Unknown Date", availableOn: ["PC"] },
    { productId: pastId, title: "Expired", availableOn: ["XboxSeriesX"], passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { entryDateUTC: firstDate, exitDateUTC: "2026-12-20T00:00:00Z" },
    } },
    { productId: otherId, title: "   ", availableOn: ["PC"] },
    { productId: "bad", title: "Invalid ID", availableOn: ["PC"] },
  ] }, [firstId, secondId, pastId, otherId, "bad"], now);
  expect(games.map(game => game.id)).toEqual([firstId, secondId]);
  expect(games[0].entries[0].date).toBe(Date.parse(firstDate));
  expect(games[1].entries).toEqual([{ platforms: ["PC"], date: undefined, plans: [] }]);
});

test("the PC entry time does not inherit an earlier console Ultimate date", () => {
  const consoleDate = "2027-03-04T00:00:00Z";
  const pcDate = "2027-03-04T05:00:00Z";
  const [game] = arrivalsFromProducts({ productSummaries: [{
    productId: firstId, title: "Different Times", availableOn: ["XboxSeriesX", "PC"], passMetadataByPassProductId: {
      CFQ7TTC0KHS0: { entryDateUTC: consoleDate }, CFQ7TTC0KGQ8: { entryDateUTC: pcDate },
    },
  }] }, [firstId], now);
  expect(game.entries.some(entry => entry.platforms.includes("Xbox Series X|S") && entry.date === Date.parse(consoleDate))).toBe(true);
  expect(game.entries.some(entry => entry.platforms.includes("PC") && entry.date === Date.parse(consoleDate))).toBe(false);
  expect(game.entries.some(entry => entry.platforms.includes("PC") && entry.date === Date.parse(pcDate) &&
    entry.plans.includes("PC Game Pass"))).toBe(true);
});

test("Essential is preferred while PC and Starter remain independent plans", () => {
  const [game] = arrivalsFromProducts({ productSummaries: [{
    productId: firstId, title: "All Plans", availableOn: ["XboxSeriesX", "PC"], passMetadataByPassProductId: {
      CFQ7TTC0K5DJ: { entryDateUTC: firstDate }, CFQ7TTC0P85B: { entryDateUTC: firstDate },
      CFQ7TTC0KHS0: { entryDateUTC: firstDate }, CFQ7TTC0KGQ8: { entryDateUTC: firstDate },
      CFQ7TTC10QFD: { entryDateUTC: firstDate },
    },
  }] }, [firstId], now);
  const xbox = game.entries.find(entry => entry.platforms.includes("Xbox Series X|S"));
  const pc = game.entries.find(entry => entry.platforms.includes("PC"));
  expect(xbox?.plans).toEqual(["Game Pass Essential", "Game Pass (Starter Edition)"]);
  expect(pc?.plans).toEqual(["Game Pass Essential", "PC Game Pass", "Game Pass (Starter Edition)"]);
});

test("countdown rounds up remaining days and never becomes negative", () => {
  const date = Date.parse(firstDate);
  expect(arrivalDays(date, date - 86_400_001)).toBe(2);
  expect(arrivalDays(date, date - 1)).toBe(1);
  expect(arrivalDays(date, date)).toBe(0);
  expect(arrivalDays(date, date + 1)).toBe(0);
});

test("catalog retains successful platform results and reports a partial outage", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    if (url.includes("emerald.xboxservices.com")) {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body)).productIds).toEqual([firstId]);
      return new Response(JSON.stringify({ productSummaries: [{ productId: firstId, title: "Coming Game",
        availableOn: ["PC"], passMetadataByPassProductId: { CFQ7TTC0KGQ8: { entryDateUTC: "9998-12-30T00:00:00Z" } },
      }] }), { status: 200 });
    }
    expect(url.includes(feedId)).toBe(true);
    return url.includes("platformContext=pc")
      ? new Response(JSON.stringify([{ siglId: feedId }, { id: firstId }]), { status: 200 })
      : new Response("", { status: 503 });
  };
  const result = await arrivalsCatalog(undefined, true);
  expect(result.partial).toBe(true);
  expect(result.games.map(game => game.id)).toEqual([firstId]);
  expect(requests.length).toBe(3);
});

test("unavailable feeds or product details do not masquerade as an empty catalog", async () => {
  globalThis.fetch = async () => new Response("", { status: 503 });
  expect(await fails(arrivalsCatalog(undefined, true))).toBe(true);

  globalThis.fetch = async input => String(input).includes("emerald.xboxservices.com")
    ? new Response("", { status: 503 })
    : new Response(JSON.stringify([{ siglId: feedId }, { id: firstId }]), { status: 200 });
  expect(await fails(arrivalsCatalog(undefined, true))).toBe(true);
});

test("catalog de-duplicates feed IDs and batches product requests", async () => {
  const ids = Array.from({ length: 51 }, (_, index) => "9" + String(index).padStart(11, "0"));
  const batches: string[][] = [];
  globalThis.fetch = async (input, init) => {
    if (!String(input).includes("emerald.xboxservices.com")) {
      return new Response(JSON.stringify([{ siglId: feedId }, ...ids.map(id => ({ id }))]), { status: 200 });
    }
    const requested = JSON.parse(String(init?.body)).productIds as string[];
    batches.push(requested);
    return new Response(JSON.stringify({ productSummaries: requested.map(id => ({ productId: id, title: id })) }), { status: 200 });
  };
  const result = await arrivalsCatalog(undefined, true);
  expect(batches.map(batch => batch.length)).toEqual([50, 1]);
  expect(result.games.length).toBe(51);
  expect(result.partial).toBe(false);
});
