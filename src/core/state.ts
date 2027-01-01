import { computed, effect, locale, signal } from "nsh";
import { setLocale } from "nsh/i18n";
import { Library, type Accessor, type GameIndex, type GameTotals } from "xbox-native";
import type { PassBudget } from "../services/pass-value";
import type { HunterData } from "../services/hunter";
import type { SeriesData } from "../services/series";

type Meta = Readonly<{
  status?: string; title?: string; year?: number; user?: number; meta?: number;
  releaseDate?: string; userCount?: number; metaCount?: number; slug?: string; genres?: string[]; error?: string;
}>;
type Lengths = Readonly<{
  status?: string; manual?: boolean; id?: number; error?: string;
  main?: number; plus?: number; full?: number;
}>;
export type Extra = Readonly<{ name: string; productId: string; parentProductId: string; parentName?: string; subscription?: string; igdbId?: number }>;
export type PlayStatus = "playing" | "finished" | "paused" | "dropped";
export type Game = Readonly<{
  id: string; name: string; title: string; source?: string; image?: string; devices?: string[]; minutes?: number;
  type?: string; developer?: string; publisher?: string; releaseDate?: string;
  owned?: boolean; subscription?: string; baseProductIds?: string[]; skuIds?: string[]; supportedLanguage?: string;
  progress?: number; completed: boolean; productId?: string; titleId?: string; gamePass?: boolean; lastPlayed?: string; acquired?: string;
  ach?: { cur: number; total: number | null; gs: number; gsTotal: number };
  played: boolean; touched?: boolean; sus: boolean; year?: number; hours?: number; slug?: string;
  mark?: Readonly<{ played?: number; unplayed?: number; later?: number; rating?: number; note?: string; status?: PlayStatus; statusAt?: number; tags?: string[] }> | null;
  score?: Meta | null; length?: Lengths | null;
}>;

export type PriceGoal = { targetMinor?: number; discount?: number };
export type MarketHistory = Readonly<PriceGoal & {
  checked: number; prices: [number, number, string][]; original?: number; unavailable?: boolean;
  low?: [number, number]; pass?: boolean; passAlert?: boolean;
}>;
export type Wish = Readonly<{ title: string; regions: Record<string, MarketHistory>; archived?: boolean }>;
export type WishList = Readonly<{ ids: string[]; budgets: Record<string, number> }>;
export type View = Readonly<{
  orderCount: number; totals: GameTotals;
  accountId?: string | null; wishlist: Record<string, Wish>; wishLists: Record<string, WishList>;
  revision: number; libraryRevision: number; ordersRevision: number; games: Game[]; extras: Extra[]; genres: string[]; lang: string; gamertag?: string; hiddenCount: number;
  libAt?: number; fetchAt?: number;
  view: string; libraryView: string; layout: string; statsScope: string; statsList: string; pickScope: string; pickMood: string;
  home: { collapsed?: boolean; challenge?: { month: string; goal?: number; base: string[]; celebrated?: boolean } };
  settings: Readonly<{ rule: boolean; online: boolean; localCurrency: string; markets: string[]; passBudget?: PassBudget;
    hunter?: HunterData; series?: SeriesData; streamRegion?: string; daily: number; goal: number; minHours: number; minPct: number }>;
  sort: Readonly<{ key: string; dir: string }>; filters: Readonly<Record<string, string | boolean>>;
  lists: Record<string, { view: string; query: string; filters: Record<string, string | boolean>; sort: { key: string; dir: string } }>;
}>;

const source = signal<Accessor<GameIndex | null> | null>(null);
export const index = () => source()!()!;
type Incremental = "settings" | "wishlist" | "wishLists";
type Delta = Omit<View, "games" | "extras" | Incremental> & Partial<Pick<View, Incremental>> & { changes: [number, Game][] };
const emptyTotals: GameTotals = { played: 0, later: 0, minutes: 0, scores: 0, lengths: 0, missing: 0 };
type Projection = View & { offsets: Map<string, number> };

const projection = computed<Projection | undefined>(previous => {
  const current = source()?.();
  if (!current) return;
  const data = current.delta(previous?.revision ?? 0) as Delta | View;
  if ("games" in data) {
    const offsets = new Map<string, number>();
    data.games.forEach((game, i) => offsets.set(game.id, i));
    return { ...data, offsets };
  }
  const { changes, ...controls } = data;
  if (!changes.length) return { ...previous!, ...controls };
  const games = previous!.games.slice();
  for (const [i, game] of changes) games[i] = game;
  return { ...previous!, ...controls, games };
});
export const ready = computed(() => !!projection());
export const state = () => projection()!;
export const libraryRevision = computed(() => projection()?.libraryRevision);
export const ordersRevision = computed(() => projection()?.ordersRevision);

// Native revisions return fresh objects. Compare only the small JSON slices shown in a panel.
export const sameData = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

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
export const wishLists = computed<View["wishLists"]>(() => projection()?.wishLists ?? {});
export const hasGames = computed(() => games().length > 0);
export const filters = () => state().filters;
export const activeFilters = computed(() => Object.entries(projection()?.filters ?? {}).filter(([key,value]) => value && (key === "tag" || value !== "0")));
export const page = computed(() => projection()?.view ?? "all");
const offsets = computed(() => projection()?.offsets);
export const byId = computed(() => {
  const all = games(), positions = offsets();
  return {
    get: (id: string) => all[positions?.get(id) ?? -1],
    has: (id: string) => positions?.has(id) ?? false,
  };
});
const listing = computed<{ revision: number; positions: number[]; totals: GameTotals }>(previous => {
  const revision = projection()?.revision;
  if (!revision) return { revision: 0, positions: [], totals: emptyTotals };
  const lang = locale();
  const change = index().ordered(query(), lang, previous?.revision ?? 0, (a, b) => a.localeCompare(b, lang));
  return { revision, positions: change?.positions ?? previous!.positions, totals: change?.totals ?? previous!.totals };
});
export const positions = computed(() => listing().positions);
export const rows = () => {
  const all = games();
  return positions().map(i => all[i]);
};
export const stats = computed(() => projection()?.totals ?? emptyTotals);
export const results = computed(() => listing().totals);
