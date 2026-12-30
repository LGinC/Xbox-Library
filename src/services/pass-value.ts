import type { PassHistory, PassOffer, PassPlay } from "xbox-native";
import type { Game } from "../core/state";
import { names } from "../core/recapCurrencies.generated";
import { parseMinor } from "./money";

type Renewal = { date: string; minor: number; currency: string };
export type PassBudget = { renewals: Renewal[]; confirmed: string[] };
export type PassGame = PassPlay & { game: Game; product: string; explicit: boolean };

export function calendarDay(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function periodStart(days: number, now: number) {
  const today = new Date(now);
  return days ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1 - days).getTime()
    : new Date(today.getFullYear(), 0, 1).getTime();
}

export function renewal(date: string, amount: string, code: string): Renewal | undefined {
  const currency = code.trim().toUpperCase();
  if (!/^20\d\d-\d\d-\d\d$/.test(date) || date < "2017-01-01" || !/^[A-Z]{3}$/.test(currency) || !names.en[currency]) return;
  const [year, month, day] = date.split("-").map(Number);
  if (calendarDay(new Date(year, month - 1, day).getTime()) !== date) return;
  const minor = parseMinor(amount, currency);
  if (minor != null && minor > 0 && minor <= 1e12) return { date, minor, currency };
}

export function passTotals(history: PassHistory, renewals: readonly Renewal[], start: number, now: number) {
  const amounts = new Map<string, number>();
  const orders = new Set(history.unresolvedRefunds.map(calendarDay));
  const first = calendarDay(start), today = calendarDay(now);
  function add({ currency, minor }: Pick<Renewal, "currency" | "minor">) {
    const next = (amounts.get(currency) ?? 0) + minor;
    amounts.set(currency, Number.isSafeInteger(next) ? next : NaN);
  }
  for (const charge of history.charges) {
    orders.add(calendarDay(charge.at));
    add(charge);
  }
  for (const entry of renewals) {
    // A synced charge, even a fully refunded one, supersedes that local day's manual estimate.
    if (entry.date >= first && entry.date <= today && !orders.has(entry.date)) add(entry);
  }
  return { amounts, orders };
}

export function passGames(history: PassHistory, byId: Pick<ReadonlyMap<string, Game>, "get">, confirmed: readonly string[]) {
  const owned: PassGame[] = [], pending: PassGame[] = [], included: PassGame[] = [];
  const ids = new Set(confirmed);
  let minutes = 0, finished = 0, played = 0;
  for (const play of history.plays) {
    const game = byId.get(play.id);
    if (!game) continue;
    const product = game.productId?.toUpperCase() ?? "";
    const explicit = game.subscription === "GamePass";
    const item = { ...play, game, explicit, product };
    if (play.permanent) {
      owned.push(item);
    } else if (explicit || ids.has(play.id)) {
      included.push(item);
      if (play.played) played++;
      if (play.finished) finished++;
      minutes += play.minutes;
    } else {
      pending.push(item);
    }
  }
  return { included, pending, owned, minutes, finished, played };
}

export const tiers = ["Ultimate", "PC", "Premium", "Essential"] as const;
export function comparePlans(games: PassGame[], offers: ReadonlyMap<string, PassOffer>, pc: boolean) {
  const coverage = tiers.map(tier => ({ tier, covered: 0, lost: [] as string[] }));
  const required: string[] = [], unknown: string[] = [];
  const priced = new Set<string>();
  const prices = new Map<string, number>();
  for (const { game, product, played } of games) {
    const offer = offers.get(product);
    if (played && offer?.price && !priced.has(product)) {
      priced.add(product);
      const { currency, currentMinor } = offer.price;
      const sum = (prices.get(currency) ?? 0) + currentMinor;
      prices.set(currency, Number.isSafeInteger(sum) ? sum : NaN);
    }
    // No evidence for the selected platform is not evidence a downgrade loses this game.
    if (!offer || !(pc ? offer.pc : offer.console) || !offer.plans.some(tier => pc || tier !== "PC")) {
      unknown.push(game.title);
      continue;
    }
    const ultimate = offer.plans.includes("Ultimate");
    let alternate = false;
    for (const row of coverage) {
      if ((row.tier !== "PC" || pc) && offer.plans.includes(row.tier)) {
        row.covered++;
        if (row.tier !== "Ultimate") alternate = true;
      } else if (ultimate) row.lost.push(game.title);
    }
    if (ultimate && !alternate) required.push(game.title);
  }
  return { prices, priced: priced.size, required, coverage, unknown };
}
