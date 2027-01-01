import type { SeriesGame } from "xbox-native";
import type { Game, PlayStatus, Wish } from "../core/state";
import { calendarDay } from "./pass-value";

// Missing link = unique exact title only. A correction is a product, a local game, or an explicit opt-out.
export type Work = { title: string; date?: string; link?: string };
export type SeriesData = { name: string; story: boolean; works: Work[] }[];
export type Member = {
  title: string; link: string; game?: Game; wish?: string; date?: string;
  owned: boolean; minutes: number; earned: number; status?: PlayStatus; statusAt?: number;
};

export const product = (s?: string) => s && /^[a-zA-Z0-9]{12}$/.test(s) ? s.toUpperCase() : "";
const key = (s: string) => s.replace(/[™®©]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
export const validText = (s: string, limit: number) => !!s && s.length <= limit && !/[\x00-\x1f\x7f-\x9f]/.test(s);
export function release(s?: string) {
  if (!s || !/^\d{4}(-\d\d-\d\d)?$/.test(s) || s < "1950" || s >= "2200") return;
  if (s.length === 4) return s;
  const d = new Date(s + "T00:00:00Z");
  if (Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s) return s;
}

export type SeriesCatalog = { entries: Member[]; resolve: (work: Work) => Member | undefined };
export function seriesCatalog(games: readonly Game[], wishes: Record<string, Wish>): SeriesCatalog {
  const links = new Map<string, Member>();
  const titles = new Map<string, Member | null>();
  const entries: Member[] = [];
  function member(link: string, title: string) {
    let entry = links.get(link);
    if (!entry) {
      entry = { title: title.trim(), link, owned: false, minutes: 0, earned: 0 };
      entries.push(entry);
      links.set(link, entry);
    }
    return entry;
  }
  function alias(name: string, entry: Member) {
    const id = key(name);
    if (id) titles.set(id, !titles.has(id) || titles.get(id) === entry ? entry : null);
  }
  // Resolve one-hop editions before adding aliases. A chain must never pass a licence
  // through an intermediate edition, regardless of which game was indexed first.
  const bases = new Map<string, string>();
  for (const g of games) {
    if (g.type === "App" || !g.baseProductIds?.length) continue;
    const id = product(g.productId);
    if (!id) continue;
    const base = g.baseProductIds.length === 1 ? product(g.baseProductIds[0]) : "";
    bases.set(id, bases.has(id) && bases.get(id) !== base ? "" : base);
  }
  for (const g of games) {
    if (g.type === "App") continue;
    const id = product(g.productId);
    const base = id ? bases.get(id) : g.baseProductIds?.length === 1 ? product(g.baseProductIds[0]) : "";
    const canonical = base && !bases.has(base) ? base : id;
    const entry = member(canonical ? "p:" + canonical : "g:" + g.id, g.title);
    links.set("g:" + g.id, entry);
    if (id) links.set("p:" + id, entry);
    alias(g.title, entry);
    if (g.name !== g.title) alias(g.name, entry);
    const owned = g.source === "xbox" && g.owned === true && g.subscription == null;
    if (!entry.game || owned && !entry.owned || owned === entry.owned && (g.minutes ?? 0) > (entry.game.minutes ?? 0)) {
      entry.title = g.title.trim();
      entry.game = g;
      entry.owned = owned;
      if (id) entry.link = "p:" + id;
    }
    const rawDate = g.releaseDate?.trim() ?? "";
    const instant = release(rawDate.slice(0, 10)) && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawDate)
      ? new Date(rawDate).getTime() : NaN;
    const date = release(rawDate) ?? (Number.isFinite(instant) ? release(calendarDay(instant)) : undefined)
      ?? (!g.sus ? release(String(g.year ?? "")) : undefined);
    if (date && (!entry.date || date < entry.date)) entry.date = date;
    // Xbox can report the same lifetime counters on several editions.
    entry.minutes = Math.max(entry.minutes, g.minutes ?? 0);
    entry.earned = Math.max(entry.earned, g.ach?.cur ?? 0);
    if (g.mark?.status && (!entry.status || (g.mark.statusAt ?? 0) > (entry.statusAt ?? 0))) {
      entry.status = g.mark.status;
      entry.statusAt = g.mark.statusAt;
    }
  }
  for (const [raw, wish] of Object.entries(wishes)) {
    const id = product(raw);
    if (!id || wish.archived) continue;
    const entry = member("p:" + id, wish.title);
    entry.wish = id;
    alias(wish.title, entry);
  }
  function resolve(work: Work) {
    if (work.link) return links.get(work.link);
    const entry = titles.get(key(work.title));
    if (entry && (!work.date || !entry.date || entry.date.slice(0, 4) === work.date.slice(0, 4))) return entry;
  }
  return { entries, resolve };
}

// Prefixes propose a group for review; they never resolve a game or update a saved series.
export function suggestions(entries: Member[]) {
  const groups = new Map<string, SeriesData[number]>();
  for (const entry of entries) {
    const title = entry.title;
    if (!validText(title, 200) || !validText(entry.link, 514)) continue;
    const name = title.replace(/[™®©]/g, "").replace(/([\u3040-\u9fff])\d+$/, "$1")
      .split(/[:：]|\s+[-–—]\s+|\s+(?:\d+|[IVXL]+)(?=\s|[:：]|$)/i, 1)[0].trim();
    if (!validText(name, 80)) continue;
    const id = key(name);
    let group = groups.get(id);
    if (!group) {
      group = { name, story: false, works: [] };
      groups.set(id, group);
    }
    // Identically named products may be reboots. Leave the choice to the editor.
    group.works.push({ title, link: entry.link });
  }
  return Array.from(groups.values()).filter(g => g.works.length >= 2 && g.works.length <= 250 &&
    new Set(g.works.map(w => key(w.title))).size === g.works.length).sort((a, b) => b.works.length - a.works.length);
}

// An undated work on either side matches every release year of the same title.
export function collectionAdditions(works: readonly Work[], games: readonly SeriesGame[]) {
  const years = new Map<string, Set<string | undefined>>();
  for (const work of works) {
    const title = work.title.toLowerCase();
    let seen = years.get(title);
    if (!seen) {
      seen = new Set();
      years.set(title, seen);
    }
    seen.add(work.date?.slice(0, 4));
  }
  return games.filter(game => {
    const seen = years.get(game.title.toLowerCase());
    return !seen || !!game.date && !seen.has(undefined) && !seen.has(game.date.slice(0, 4));
  });
}

export function seriesReport(group: SeriesData[number], catalog: SeriesCatalog) {
  const rows = group.works.map((work, index) => {
    const entry = catalog.resolve(work);
    return { work, index, entry, duplicate: false, date: work.date ?? entry?.date };
  });
  if (!group.story) rows.sort((a, b) => (a.date ?? "~") < (b.date ?? "~") ? -1 : (a.date ?? "~") > (b.date ?? "~") ? 1 : a.index - b.index);
  const seen = new Set<Member>();
  let owned = 0, finished = 0, minutes = 0, earned = 0, count = 0;
  for (const row of rows) {
    const { entry } = row;
    if (entry && seen.has(entry)) {
      row.duplicate = true;
      continue;
    }
    count++;
    if (entry) {
      seen.add(entry);
      if (entry.owned) owned++;
      if (entry.status === "finished") finished++;
      minutes += entry.minutes;
      earned += entry.earned;
    }
  }
  const next = rows.find(r => !r.duplicate && r.entry?.status === "playing") ??
    rows.find(r => !r.duplicate && !r.entry?.status && r.entry?.owned) ??
    rows.find(r => !r.duplicate && !r.entry?.status);
  return { rows, next, count, owned, finished, minutes, earned };
}
