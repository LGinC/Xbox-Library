import { sortedStreamRegions, type StreamRegion } from "./streaming.ts";

type Measure = (regions: { name: string; baseUri: string }[],
  progress: (regions: { name: string; latency?: number | null }[]) => void,
  signal: AbortSignal) => Promise<{ name: string; latency?: number | null }[]>;

export function createStreamProbe(measure: Measure, publish: (regions: StreamRegion[]) => void) {
  let active: AbortController | undefined;
  function stop() {
    active?.abort();
    active = undefined;
  }
  async function start(regions: StreamRegion[]) {
    stop();
    const run = active = new AbortController();
    const rows: StreamRegion[] = regions.map(({ name, baseUri }) => ({ name, baseUri }));
    const endpoints = rows.flatMap(row => row.baseUri ? [{ name: row.name, baseUri: row.baseUri }] : []);
    const update = (results: { name: string; latency?: number | null }[]) => {
      if (active !== run || run.signal.aborted) return;
      for (const result of results) {
        const row = rows.find(row => row.name === result.name);
        if (row) row.latency = result.latency ?? null;
      }
      publish(sortedStreamRegions(rows.map(row => ({ ...row }))));
    };
    update([]);
    try {
      update(endpoints.length ? await measure(endpoints, update, run.signal) : []);
    } catch {
      update(rows.filter(row => row.latency === undefined).map(row => ({ name: row.name, latency: null })));
    } finally {
      if (active === run) active = undefined;
      run.abort();
    }
  }
  return { start, stop };
}

export function createStreamSampler(send: (script: string) => Promise<boolean>) {
  let sequence = 0;
  const pending = new Map<number, (latency: number | null) => void>();
  function stop() {
    for (const finish of pending.values()) finish(null);
    return send("window.__xboxLibraryCancelSamples?.();true").then(() => {}, () => {});
  }
  function sample(origin: string, signal: AbortSignal): Promise<number | null> {
    if (signal.aborted || pending.size >= 4) return Promise.resolve(null);
    return new Promise(resolve => {
      const id = ++sequence;
      const abort = () => finish(null);
      const timeout = setTimeout(abort, 4500);
      const finish = (latency: number | null) => {
        if (!pending.delete(id)) return;
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        resolve(latency);
      };
      pending.set(id, finish);
      signal.addEventListener("abort", abort, { once: true });
      void send(`(() => { if (!window.__xboxLibrarySample) return false; void window.__xboxLibrarySample(${id},${JSON.stringify(origin)}); return true; })()`)
        .then(sent => { if (!sent) finish(null); }).catch(() => finish(null));
    });
  }
  function handle(raw: string): boolean {
    if (raw.length > 256) return false;
    let data;
    try { data = JSON.parse(raw); } catch { return false; }
    if (!data || data.channel !== "xbox-library-sample" || !Number.isSafeInteger(data.id) ||
        !(data.latency === null || typeof data.latency === "number" && Number.isFinite(data.latency) && data.latency >= 0 && data.latency <= 30000)) return false;
    pending.get(data.id)?.(data.latency);
    return true;
  }
  return { sample, handle, stop };
}
