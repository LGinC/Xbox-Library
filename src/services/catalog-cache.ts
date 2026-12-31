import { computed, effect, lifecycle, linkedSignal, signal, wakeCount } from "nsh";
import { catalogRequest } from "./products";

export function catalogResource<T extends { checkedAt: number; expiresAt: number; partial?: boolean }>(enabled: () => boolean,
  load: (token: number, force: boolean) => Promise<T>, cached?: () => Promise<T | null | undefined>) {
  let controller: AbortController | undefined;
  let force = false;
  let previous: T | undefined;
  const incomplete = signal(false);
  const now = linkedSignal(() => {
    lifecycle();
    wakeCount();
    return Date.now();
  });
  const catalog = computed(async () => {
    const online = enabled();
    const bypass = force;
    force = false;
    controller?.abort();
    controller = new AbortController();
    const request = controller;
    try {
      if (online && cached && !previous) {
        previous = (await cached()) ?? undefined;
        if (request.signal.aborted) return;
      }
      const result = online ? await catalogRequest(request.signal, token => load(token, bypass)) : await cached?.();
      if (request.signal.aborted) return;
      if (!online) return result ?? undefined;
      if (cached && result?.partial && previous && !previous.partial) {
        incomplete.set(true);
        return previous;
      }
      incomplete.set(false);
      previous = result ?? undefined;
      return previous;
    } finally {
      if (!request.signal.aborted) now.set(Date.now());
    }
  });
  const data = () => catalog() ?? (enabled() ? previous : undefined);
  effect(() => {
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
    if (incomplete()) return;
    const data = catalog();
    if (!data) return;
    const time = Date.now();
    const timer = setTimeout(() => { now.set(Date.now()); catalog.refetch(); },
      data.checkedAt > time ? 0 : Math.max(0, data.expiresAt - time));
    return () => clearTimeout(timer);
  });
  return { catalog, data, incomplete, now, refresh: () => { if (enabled()) { force = true; catalog.refetch(); } } };
}
