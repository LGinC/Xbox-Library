import { computed, effect, lifecycle, linkedSignal, wakeCount } from "nsh";
import { catalogRequest } from "./products";

export function catalogResource<T extends { checkedAt: number; expiresAt: number }>(enabled: () => boolean,
  load: (token: number, force: boolean) => Promise<T>) {
  let controller: AbortController | undefined;
  let force = false;
  const catalog = computed(async () => {
    const bypass = force;
    force = false;
    controller?.abort();
    controller = new AbortController();
    return enabled() ? catalogRequest(controller.signal, token => load(token, bypass)) : undefined;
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
    const timer = setTimeout(() => catalog.refetch(), data.checkedAt > time ? 0 : Math.max(0, data.expiresAt - time));
    return () => clearTimeout(timer);
  });
  return { catalog, now, refresh: () => { force = true; catalog.refetch(); } };
}
