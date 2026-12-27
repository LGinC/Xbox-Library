import { t } from "nsh/i18n";
import { fmtMin, genreName, nf } from "../core/i18n.js";
import type { Game } from "../core/state";

export type Change = { id: string; name: string; added: boolean; minutes: number; achievements: number; points: number };
export type History = { since?: number; log?: { at: number; changes: Change[] }[] };

export function recap(history: History, games: readonly Game[], year: number, month: number, owned = false) {
  const start = new Date(year, month ? month - 1 : 0, 1).getTime();
  const end = new Date(year, month || 12, 1).getTime();
  const during = (at?: number) => at != null && at >= start && at < end;
  const current = new Map(games.map(g => [g.id, g]));
  const played = new Set<string>();
  const minutesByGame = new Map<string, number>();
  const titles = new Map<string, string>();
  const genres = new Map<string, number>();
  const months = Array<number>(12).fill(0);
  const added = new Set<string>();
  let minutes = 0, achievements = 0, points = 0, finished = 0, observed = false;
  for (const entry of history.log ?? []) {
    if (!during(entry.at)) continue;
    if (entry.at !== history.since || entry.changes.length) observed = true;
    for (const c of entry.changes) {
      const game = current.get(c.id);
      if (owned && (!game || game.owned === false)) continue;
      if (c.added) added.add(c.id);
      if (c.minutes || c.achievements || c.points) played.add(c.id);
      minutes += c.minutes;
      achievements += c.achievements;
      points += c.points;
      months[new Date(entry.at).getMonth()] += c.minutes;
      if (!c.minutes) continue;
      minutesByGame.set(c.id, (minutesByGame.get(c.id) ?? 0) + c.minutes);
      titles.set(c.id, game?.title ?? c.name);
      for (const genre of game?.score?.genres ?? []) genres.set(genre, (genres.get(genre) ?? 0) + c.minutes);
    }
  }
  for (const g of games) {
    if (owned && g.owned === false) continue;
    if (g.mark?.status === "finished" && during(g.mark.statusAt)) {
      played.add(g.id);
      finished++;
    }
  }
  const ranked = [...minutesByGame].sort((a,b) => b[1] - a[1]);
  const top = ranked.length ? titles.get(ranked[0][0]) : undefined;
  const favorite = games.filter(g => played.has(g.id) && g.mark?.rating)
    .sort((a,b) => (b.mark?.rating ?? 0) - (a.mark?.rating ?? 0) || (minutesByGame.get(b.id) ?? 0) - (minutesByGame.get(a.id) ?? 0))[0]?.title;
  const genre = [...genres].sort((a,b) => b[1] - a[1])[0]?.[0];
  return { start, observed, minutes, achievements, points, added: added.size, played: played.size, finished, favorite, top, genre, months };
}

export function recapRows(r: ReturnType<typeof recap>, spending?: string): [string,string][] {
  const rows: [string,string][] = [
    [t("activity.minutes"), r.observed ? fmtMin(r.minutes) || "0" : "—"],
    [t("overview.played"), r.observed || r.played ? nf(r.played) : "—"], [t("activity.added"), r.observed ? nf(r.added) : "—"],
    [t("play.finished"), nf(r.finished)], [t("activity.earned"), r.observed ? nf(r.achievements) + "  ·  " + nf(r.points) + " G" : "—"],
  ];
  if (r.favorite) rows.push([t("activity.favorite"), r.favorite]);
  if (r.top) rows.push([t("activity.top"), r.top]);
  if (r.genre) rows.push([t("activity.genre"), genreName(r.genre)]);
  if (spending) rows.push([t("activity.spent"), spending]);
  return rows;
}
