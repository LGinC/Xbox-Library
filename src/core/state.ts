import { computed, effect, locale, signal } from "nsh";
import { setLocale } from "nsh/i18n";
import { Library, type Accessor, type GameIndex } from "xbox-native";
import type { Summary } from "../services/report";

type Meta = Readonly<{
  status?: string; title?: string; year?: number; user?: number; meta?: number;
  userCount?: number; metaCount?: number; slug?: string; genres?: string[]; error?: string;
}>;
type Lengths = Readonly<{
  status?: string; manual?: boolean; id?: number; error?: string;
  main?: number; plus?: number; full?: number;
}>;
export type Game = Readonly<{
  id: string; name: string; title: string; image?: string; devices?: string[]; minutes?: number;
  progress?: number; productId?: string; gamePass?: boolean; lastPlayed?: string; acquired?: string;
  ach?: { cur: number; total: number; gs: number; gsTotal: number };
  played: boolean; sus: boolean; year?: number; hours?: number; slug?: string;
  mark?: Readonly<{ played?: number; unplayed?: number; later?: number; rating?: number; note?: string }>;
  score?: Meta; length?: Lengths;
}>;
type View = Readonly<{
  games: Game[]; genres: string[]; lang: string; gamertag?: string; hiddenCount: number;
  view: string; libraryView: string; layout: string; statsScope: string; pickScope: string; pickMood: string;
  settings: Readonly<{ rule: boolean; online: boolean; daily: number; goal: number; minHours: number; minPct: number }>;
  sort: Readonly<{ key: string; dir: string }>; filters: Readonly<Record<string, string | boolean>>;
}>;

const source = signal<Accessor<GameIndex | null> | null>(null);
export const index = () => source()!()!;
const projection = computed(() => source()?.()?.view() as View | undefined);
export const ready = () => !!projection();
export const state = () => projection()!;

export async function subscribe() {
  const current = await Library.observe();
  source.set(current);
}
effect(() => {
  const lang = projection()?.lang;
  if (lang && locale() !== lang) queueMicrotask(() => setLocale(lang));
});

export const query = signal("");
export const games = () => projection()?.games ?? [];
export const filters = () => state().filters;
export const page = () => state().view;
export const byId = computed(() => new Map(games().map(game => [game.id, game])));
export const positions = computed(() => ready() ? index().list(query(), (a, b) => a.localeCompare(b, locale())) : []);
export const rows = computed(() => positions().map(i => games()[i]));
const overview = computed(() => ready() ? index().summary(false) as Summary : null);
export const stats = () => overview()!;
