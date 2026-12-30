import { computed, locale, signal } from "nsh";
import { Xbox, type Achievement } from "xbox-native";
import { preference, unsaved } from "../core/edits";
import { ready, state, type Game } from "../core/state";
import { busy, sessionEpoch } from "../store";
import { primaryMarket } from "./markets";

type Mark = { favorite?: true; pinned?: true; note?: string; link?: string };
export type HunterData = { xuid: string; day: number; month: number; marks: Record<string, Mark> };
export type Entry = { title: string; name: string; key: string; item?: Achievement };

const owner = computed(() => ready() ? state().accountId ?? "" : "");
export const hunter = computed<HunterData>(() => {
  const data = ready() ? state().settings.hunter : undefined;
  return data?.xuid === owner() ? data : { xuid: owner(), day: 0, month: 0, marks: {} };
});
const saving = signal(false);
export const locked = () => saving() || unsaved() || busy() === "profile" || busy() === "xbox";
export async function save(data: HunterData, done?: () => void) {
  if (locked() || data.xuid !== owner()) return;
  saving.set(true);
  try { await preference("hunter", data, done); }
  finally { saving.set(false); }
}
export function saveMark(key: string, mark: Mark, done?: () => void) {
  if (!owner() || !key) return;
  const marks = { ...hunter().marks };
  if (mark.favorite || mark.pinned || mark.note || mark.link) marks[key] = mark;
  else delete marks[key];
  return save({ ...hunter(), marks }, done);
}

// No credentials, local addresses or ambiguous authority delimiters. Recheck on open,
// not just when editing: an older profile can contain imported text.
export function guideUrl(value: string) {
  if (value.length > 2048 || /[\s\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) return false;
  // Native links are capped in UTF-8 bytes. Short inputs fit even at three bytes per UTF-16 unit.
  if (value.length * 3 > 2048 && new TextEncoder().encode(value).length > 2048) return false;
  const match = /^https:\/\/((?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63})(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(value);
  return !!match && match[1].length <= 253 && (!match[2] || +match[2] > 0) && URL.canParse(value);
}

// The numeric title stays stable across library product merges and translations.
function markKey(title: string, item: Achievement) {
  const scid = item.serviceConfigId ?? "";
  return item.id && /^[\w-]{1,128}$/.test(item.id) && /^[\w-]{0,128}$/.test(scid)
    ? `${title}:${scid.toLowerCase()}:${item.id}` : "";
}
export function entry(game: Game, item: Achievement, key = markKey(game.titleId!, item)): Entry {
  return { title: game.title, name: game.name, key, item };
}

// Discard the whole in-memory result on sign-out, profile, language or market change.
export const scope = computed(() => ({
  xuid: owner(), epoch: sessionEpoch(), lang: locale(), market: primaryMarket(), cache: new Map<string, Achievement[]>(),
}));
const revision = signal(0);
export function records() { revision(); return scope().cache; }
export async function load(title: string, signal: AbortSignal) {
  const user = scope();
  if (!user.xuid) throw new Error("auth.expired");
  const items = await Xbox.achievements(title, user.lang);
  if (signal.aborted || user !== scope()) return [];
  // Overlapping pages must not award the same unlock twice.
  const seen = new Set<string>();
  let count = 0;
  for (const item of items) {
    const key = markKey(title, item);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    items[count++] = item;
  }
  items.length = count;
  user.cache.set(title, items);
  revision.set(revision() + 1);
  return items;
}

export function summary(game: Game, items?: Achievement[]) {
  const ach = game.ach;
  let count = ach?.total && ach.total >= ach.cur ? ach.total - ach.cur : undefined;
  let score = ach?.gsTotal && ach.gsTotal >= ach.gs ? ach.gsTotal - ach.gs : undefined;
  let total = ach?.total;
  if (items?.length && items.length >= (total ?? 0)) {
    let missing = 0, points = 0, known = true;
    for (const item of items) {
      if (item.unlocked) continue;
      missing++;
      if (item.points == null) known = false;
      else points += item.points;
    }
    if (items.length - missing >= (ach?.cur ?? 0)) {
      total = items.length;
      count = missing;
      if (known) score = points;
    }
  }
  return { game, count, score, near: !!count && !!total && count * 10 <= total };
}

export function overview(titles: Map<string, Game>, cache: Map<string, Achievement[]>, now: number, mode: string) {
  const date = new Date(now);
  const monthStart = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  const today = date.setHours(0, 0, 0, 0);
  const rows: Entry[] = [];
  let day = 0, month = 0, loaded = 0, incomplete = 0;
  for (const [id, items] of cache) {
    const game = titles.get(id);
    if (!game) continue;
    loaded++;
    let earned = 0, partial = !items.length || items.length < (game.ach?.total ?? 0);
    for (const item of items) {
      if (!item.unlocked) {
        if (mode === "remaining") rows.push(entry(game, item));
        continue;
      }
      earned++;
      const at = item.unlockedAt;
      if (!at || at > now) { partial = true; continue; }
      if (mode === "timeline") rows.push(entry(game, item));
      if (item.points == null) { partial = true; continue; }
      if (at >= today) day += item.points;
      if (at >= monthStart) month += item.points;
    }
    if (partial || earned < (game.ach?.cur ?? 0)) incomplete++;
  }
  if (mode === "timeline") rows.sort((a, b) => b.item!.unlockedAt! - a.item!.unlockedAt!);
  return { day, month, loaded, incomplete, rows };
}

export function savedEntries(titles: Map<string, Game>, cache: Map<string, Achievement[]>, marks: HunterData["marks"]) {
  const saved: Entry[] = [];
  const keys = new Set(Object.keys(marks));
  for (const [title, items] of cache) {
    if (!keys.size) break;
    const game = titles.get(title);
    if (!game) continue;
    for (const item of items) {
      const key = markKey(title, item);
      if (!keys.delete(key)) continue;
      saved.push(entry(game, item, key));
      if (!keys.size) return saved;
    }
  }
  for (const key of keys) {
    const id = key.split(":")[0];
    const game = titles.get(id);
    saved.push({ title: game?.title ?? "#" + id, name: game?.name ?? "", key });
  }
  return saved;
}
