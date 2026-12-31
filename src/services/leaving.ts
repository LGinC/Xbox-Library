import { Catalog } from "xbox-native";

// The announced day is a UTC calendar date, but its countdown ends in local time.
function departureDeadline(day: number) {
  const date = new Date(day);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 23, 59, 59, 999).getTime();
}

export function leavingCatalog(token: number, force: boolean) {
  return Catalog.leaving(token, force, days => days.map(departureDeadline));
}

export function cachedLeaving() {
  return Catalog.cachedLeaving(days => days.map(departureDeadline));
}

export function leavingRemaining(day: number, now = Date.now()) {
  const ms = departureDeadline(day) - now;
  if (ms <= 0) return { kind: "expired" as const, value: 0 };
  if (ms >= 86400000) return { kind: "days" as const, value: Math.floor(ms / 86400000) };
  return { kind: "hours" as const, value: Math.max(1, Math.floor(ms / 3600000)) };
}
