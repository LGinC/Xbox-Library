import type { Game } from "../core/state";
import { currentPassesFromProducts, loadProducts } from "./products";
import { cachedCatalog, cacheStrings, catalogExpiry } from "./catalog-cache";

const catalog = "https://catalog.gamepass.com/sigls/v3?language=en-us&market=US";
const feeds = {
  console: ["393f05bf-e596-4ef6-9487-6d4fa0eab987", "ConsoleGen8%3BConsoleGen9", "cfq7ttc0khs0"],
  pc: ["cc7fc951-d00f-410e-9e02-5e4628e04163", "pc", "cfq7ttc0kgq8"],
} as const;

const DAY = 86400000;
const HOUR = 3600000;

export type LeavingCatalog = {
  console: string[] | null;
  pc: string[] | null;
  exitDates: Record<string, number>;
  plans?: ReturnType<typeof currentPassesFromProducts>;
  detailsFailed?: boolean;
  checkedAt: number;
};
export type LeavingMatch = ReturnType<typeof leavingMatches>[number];

export function leavingExpiry(data: LeavingCatalog) {
  return catalogExpiry(data.checkedAt, Object.values(data.exitDates).flatMap(date => [departureDeadline(date), date]));
}

function validCatalog(data: LeavingCatalog) {
  const productId = (id: string) => /^[A-Z0-9]{12}$/.test(id);
  return data?.detailsFailed === false && cacheStrings(data.console) && data.console.every(productId) &&
    cacheStrings(data.pc) && data.pc.every(productId) && !!data.exitDates && typeof data.exitDates === "object" &&
    !Array.isArray(data.exitDates) && Object.entries(data.exitDates).every(([id, date]) =>
      productId(id) && Number.isSafeInteger(date) && date > 0 && date < Date.UTC(2100, 0, 1)) &&
    !!data.plans && typeof data.plans === "object" && !Array.isArray(data.plans) &&
    Object.entries(data.plans).every(([id, plans]) => productId(id) && plans && cacheStrings(plans.console) && cacheStrings(plans.pc));
}

export function catalogIds(body: unknown, expected: string): string[] {
  if (!Array.isArray(body) || !body.length || body.length > 5000 || body[0]?.siglId?.toLowerCase() !== expected) {
    throw new Error("Invalid Game Pass catalog");
  }
  return body.slice(1).map(item => {
    if (typeof item?.id !== "string" || !/^[a-z0-9]{12}$/i.test(item.id)) throw new Error("Invalid product ID");
    return item.id.toUpperCase();
  });
}

export async function loadCatalog(id: string, context: string, subscription: string, signal?: AbortSignal): Promise<string[]> {
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch(`${catalog}&id=${id}&platformContext=${context}&subscriptionContext=${subscription}`, {
    credentials: "omit", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error("Game Pass catalog request failed");
  const body = await response.text();
  if (body.length > 1_000_000) throw new Error("Game Pass catalog response too large");
  return catalogIds(JSON.parse(body), id);
}

export function exitDatesFromProducts(body: unknown): Record<string, number> {
  const summaries = (body as { productSummaries?: unknown })?.productSummaries;
  if (!Array.isArray(summaries)) throw new Error("Invalid product data");
  const dates: Record<string, number> = {};
  for (const item of summaries) {
    const id = typeof item?.productId === "string" ? item.productId.toUpperCase() : "";
    const passes = item?.passMetadataByPassProductId;
    if (!/^[A-Z0-9]{12}$/.test(id) || !passes || typeof passes !== "object") continue;
    let earliest = Infinity;
    for (const value of Object.values(passes)) {
      const raw = (value as { exitDateUTC?: unknown })?.exitDateUTC;
      if (typeof raw !== "string") continue;
      const ms = Date.parse(raw);
      // Placeholder licences can end in year 9999; ignore implausible dates.
      if (Number.isFinite(ms) && ms < Date.UTC(2100, 0, 1)) earliest = Math.min(earliest, ms);
    }
    if (Number.isFinite(earliest)) dates[id] = earliest;
  }
  return dates;
}

async function loadLeavingProducts(ids: string[], signal?: AbortSignal) {
  const exitDates: Record<string, number> = {};
  const plans: ReturnType<typeof currentPassesFromProducts> = {};
  let detailsFailed = false;
  for (let i = 0; i < ids.length; i += 50) {
    if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
    const batch = ids.slice(i, i + 50);
    try {
      const body = await loadProducts(batch, signal);
      const current = currentPassesFromProducts(body);
      Object.assign(exitDates, exitDatesFromProducts(body));
      Object.assign(plans, current);
      detailsFailed ||= batch.some(id => !current[id]);
    } catch { detailsFailed = true; }
  }
  return { exitDates, plans, detailsFailed };
}

export function leavingCatalog(signal?: AbortSignal, force = false): Promise<LeavingCatalog> {
  return cachedCatalog("leaving", signal, force, validCatalog, leavingExpiry, () => loadLeavingCatalog(signal));
}

async function loadLeavingCatalog(signal?: AbortSignal): Promise<LeavingCatalog> {
  const checkedAt = Date.now();
  const [console, pc] = await Promise.all([
    loadCatalog(...feeds.console, signal).catch(() => null), loadCatalog(...feeds.pc, signal).catch(() => null),
  ]);
  if (!console && !pc) throw new Error("Game Pass catalog unavailable");
  const ids = [...new Set([...(console ?? []), ...(pc ?? [])])];
  if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
  const products = await loadLeavingProducts(ids, signal);
  return { console, pc, ...products, checkedAt };
}

export function needsLeavingCheck(game: Game) {
  return game.gamePass === true && game.owned === false && game.mark?.status !== "finished";
}

export function leavingMatches(games: readonly Game[], data: LeavingCatalog) {
  const console = new Set(data.console ?? []);
  const pc = new Set(data.pc ?? []);
  const dates = data.exitDates ?? {};
  return games.filter(needsLeavingCheck).flatMap(game => {
    const product = typeof game.productId === "string" ? game.productId.toUpperCase() : undefined;
    const base = game.baseProductIds?.length === 1 && typeof game.baseProductIds[0] === "string"
      ? game.baseProductIds[0].toUpperCase() : undefined;
    const matches = (id?: string) => !!id && (console.has(id) || pc.has(id));
    const selected = matches(product) ? product : matches(base) ? base : undefined;
    if (!selected) return [];
    return [{ game, console: console.has(selected), pc: pc.has(selected), base: selected !== product,
      exitAt: dates[selected], plans: data.plans?.[selected] }];
  });
}

// Xbox stores the global licence cutoff late on the day after the announced departure date
// (typically 10:00 UTC), so shift back across the UTC day boundary to get the announced date.
export function departureDay(exitAt: number): number {
  const shifted = new Date(exitAt - 11 * HOUR);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

export function departureDeadline(exitAt: number): number {
  const day = new Date(departureDay(exitAt));
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 23, 59, 59, 999).getTime();
}

export function leavingRemaining(exitAt: number, now: number = Date.now()) {
  const ms = departureDeadline(exitAt) - now;
  if (ms <= 0) return { kind: "expired" as const, value: 0 };
  if (ms >= DAY) return { kind: "days" as const, value: Math.floor(ms / DAY) };
  return { kind: "hours" as const, value: Math.max(1, Math.floor(ms / HOUR)) };
}
