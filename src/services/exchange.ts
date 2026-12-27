import { computed, effect } from "nsh";
import { Library } from "xbox-native";
import { libraryRevision, orders, ready, state, type LocalPrice, type Order } from "../core/state";
import { localCurrency } from "../ui/currency";
import { lineTotal, minorDigits, minorUnits, orderNet, orderTotal } from "./money";

type Quote = LocalPrice["rates"][string];
const day = 86_400_000;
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
async function fetchRates(target: string, period: Period, codes: string[], rates: Map<string, Quote>, signal: AbortSignal) {
  const url = "https://api.frankfurter.dev/v2/rates?from=" + iso(period.from) + "&to=" + iso(period.to) +
    "&base=" + target + "&quotes=" + codes.join(",");
  const response = await fetch(url, {
    credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  // One unsupported currency makes the API reject the whole group.
  if (response.status === 422 && codes.length > 1) {
    const mid = Math.floor(codes.length / 2);
    await fetchRates(target, period, codes.slice(0, mid), rates, signal);
    await fetchRates(target, period, codes.slice(mid), rates, signal);
    return;
  }
  if (response.status !== 200) return;
  const body = await response.text();
  if (body.length > 1_000_000) return;
  const data = JSON.parse(body);
  if (!Array.isArray(data)) return;
  for (const row of data) {
    if (row?.base !== target || !codes.includes(row.quote) || !Number.isFinite(row.rate) || row.rate <= 0 ||
        typeof row.date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(row.date)) continue;
    const ms = Date.parse(row.date);
    if (!Number.isFinite(ms) || ms < period.from - 14 * day || ms > period.to || iso(ms) !== row.date) continue;
    rates.set(row.quote + ms, { date: row.date, rate: row.rate });
  }
}

function neededCodes(order: Order, target: string) {
  const codes = new Set<string>();
  function add(code: string | undefined, raw: number | string | undefined) {
    if (code && code !== target && /^[A-Z]{3}$/.test(code) && minorUnits(raw, code)) codes.add(code);
  }
  add(order.currencyCode, orderTotal(order));
  for (const line of order.orderLineItems) add(line.currencyCode || order.currencyCode, lineTotal(line));
  for (const payment of order.payments ?? []) add(payment.currencyCode || order.currencyCode, payment.paymentAmount ?? payment.amount);
  return [...codes];
}

async function historicalPrices(data: readonly Order[], target: string, signal: AbortSignal) {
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
      group.from = Math.min(group.from, ms);
      group.to = Math.max(group.to, ms);
      group.codes.add(code);
      periods.set(year, group);
    }
    return { ms, codes, saved };
  });
  let changed = data.some(order => order.localPrice && order.localPrice.currency !== target);
  if (!periods.size && !changed) return;
  for (const group of periods.values()) {
    const codes = [...group.codes].sort();
    for (let i = 0; i < codes.length && !signal.aborted; i += 16) {
      try { await fetchRates(target, group, codes.slice(i, i + 16), rates, signal); }
      catch { /* Keep available years if one request fails. */ }
    }
  }
  if (signal.aborted) return;
  const prices = data.map((order, i): LocalPrice | null => {
    const request = pending[i];
    if (!request) return null;
    const { ms, codes, saved } = request;
    if (saved && codes.every(code => saved.rates[code])) return saved;
    const quotes = { ...saved?.rates };
    for (const code of codes) {
      if (quotes[code]) continue;
      for (let d = 0; d <= 14; d++) {
        const quote = rates.get(code + (ms - d * day));
        if (!quote) continue;
        quotes[code] = quote;
        changed = true;
        break;
      }
    }
    if (!Object.keys(quotes).length) return null;
    function convert(code: string | undefined, raw: number | string | undefined) {
      if (!code || code === target) return null;
      const minor = minorUnits(raw, code);
      return minor ? convertMinor(minor, code, target, quotes[code]) : null;
    }
    return {
      currency: target, rates: quotes, totalMinor: convert(order.currencyCode, orderTotal(order)),
      lines: order.orderLineItems.map(line => convert(line.currencyCode || order.currencyCode, lineTotal(line))),
    };
  });
  return changed ? prices : undefined;
}

const online = computed(() => ready() && state().settings.online);
const refresh = computed(async ({ signal }) => {
  const revision = libraryRevision();
  if (!revision || !online() || !orders().length) return;
  const target = localCurrency();
  const prices = await historicalPrices(orders(), target, signal);
  if (prices && !signal.aborted) await Library.saveOrderPrices(revision, target, prices);
});
export const ratesLoading = () => refresh.loading();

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
