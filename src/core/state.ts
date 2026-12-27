import { computed, effect, locale, signal, untracked } from "nsh";
import { setLocale } from "nsh/i18n";
import { Library, type Accessor, type GameIndex } from "xbox-native";

type Meta = Readonly<{
  status?: string; title?: string; year?: number; user?: number; meta?: number;
  releaseDate?: string; userCount?: number; metaCount?: number; slug?: string; genres?: string[]; error?: string;
}>;
type Lengths = Readonly<{
  status?: string; manual?: boolean; id?: number; error?: string;
  main?: number; plus?: number; full?: number;
}>;
export type Extra = Readonly<{ name: string; productId: string; parentProductId: string; parentName?: string; subscription?: string; igdbId?: number }>;
type Money = number | string;
export type LocalPrice = {
  currency: string;
  rates: Record<string, { date: string; rate: number }>;
  totalMinor: number | null;
  lines: (number | null)[];
};
type Billing = {
  currencyCode?: string; paidAmount?: Money; totalAmount?: Money; totalPrice?: Money; amount?: Money; refundAmount?: Money;
  payments?: { currencyCode?: string; amount?: Money; paymentAmount?: Money; refundAmount?: Money }[];
};
export type Order = Billing & {
  orderDate: number | null; orderState: string | null; totalRefundAmount?: Money;
  localPrice?: LocalPrice;
  orderLineItems: (Billing & {
    productId: string; skuId: string | null; title: string | null; billingState: string | null; quantity?: number;
    retailPrice?: Money; listPrice?: Money; unitPrice?: Money; price?: Money; discountAmount?: Money;
    totalAmountBeforeTax?: Money; taxAmount?: Money; isTaxIncluded?: boolean; taxType?: string;
  })[];
};
export type PlayStatus = "playing" | "finished" | "paused" | "dropped";
export type Game = Readonly<{
  id: string; name: string; title: string; image?: string; devices?: string[]; minutes?: number;
  type?: string; developer?: string; publisher?: string; releaseDate?: string;
  owned?: boolean; subscription?: string; baseProductIds?: string[]; skuIds?: string[]; supportedLanguage?: string;
  progress?: number; productId?: string; titleId?: string; gamePass?: boolean; lastPlayed?: string; acquired?: string;
  ach?: { cur: number; total: number | null; gs: number; gsTotal: number };
  played: boolean; touched?: boolean; sus: boolean; year?: number; hours?: number; slug?: string;
  mark?: Readonly<{ played?: number; unplayed?: number; later?: number; rating?: number; note?: string; status?: PlayStatus; statusAt?: number; tags?: string[] }>;
  score?: Meta; length?: Lengths;
}>;

export function allAchievements(game: Game, total = game.ach?.total) {
  const { ach, progress } = game;
  if (!ach) return progress === 100;
  if (total && total > 0) return ach.cur === total;
  return progress === 100 && ach.cur > 0 && ach.gsTotal > 0 && ach.gs === ach.gsTotal;
}

type View = Readonly<{
  revision: number; libraryRevision: number; games: Game[]; extras: Extra[]; genres: string[]; lang: string; gamertag?: string; hiddenCount: number;
  libAt?: number; fetchAt?: number;
  view: string; libraryView: string; layout: string; statsScope: string; statsList: string; pickScope: string; pickMood: string;
  home: { collapsed?: boolean; challenge?: { month: string; goal?: number; base: string[]; celebrated?: boolean } };
  settings: Readonly<{ rule: boolean; online: boolean; localCurrency: string; daily: number; goal: number; minHours: number; minPct: number }>;
  sort: Readonly<{ key: string; dir: string }>; filters: Readonly<Record<string, string | boolean>>;
  lists: Record<string, { view: string; query: string; filters: Record<string, string | boolean>; sort: { key: string; dir: string } }>;
}>;

const source = signal<Accessor<GameIndex | null> | null>(null);
export const index = () => source()!()!;
type Delta = Omit<View, "games" | "extras"> & { changes: [number, Game][] };
type Totals = { played: number; later: number; minutes: number; scores: number; lengths: number; missing: number };
const emptyTotals = { played: 0, later: 0, minutes: 0, scores: 0, lengths: 0, missing: 0 };
type Projection = View & { offsets: Map<string, number>; totals: Totals };

function count(totals: Totals, game: Game, sign: number) {
  if (game.played) totals.played += sign;
  if (game.mark?.later) totals.later += sign;
  totals.minutes += sign * (Number(game.minutes) || 0);
  if (game.score?.user != null) totals.scores += sign;
  if (game.length?.status === "ok") totals.lengths += sign;
  if (game.score?.status === "notfound") totals.missing += sign;
}

const projection = computed<Projection | undefined>(previous => {
  const current = source()?.();
  if (!current) return;
  const data = current.delta(previous?.revision ?? 0) as Delta | View;
  if ("games" in data) {
    const offsets = new Map<string, number>();
    const totals = { ...emptyTotals };
    data.games.forEach((game, i) => { offsets.set(game.id, i); count(totals, game, 1); });
    return { ...data, offsets, totals };
  }
  const { changes, ...controls } = data;
  if (!changes.length) return { ...previous!, ...controls };
  const games = previous!.games.slice();
  const totals = { ...previous!.totals };
  for (const [i, game] of changes) {
    count(totals, games[i], -1);
    games[i] = game;
    count(totals, game, 1);
  }
  return { ...previous!, ...controls, games, totals };
});
export const ready = computed(() => !!projection());
export const state = () => projection()!;
// A restored backup can keep the sync timestamp while removing all orders.
export const libraryRevision = computed(() => projection()?.libraryRevision);
export const orders = computed(() => libraryRevision() ? untracked(() => index().orders() as Order[]) : []);

// Native revisions return fresh objects. Compare only the small JSON slices shown in a panel.
export const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function subscribe() {
  const current = await Library.observe();
  source.set(current);
}
effect(() => {
  const lang = projection()?.lang;
  if (lang && locale() !== lang) queueMicrotask(() => setLocale(lang));
});

export const query = signal("");
export const games = computed(() => projection()?.games ?? []);
export const hasGames = computed(() => games().length > 0);
export const filters = () => state().filters;
export const activeFilters = computed(() => Object.entries(projection()?.filters ?? {}).filter(([key,value]) => value && (key === "tag" || value !== "0")));
export const page = computed(() => projection()?.view ?? "all");
export const byId = computed(() => {
  const data = projection();
  return {
    get: (id: string) => data?.games[data.offsets.get(id) ?? -1],
    has: (id: string) => data?.offsets.has(id) ?? false,
  };
});
const listing = computed<{ revision: number; positions: number[] }>(previous => {
  const revision = projection()?.revision;
  if (!revision) return { revision: 0, positions: [] };
  const lang = locale();
  const positions = index().ordered(query(), lang, previous?.revision ?? 0, (a, b) => a.localeCompare(b, lang));
  return { revision, positions: positions ?? previous!.positions };
});
export const positions = computed(() => listing().positions);
export const rows = () => {
  const all = games();
  return positions().map(i => all[i]);
};
export const stats = computed(() => projection()?.totals ?? emptyTotals);
export const results = computed(() => {
  if (positions().length === games().length) return stats();
  const totals = { ...emptyTotals };
  const all = games();
  for (const i of positions()) count(totals, all[i], 1);
  return totals;
});
