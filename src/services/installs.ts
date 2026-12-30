import type { Departure, InstallDrive, InstalledGame } from "xbox-native";
import type { Game } from "../core/state";
import { leavingRemaining } from "./leaving";

export type InstallRow = {
  title: string; game?: Game; productId?: string; bytes?: number | null; lastActive?: number | null;
  device: string; drive?: InstallDrive; identity?: string;
};

function compatible(game: Game, model: string) {
  if (game.type === "App") return false;
  return game.devices?.some(device => model === "PC" ? device === "PC" || device === "Win32" :
    device.startsWith("Xbox") && !(model.startsWith("XboxOne") && device === "XboxSeries"));
}

// A shared title ID, multi-game bundle or repeated drive ID is not a unique match.
function unique<T>(map: Map<string, T | null>, id: string, value: T) {
  map.set(id, map.has(id) ? null : value);
}

type InstallIndex = {
  library: readonly Game[]; products: Map<string, Game | null>; bases: Map<string, Game | null>; titles: Map<string, Game | null>;
};

export function installIndex(library: readonly Game[]): InstallIndex {
  const products = new Map<string, Game | null>();
  const bases = new Map<string, Game | null>();
  const titles = new Map<string, Game | null>();
  for (const game of library) {
    if (game.productId) unique(products, game.productId.toUpperCase(), game);
    if (game.baseProductIds?.length === 1) unique(bases, game.baseProductIds[0].toUpperCase(), game);
    if (game.titleId) unique(titles, game.titleId, game);
  }
  return { library, products, bases, titles };
}

export const byTitle = (a: InstallRow, b: InstallRow) => a.title.localeCompare(b.title);
export const bySize = (a: InstallRow, b: InstallRow) => (b.bytes ?? -1) - (a.bytes ?? -1) || byTitle(a, b);

export function matchInstalls(source: readonly Game[] | InstallIndex, packages: readonly InstalledGame[],
  model: string, device = "", drives: readonly InstallDrive[] = [], single = true) {
  const { library, products, bases, titles } = "library" in source ? source : installIndex(source);
  const disks = new Map<string, InstallDrive | null>();
  for (const drive of drives) if (drive.id) unique(disks, drive.id, drive);
  const installed: InstallRow[] = [], missing: InstallRow[] = [];
  const seen = single ? new Set<Game>() : undefined;
  const copies = new Map<string, InstallRow | null>();
  for (const item of packages) {
    const productId = item.productId?.toUpperCase();
    const game = (productId ? products.get(productId) ?? bases.get(productId) : null)
      ?? (item.titleId ? titles.get(item.titleId) : null) ?? undefined;
    if (game) seen?.add(game);
    const product = productId || game?.productId?.toUpperCase();
    const identity = product ? "p:" + product : item.titleId ? "t:" + item.titleId : undefined;
    const drive = item.driveId ? disks.get(item.driveId) ?? undefined : undefined;
    // A known instance supersedes the anonymous report for this game and drive,
    // regardless of arrival order. Other known instances remain separate copies.
    const location = identity && identity + ":" + (item.driveId ?? "");
    const key = item.instanceId ? "i:" + item.instanceId : location;
    if (item.instanceId && location) copies.set(location, null);
    const previous = key && copies.get(key);
    if (previous === null) continue;
    if (previous) {
      if (previous.drive !== drive || previous.identity !== identity) previous.drive = undefined;
      if (previous.identity !== identity) previous.identity = undefined;
      if (previous.bytes !== item.bytes) previous.bytes = undefined;
      previous.lastActive = Math.max(previous.lastActive ?? 0, item.lastActive ?? 0);
      continue;
    }
    const row = { title: game?.title || item.name, game, productId, identity, device, drive,
      bytes: item.bytes, lastActive: item.lastActive };
    if (key) copies.set(key, row);
    else installed.push(row);
  }
  for (const row of copies.values()) if (row) installed.push(row);
  if (seen) {
    for (const game of library) {
      if (!seen.has(game) && compatible(game, model)) missing.push({ title: game.title, game, device });
    }
    installed.sort(byTitle);
    missing.sort(byTitle);
  }
  return { installed, missing };
}

export function duplicateInstalls(rows: readonly InstallRow[]) {
  const first = new Map<string, string>(), duplicates = new Set<string>();
  for (const { identity, device } of rows) {
    if (!identity) continue;
    const other = first.get(identity);
    if (other === undefined) first.set(identity, device);
    else if (other !== device) duplicates.add(identity);
  }
  return rows.filter(row => row.identity && duplicates.has(row.identity));
}

export function lastActivity(row: InstallRow) {
  const game = row.game;
  return Math.max(row.lastActive ?? 0, game?.lastPlayed ? new Date(game.lastPlayed).getTime() || 0 : 0);
}

export function inactive(row: InstallRow, now: number) {
  const last = lastActivity(row);
  const cutoff = now - 90 * 86400000;
  const mark = row.game?.mark;
  // A recent manual play/finish is a veto, not proof of an old play session.
  return last > 0 && last < cutoff && (mark?.played ?? 0) < cutoff &&
    (mark?.status !== "finished" || (mark.statusAt ?? 0) < cutoff);
}

export function departures(items: readonly Departure[], links: readonly { gameId?: string | null }[], now: number) {
  const products = new Map<string, Departure>(), library = new Map<string, Departure>();
  items.forEach((item, i) => {
    if (item.day != null && leavingRemaining(item.day, now).kind === "expired") return;
    products.set(item.id, item);
    const id = links[i]?.gameId;
    if (id) library.set(id, item);
  });
  return (row: InstallRow, pc: boolean) => {
    const direct = row.productId && products.get(row.productId);
    const match = direct || (row.game && (!row.productId || row.productId === row.game.productId?.toUpperCase())
      ? library.get(row.game.id) : undefined);
    return match && (pc ? match.pc : match.console) ? match : undefined;
  };
}

// Decimal GB, like the displayed drive sizes. Convert exactly, including fractional MB.
export function installBytes(value: string) {
  const parts = /^(\d*)(?:[.,](\d{0,9}))?$/.exec(value.trim());
  if (!parts) return;
  const bytes = Number(parts[1] + (parts[2] ?? "").padEnd(9, "0"));
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

export function releasedSpace(selection: ReadonlySet<InstallRow>) {
  const released = new Map<InstallDrive, number>();
  for (const { drive, bytes } of selection) {
    if (!drive || !bytes) continue;
    const sum = (released.get(drive) ?? 0) + bytes;
    released.set(drive, sum <= drive.total - drive.free ? sum : NaN);
  }
  return released;
}
