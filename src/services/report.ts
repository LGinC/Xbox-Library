import { t, type TranslationKey } from "nsh/i18n";
import { fmtH, fmtMin, HU, nf } from "../core/i18n.js";
import { byId, index } from "../core/state";

type StatKey = Extract<TranslationKey, `stats.${string}`>;
type Rating = { id: string; user: number; meta: number };
type Bar = { label: string; value: number };
export type BacklogKey = "backlog" | "later" | "good" | "all";
type BacklogList = { count: number; known: number; hours: number };
type PersonalGap = { id: string; mine: number; user: number; gap: number };
type PersonalRatings = {
  count: number; average: number | null; crowdAverage: number | null; distribution: number[];
  correlation: number | null; higher: PersonalGap[]; lower: PersonalGap[];
};
type LaterInfo = {
  count: number; open: number; known: number; hours: number; average: number | null; libraryAverage: number | null;
  short: number; long: number; oldest: { id: string; at: number } | null;
  suggestion: { id: string; user: number; hours: number } | null;
};

export type Summary = {
  backlogs: Record<BacklogKey, BacklogList>; personalRatings: PersonalRatings; laterInfo: LaterInfo;
  count: number; owned: number; played: number; later: number; touched: number; month: number;
  backlog: number; known: number; hours: number; days: number; minutes: number;
  unlocked: number; achievements: number | null; gs: number; possible: number; half: number; completed: number;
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

export function summaryText(data: Report, gamertag?: string): string {
  const top = data.top[0];
  const game = top && data.byId.get(top.id);
  const backlog = data.backlogs.backlog;
  const lines = [
    `🎮 ${gamertag || t("stats.playerFallback")} · ${t("stats.summaryTitle")}`,
    `${t("stats.playerType")}  ${t(data.profile.kind)}`,
  ];
  if (data.profile.traits.length) lines.push(data.profile.traits.map(key => t(key)).join(" · "));
  lines.push(`${t("overview.games")}  ${nf(data.count)} · ${t("overview.played")}  ${nf(data.played)}`);
  if (data.minutes) lines.push(`${t("overview.playtime")}  ${fmtMin(data.minutes)}`);
  if (game) lines.push(`${t("stats.mostPlayed")}  ${game.title} · ${fmtMin(top.minutes)}`);
  if (data.gs) lines.push(`${t("stats.gamerscore")}  ${nf(data.gs)}`);
  if (backlog.count) lines.push(t("stats.summaryBacklog", { count: backlog.count, hours: fmtH(backlog.hours) + " " + HU(), known: backlog.known }));
  return lines.join("\n");
}
