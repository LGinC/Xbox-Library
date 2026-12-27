import { t } from "nsh/i18n";
import { nf } from "../core/i18n.js";
import type { Game } from "../core/state";

export type Change = { id: string; name: string; added: boolean; minutes: number; achievements: number; points: number };
export type History = { since?: number; log?: { at: number; changes: Change[] }[] };

export function recap(history: History, games: readonly Game[], year: number, month: number, owned = false) {
  const start = new Date(year, month ? month - 1 : 0, 1).getTime();
  const end = new Date(year, month || 12, 1).getTime();
  const during = (at?: number) => at != null && at >= start && at < end;
  const ownedIds = owned ? new Set(games.filter(g => g.owned !== false).map(g => g.id)) : null;
  const played = new Set<string>();
  const added = new Set<string>();
  let achievements = 0, points = 0, finished = 0, observed = false;
  let favorite: Game | undefined;
  for (const entry of history.log ?? []) {
    if (!during(entry.at)) continue;
    if (entry.at !== history.since || entry.changes.length) observed = true;
    for (const c of entry.changes) {
      if (ownedIds && !ownedIds.has(c.id)) continue;
      if (c.added) added.add(c.id);
      if (c.minutes || c.achievements || c.points) played.add(c.id);
      achievements += c.achievements;
      points += c.points;
    }
  }
  const library = !month && !observed ? { byMonth: Array<number>(12).fill(0), hasAchievements: false } : null;
  for (const g of games) {
    if (owned && g.owned === false) continue;
    if (library) {
      if (g.acquired && during(new Date(g.acquired).getTime())) added.add(g.id);
      const last = g.lastPlayed && new Date(g.lastPlayed);
      if (last && during(last.getTime())) {
        played.add(g.id);
        library.byMonth[last.getMonth()]++;
        if (g.ach && Number.isFinite(g.ach.cur)) {
          library.hasAchievements = true;
          achievements += g.ach.cur;
          if (Number.isFinite(g.ach.gs)) points += g.ach.gs;
        }
      }
    }
    if (g.mark?.status === "finished" && during(g.mark.statusAt)) {
      played.add(g.id);
      finished++;
    }
    if (played.has(g.id) && (g.mark?.rating ?? 0) > (favorite?.mark?.rating ?? 0)) favorite = g;
  }
  return { start, observed, achievements, points, added: added.size, played: played.size, finished, favorite: favorite?.title,
    library: library && (added.size || library.byMonth.some(Boolean)) ? library : null };
}

export function recapRows(r: ReturnType<typeof recap>): [string,string][] {
  const rows: [string,string][] = [
    [t("overview.played"), r.observed || r.played ? nf(r.played) : "—"],
    [t("activity.added"), r.observed || r.library ? nf(r.added) : "—"],
    [t("play.finished"), nf(r.finished)],
    [t(r.library ? "activity.totalEarned" : "activity.earned"),
      r.observed || r.library?.hasAchievements ? nf(r.achievements) + "  ·  " + nf(r.points) + " G" : "—"],
  ];
  if (r.favorite) rows.push([t("activity.favorite"), r.favorite]);
  return rows;
}
