import { loadCatalog } from "./leaving";
import { loadProducts, minimumPasses, passes, utcDate } from "./products";
import { cachedCatalog, cacheStrings, catalogExpiry } from "./catalog-cache";

const feed = "095bda36-f5cd-43f2-9ee1-0a72f371fb96";
const ultimate = "CFQ7TTC0KHS0", pc = "CFQ7TTC0KGQ8", retired = "CFQ7TTC0K6L8";
const platforms = new Map([
  ["XboxOne", "Xbox One"], ["XboxSeriesX", "Xbox Series X|S"], ["PC", "PC"], ["XCloud", "Xbox Cloud Gaming"],
]);

export type Arrival = {
  id: string;
  title: string;
  entries: { platforms: string[]; date?: number; plans: string[] }[];
};
export type ArrivalCatalog = { games: Arrival[]; partial: boolean; checkedAt: number };

export function arrivalsExpiry(data: ArrivalCatalog) {
  return catalogExpiry(data.checkedAt, data.games.flatMap(game => game.entries.map(entry => entry.date)));
}

function validCatalog(data: ArrivalCatalog) {
  return data?.partial === false && Array.isArray(data.games) && data.games.length <= 10000 && data.games.every(game =>
    game && typeof game.id === "string" && /^[A-Z0-9]{12}$/.test(game.id) &&
    typeof game.title === "string" && game.title.trim().length > 0 && game.title.length <= 500 &&
    Array.isArray(game.entries) && game.entries.length > 0 && game.entries.length <= 100 && game.entries.every(entry =>
      entry && cacheStrings(entry.platforms) && cacheStrings(entry.plans) &&
      (entry.date == null || (Number.isSafeInteger(entry.date) && entry.date > data.checkedAt && entry.date < Date.UTC(2100, 0, 1)))));
}

function date(raw: unknown) {
  const value = utcDate(raw);
  return value > 0 && value < Date.UTC(2100, 0, 1) ? value : undefined;
}

export function arrivalsFromProducts(body: unknown, ids: string[], now = Date.now()): Arrival[] {
  const summaries = (body as { productSummaries?: unknown })?.productSummaries;
  if (!Array.isArray(summaries)) throw new Error("Invalid product data");
  const wanted = new Set(ids.map(id => id.toUpperCase()));
  const games: Arrival[] = [];
  for (const item of summaries) {
    const id = typeof item?.productId === "string" ? item.productId.toUpperCase() : "";
    if (!/^[A-Z0-9]{12}$/.test(id) || !wanted.has(id) || typeof item.title !== "string" || !item.title.trim() || item.title.length > 500) continue;
    wanted.delete(id);
    const available: string[] = Array.isArray(item.availableOn) ? item.availableOn : [];
    const metadata = item.passMetadataByPassProductId;
    const records = metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? Object.entries(metadata).flatMap(([key, value]) => {
        if (!passes.has(key.toUpperCase()) || !value || typeof value !== "object" || Array.isArray(value)) return [];
        const entry = value as { entryDateUTC?: unknown; exitDateUTC?: unknown };
        return [{ id: key.toUpperCase(), date: date(entry.entryDateUTC), exit: date(entry.exitDateUTC) }];
      }) : [];
    const entries: Arrival["entries"] = [];
    const groups = [available.filter(p => p === "XboxOne" || p === "XboxSeriesX"),
      available.includes("PC") ? ["PC"] : [], available.includes("XCloud") ? ["XCloud"] : []].filter(p => p.length);
    if (!groups.length) groups.push([]);
    for (const group of groups) {
      const isPc = group.includes("PC");
      const scoped = records.filter(record => (record.id !== pc || isPc) &&
        (record.id !== retired || group.some(p => p.startsWith("Xbox"))));
      // An explicit PC schedule takes precedence over Ultimate's platform-unspecified date.
      const relevant = scoped.filter(record => (record.exit == null || record.exit > now) &&
        !(isPc && record.id === ultimate && scoped.some(record => record.id === pc)));
      if (scoped.length && !relevant.length) continue;
      const dates = [...new Set(relevant.flatMap(record => record.date == null ? [] : [record.date]))].sort((a, b) => a - b);
      let previous: string | undefined;
      const add = (at: number | undefined, selected: typeof records) => {
        const plans = group.length ? minimumPasses(selected.map(record => record.id), isPc) : [];
        const key = plans.join("|");
        const changed = previous !== key;
        previous = key;
        if (at != null && (at <= now || !changed)) return;
        const names = [...new Set(group.map(p => platforms.get(p)!))];
        const existing = entries.find(entry => entry.date === at && entry.plans.join("|") === key);
        if (existing) existing.platforms.push(...names.filter(name => !existing.platforms.includes(name)));
        else entries.push({ platforms: names, date: at, plans });
      };
      for (const at of dates) add(at, relevant.filter(record => record.date != null && record.date <= at && (record.exit == null || record.exit > at)));
      const pending = relevant.filter(record => record.date == null);
      if (pending.length || !relevant.length) add(undefined, pending);
    }
    if (!entries.length) continue;
    entries.sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity));
    games.push({ id, title: item.title.trim(), entries });
  }
  return games.sort((a, b) => (a.entries[0].date ?? Infinity) - (b.entries[0].date ?? Infinity) || a.title.localeCompare(b.title));
}

export function arrivalDays(date: number, now = Date.now()) {
  return Math.max(0, Math.ceil((date - now) / 86400000));
}

export function arrivalsCatalog(signal?: AbortSignal, force = false): Promise<ArrivalCatalog> {
  return cachedCatalog("arrivals", signal, force, validCatalog, arrivalsExpiry, () => loadArrivalsCatalog(signal));
}

async function loadArrivalsCatalog(signal?: AbortSignal): Promise<ArrivalCatalog> {
  const checkedAt = Date.now();
  const catalogs = await Promise.all([
    loadCatalog(feed, "ConsoleGen8%3BConsoleGen9", ultimate.toLowerCase(), signal).catch(() => null),
    loadCatalog(feed, "pc", pc.toLowerCase(), signal).catch(() => null),
  ]);
  if (signal?.aborted || catalogs.every(catalog => catalog === null)) throw new Error("Game Pass catalog unavailable");
  const ids = [...new Set(catalogs.flatMap(catalog => catalog ?? []))];
  let partial = catalogs.some(catalog => catalog === null), loaded = 0;
  const games: Arrival[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
    const batch = ids.slice(i, i + 50);
    try {
      const body = await loadProducts(batch, signal);
      games.push(...arrivalsFromProducts(body, batch, checkedAt));
      const summaries = (body as { productSummaries: { productId?: unknown; title?: unknown }[] }).productSummaries;
      const found = new Set(summaries.filter(item => typeof item?.productId === "string" && typeof item.title === "string" && item.title.trim() && item.title.length <= 500)
        .map(item => (item.productId as string).toUpperCase()));
      const count = batch.filter(id => found.has(id)).length;
      loaded += count;
      partial ||= count < batch.length;
    } catch { partial = true; }
  }
  if (signal?.aborted || (ids.length > 0 && loaded === 0)) throw new Error("Game Pass products unavailable");
  games.sort((a, b) => (a.entries[0].date ?? Infinity) - (b.entries[0].date ?? Infinity) || a.title.localeCompare(b.title));
  return { games, partial, checkedAt };
}
