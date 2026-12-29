import { computed, effect } from "nsh";
import { Library } from "xbox-native";
import { libraryRevision, orders, ready, state, type LocalPrice, type Order } from "../core/state";
import { localCurrency } from "../ui/currency";
import { lineTotal, minorDigits, minorUnits, orderNet, orderTotal } from "./money";

type Quote = LocalPrice["rates"][string];
const day = 86_400_000;
const rateWindowDays = 14;
const retryDelays = [600, 1500];
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const eligible = (order: Order) => ["Purchased", "Charged", "Refunded"].includes(order.orderState ?? "");

// Frankfurter quotes foreign units per one local unit. Divide once, rounding half up in local minor units.
export function convertMinor(minor: number, source: string, target: string, quote?: Quote) {
  if (!Number.isSafeInteger(minor)) return null;
  if (source === target || !minor) return minor;
  if (!quote || !Number.isFinite(quote.rate) || quote.rate <= 0) return null;
  const [mantissa, exponent = "0"] = String(quote.rate).split("e");
  const decimals = mantissa.split(".")[1]?.length ?? 0;
  const scale = minorDigits(target) - minorDigits(source) + decimals - Number(exponent);
  const numerator = BigInt(Math.abs(minor)) * 10n ** BigInt(Math.max(0, scale));
  const divisor = BigInt(mantissa.replace(".", "")) * 10n ** BigInt(Math.max(0, -scale));
  const value = Number((numerator + divisor / 2n) / divisor);
  return Number.isSafeInteger(value) ? Math.sign(minor) * value : null;
}

type Period = { from: number; to: number; codes: Set<string> };
type Outcome = "ok" | "unavailable" | "failed";

async function fetchRates(target: string, period: Period, codes: string[], rates: Map<string, Quote>, abort: AbortSignal): Promise<Outcome> {
  const url = "https://api.frankfurter.dev/v2/rates?from=" + iso(period.from) + "&to=" + iso(period.to) +
    "&base=" + target + "&quotes=" + codes.join(",");
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "omit", redirect: "error", signal: AbortSignal.any([abort, AbortSignal.timeout(12000)]),
    });
  } catch {
    return abort.aborted ? "unavailable" : "failed";
  }
  // One unsupported currency makes the API reject the whole group.
  if (response.status === 422 && codes.length > 1) {
    const mid = Math.floor(codes.length / 2);
    const left = await fetchRates(target, period, codes.slice(0, mid), rates, abort);
    const right = await fetchRates(target, period, codes.slice(mid), rates, abort);
    if (left === "failed" || right === "failed") return "failed";
    return left === "ok" && right === "ok" ? "ok" : "unavailable";
  }
  if (response.status !== 200) return response.status === 429 || response.status >= 500 ? "failed" : "unavailable";
  let data: unknown;
  try {
    const body = await response.text();
    if (body.length > 1_000_000) return "unavailable";
    data = JSON.parse(body);
  } catch {
    return abort.aborted ? "unavailable" : "failed";
  }
  if (!Array.isArray(data)) return "unavailable";
  for (const row of data) {
    if (row?.base !== target || !codes.includes(row.quote) || !Number.isFinite(row.rate) || row.rate <= 0 ||
        typeof row.date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(row.date)) continue;
    const ms = Date.parse(row.date);
    if (!Number.isFinite(ms) || ms < period.from || ms > period.to || iso(ms) !== row.date) continue;
    rates.set(row.quote + ms, { date: row.date, rate: row.rate });
  }
  return "ok";
}

function wait(ms: number, abort: AbortSignal) {
  return new Promise<void>(resolve => {
    if (abort.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      abort.removeEventListener("abort", done);
      resolve();
    }
    abort.addEventListener("abort", done, { once: true });
  });
}

async function fetchRatesWithRetry(target: string, period: Period, codes: string[], rates: Map<string, Quote>, abort: AbortSignal): Promise<Outcome> {
  for (let attempt = 0; ; attempt++) {
    const outcome = await fetchRates(target, period, codes, rates, abort);
    if (outcome !== "failed" || abort.aborted || attempt >= retryDelays.length) return outcome;
    await wait(retryDelays[attempt], abort);
    if (abort.aborted) return "unavailable";
  }
}

function neededCodes(order: Order, target: string) {
  const codes = new Set<string>();
  function add(rawCode: string | undefined, raw: number | string | undefined) {
    const code = rawCode?.toUpperCase();
    if (code && code !== target && /^[A-Z]{3}$/.test(code) && minorUnits(raw, code)) codes.add(code);
  }
  add(order.currencyCode, orderTotal(order));
  for (const line of order.orderLineItems) add(line.currencyCode || order.currencyCode, lineTotal(line));
  for (const payment of order.payments ?? []) add(payment.currencyCode || order.currencyCode, payment.paymentAmount ?? payment.amount);
  return [...codes];
}

// Closest rate within the window, preferring the same day, then earlier days on ties.
function quoteFor(code: string, ms: number, rates: Map<string, Quote>) {
  for (let d = 0; d <= rateWindowDays; d++) {
    const earlier = rates.get(code + (ms - d * day));
    if (earlier) return earlier;
    if (d) {
      const later = rates.get(code + (ms + d * day));
      if (later) return later;
    }
  }
}

async function historicalPrices(data: readonly Order[], target: string, abort: AbortSignal) {
  const periods = new Map<number, Period>();
  const rates = new Map<string, Quote>();
  const pending = data.map(order => {
    if (!eligible(order) || order.orderDate == null) return;
    const ms = Math.floor(order.orderDate / day) * day;
    const year = new Date(ms).getUTCFullYear();
    if (!Number.isFinite(year) || year < 1 || ms > Date.now()) return;
    const codes = neededCodes(order, target);
    const saved = order.localPrice?.currency === target ? order.localPrice : undefined;
    for (const code of codes) {
      if (saved?.rates[code]) continue;
      const group = periods.get(year) ?? { from: ms, to: ms, codes: new Set<string>() };
      group.from = Math.min(group.from, ms - rateWindowDays * day);
      group.to = Math.max(group.to, ms + rateWindowDays * day);
      group.codes.add(code);
      periods.set(year, group);
    }
    return { ms, codes, saved };
  });
  const stale = data.some(order => order.localPrice && order.localPrice.currency !== target);
  if (!periods.size && !stale) return;
  let failed = false;
  for (const group of periods.values()) {
    const codes = [...group.codes].sort();
    for (let i = 0; i < codes.length && !abort.aborted; i += 16) {
      const outcome = await fetchRatesWithRetry(target, group, codes.slice(i, i + 16), rates, abort);
      if (outcome === "failed") failed = true;
    }
  }
  if (abort.aborted) return;
  let changed = stale;
  const prices = data.map((order, i): LocalPrice | null => {
    const request = pending[i];
    if (!request) return null;
    const { ms, codes, saved } = request;
    if (saved && codes.every(code => saved.rates[code])) return saved;
    const quotes = { ...saved?.rates };
    for (const code of codes) {
      if (quotes[code]) continue;
      const quote = quoteFor(code, ms, rates);
      if (!quote) continue;
      quotes[code] = quote;
      changed = true;
    }
    if (!Object.keys(quotes).length) return null;
    function convert(code: string | undefined, raw: number | string | undefined) {
      const normalized = code?.toUpperCase();
      if (!normalized || normalized === target) return null;
      const minor = minorUnits(raw, normalized);
      return minor ? convertMinor(minor, normalized, target, quotes[normalized]) : null;
    }
    return {
      currency: target, rates: quotes, totalMinor: convert(order.currencyCode, orderTotal(order)),
      lines: order.orderLineItems.map(line => convert(line.currencyCode || order.currencyCode, lineTotal(line))),
    };
  });
  return { prices, changed, failed };
}

// Whether an amount in this currency would be converted to the local currency at all.
export function needsEstimate(order: Order, code: string | undefined, raw: number | string | undefined, target: string) {
  if (!eligible(order) || order.orderDate == null) return false;
  const ms = Math.floor(order.orderDate / day) * day;
  if (!Number.isFinite(ms) || ms > Date.now()) return false;
  const normalized = code?.toUpperCase();
  return !!normalized && normalized !== target.toUpperCase() && /^[A-Z]{3}$/.test(normalized) && !!minorUnits(raw, normalized);
}

const online = computed(() => ready() && state().settings.online);
const refresh = computed(async ({ signal: abort }) => {
  const revision = libraryRevision();
  if (!revision || !online() || !orders().length) return "ok";
  const target = localCurrency();
  const result = await historicalPrices(orders(), target, abort);
  if (!result || abort.aborted) return "ok";
  if (result.changed) await Library.saveOrderPrices(revision, target, result.prices);
  return result.failed ? "failed" : "ok";
});
export const ratesLoading = () => refresh.loading();
export const ratesFailed = computed(() => refresh() === "failed");
export const retryRates = () => refresh.refetch();

export function watchOrderPrices(onError: (error: unknown) => void) {
  effect(() => {
    refresh();
    const error = refresh.error();
    if (error) queueMicrotask(() => onError(error));
  });
}

export function localSpending(data: readonly Order[], target: string) {
  return data.flatMap(order => {
    if (!eligible(order) || order.orderDate == null) return [];
    const year = new Date(order.orderDate).getUTCFullYear();
    const entries = orderNet(order);
    if (!Number.isFinite(year) || !entries) return [];
    const price = order.localPrice?.currency === target ? order.localPrice : null;
    const parts = entries.map(({ minor, currency }) => ({
      currency, minor: convertMinor(minor, currency, target, price?.rates[currency]),
    }));
    return [{ year, parts }];
  });
}

export function localTotals(data: ReturnType<typeof localSpending>, year?: number) {
  const amounts = new Map<string, number>();
  const incomplete = new Set<string>();
  let total: number | null = null, missing = 0;
  for (const order of data) {
    if (year != null && order.year !== year) continue;
    const next = new Map<string, number>();
    let sum: number = total ?? 0;
    const complete = order.parts.every(({ currency, minor }) => {
      if (minor == null) return false;
      sum += minor;
      const amount = (next.get(currency) ?? amounts.get(currency) ?? 0) + minor;
      next.set(currency, amount);
      return Number.isSafeInteger(sum) && Number.isSafeInteger(amount);
    });
    if (!complete) {
      missing++;
      for (const part of order.parts) incomplete.add(part.currency);
      continue;
    }
    total = sum;
    for (const [currency, value] of next) amounts.set(currency, value);
  }
  // A subtotal must not be shown as the equivalent of a complete original-currency row.
  for (const currency of incomplete) amounts.delete(currency);
  return { total, amounts, missing };
}
