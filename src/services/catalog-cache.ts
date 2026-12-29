import { computed, effect, lifecycle, linkedSignal, Storage, wakeCount } from "nsh";

const keys = {
  arrivals: "gamepass.arrivals.US.en-US.v1",
  leaving: "gamepass.leaving.US.en-US.v1",
};
let generation = 0;

export function catalogExpiry(checkedAt: number, dates: (number | undefined)[]) {
  return dates.reduce<number>((expiry, date) => date != null && date > checkedAt ? Math.min(expiry, date) : expiry,
    checkedAt + 5 * 86400000);
}

export function cacheStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 10000 && value.every(item => typeof item === "string" && item.length <= 500);
}

export async function cachedCatalog<T extends { checkedAt: number }>(name: keyof typeof keys,
  signal: AbortSignal | undefined, force: boolean, valid: (data: T) => boolean, expires: (data: T) => number, load: () => Promise<T>): Promise<T> {
  const version = generation;
  if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
  if (!force) {
    try {
      const raw = await Storage.getItem(keys[name]);
      if (raw && raw.length <= 1_000_000) {
        const data = JSON.parse(raw) as T;
        const now = Date.now();
        if (!signal?.aborted && version === generation && valid(data) && Number.isSafeInteger(data.checkedAt) &&
            data.checkedAt >= 0 && data.checkedAt <= now && expires(data) > now) return data;
      }
    } catch { /* Invalid or inaccessible cache is fetched again. */ }
  }
  if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
  const data = await load();
  if (signal?.aborted) throw new Error("Game Pass catalog cancelled");
  try {
    if (version === generation && valid(data)) {
      const raw = JSON.stringify(data);
      if (raw.length <= 1_000_000) await Storage.setItem(keys[name], raw);
    }
  } catch { /* A storage failure must not discard a successful response. */ }
  return data;
}

export async function clearCatalogCache() {
  generation++;
  await Promise.all(Object.values(keys).map(key => Storage.removeItem(key)));
}

export async function catalogCacheSize() {
  const values = await Promise.all(Object.values(keys).map(key => Storage.getItem(key)));
  return values.reduce((size, value) => size + new TextEncoder().encode(value ?? "").length, 0);
}

export function catalogResource<T extends { checkedAt: number }>(enabled: () => boolean,
  load: (signal?: AbortSignal, force?: boolean) => Promise<T>, expires: (data: T) => number) {
  let controller: AbortController | undefined;
  let force = false;
  const catalog = computed(async () => {
    const bypass = force;
    force = false;
    controller?.abort();
    controller = new AbortController();
    return enabled() ? load(controller.signal, bypass) : undefined;
  });
  const now = linkedSignal(() => {
    lifecycle();
    wakeCount();
    return Date.now();
  });
  effect(() => {
    if (!enabled()) { controller?.abort(); return; }
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => { clearInterval(timer); controller?.abort(); };
  });
  let lastWake: number | undefined, wasBackground = false;
  effect(() => {
    now();
    const background = lifecycle() === "background", wake = wakeCount();
    const resumed = !background && (wasBackground || (lastWake != null && lastWake !== wake));
    wasBackground = background;
    lastWake = wake;
    if (!enabled() || background || catalog.loading()) return;
    if (catalog.error()) {
      if (!resumed) return;
      const timer = setTimeout(() => catalog.refetch(), 0);
      return () => clearTimeout(timer);
    }
    const data = catalog();
    if (!data) return;
    const time = Date.now();
    const timer = setTimeout(() => catalog.refetch(), data.checkedAt > time ? 0 : Math.max(0, expires(data) - time));
    return () => clearTimeout(timer);
  });
  return { catalog, now, refresh: () => { force = true; catalog.refetch(); } };
}
