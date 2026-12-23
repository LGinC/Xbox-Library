import type { TranslationKey } from "nsh/i18n";
import { byId, index } from "../core/state";

type StatKey = Extract<TranslationKey, `stats.${string}`>;
type Rating = { id: string; user: number; meta: number };
type Bar = { label: string; value: number };

export type Summary = {
  count: number; owned: number; played: number; later: number; touched: number; month: number;
  backlog: number; known: number; hours: number; days: number; minutes: number;
  unlocked: number; achievements: number; gs: number; possible: number; half: number; completed: number;
  devices: Record<string, number>; eras: Record<string, number>; purchases: Record<string, number>;
  months: Bar[]; topGenres: Bar[]; time: number[]; scores: number[]; lengths: number[];
  top: { id: string; minutes: number }[]; ratings: Rating[]; gaps: (Rating & { gap: number })[];
  averages: (number | null)[]; playedAvg: number | null; unplayedAvg: number | null; anniversary?: string;
};

type Analysis = {
  profile: { kind: StatKey; traits: StatKey[]; xp: number; level: number; progress: number; grades: { key: StatKey; grade: number }[] };
  awards: { key: StatKey; id: string }[];
  picks: { key: StatKey; ids: string[] }[];
  relations: { key: StatKey; r: number; count: number }[];
  series: { name: string; count: number; hours: number }[];
};

export function analyze(summary: Summary) {
  return { ...summary, ...index().analyze() as Analysis, byId: byId() };
}
export type Report = ReturnType<typeof analyze>;
