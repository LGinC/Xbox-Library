import { locale } from "nsh";
import { t } from "nsh/i18n";
import type { Game, Order } from "../core/state";

type Item = Order["orderLineItems"][number];

export function amount(value: number | string | undefined) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) < Number.MAX_SAFE_INTEGER / 100 ? parsed : null;
}

export const lineAmount = (item: Item) => amount(item.paidAmount ?? item.totalAmount ?? item.totalPrice ?? item.amount);

export function purchaseForGame(game: Game, orders: readonly Order[]) {
  if (!game.productId || (game.baseProductIds?.length ?? 0) > 1) return null;
  const product = game.productId.toUpperCase();
  const lines = orders.flatMap(order => order.orderLineItems
    .filter(line => line.productId === product).map(line => ({ order, line })));
  const owned = game.skuIds?.map(sku => sku.toUpperCase()) ?? [];
  if (!owned.length && new Set(lines.map(({ line }) => line.skuId)).size !== 1) return null;
  const matching = lines.filter(({ order, line }) =>
    (order.orderState === "Purchased" || order.orderState === "Charged") &&
    (line.billingState === "Charged" || line.billingState === "Purchased") &&
    (!owned.length || !!line.skuId && owned.includes(line.skuId)));
  if (!matching.length || matching.length > 1 && matching.some(({ order }) => order.orderDate == null)) return null;
  matching.sort((a, b) => (b.order.orderDate ?? 0) - (a.order.orderDate ?? 0));
  if (matching.length > 1 && matching[0].order.orderDate === matching[1].order.orderDate) return null;
  const { order, line } = matching[0];
  if (line.quantity != null && line.quantity !== 1) return null;
  if ([line.refundAmount, order.refundAmount, order.totalRefundAmount].some(value => value != null && amount(value) !== 0)) return null;
  const currency = line.currencyCode || order.currencyCode;
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) return null;
  const payments = line.payments ?? (line.currencyCode ? [] : order.payments) ?? [];
  if (payments.some(payment => payment.currencyCode && payment.currencyCode !== currency ||
    payment.refundAmount != null && amount(payment.refundAmount) !== 0)) return null;
  if ((order.payments ?? []).some(payment => payment.refundAmount != null && amount(payment.refundAmount) !== 0)) return null;
  const paid = lineAmount(line);
  if (paid == null || paid < 0) return null;
  return { paid, discount: Math.abs(amount(line.discountAmount) ?? 0), currency, orderDate: order.orderDate };
}

type SpendingBucket = { year: number; month: number; currency: string; minor: number; discountMinor: number | null };
export type SpendingSummary = {
  buckets: SpendingBucket[];
  games: { game: Game; year: number | null; month: number | null; currency: string; minor: number; digits: number }[];
  skipped: number;
};

function currencyCode(value?: string) {
  return value && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : undefined;
}

const currencyDigits = new Map<string, number>();
export function minorDigits(currency: string) {
  let digits = currencyDigits.get(currency);
  if (digits == null) {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    currencyDigits.set(currency, digits);
  }
  return digits;
}

function minorUnits(value: number | string | undefined, currency: string) {
  if (value == null || amount(value) == null) return null;
  const match = String(value).trim().match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? "";
  let digits = ((match[2] ?? "0") + fraction).replace(/^0+/, "") || "0";
  const shift = minorDigits(currency) + Number(match[5] ?? 0) - fraction.length;
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > 320) return null;
  if (shift >= 0) {
    if (digits.length + shift > 16 && digits !== "0") return null;
    digits += "0".repeat(shift);
  } else {
    const cut = digits.length + shift;
    const round = cut >= 0 && Number(digits[cut] ?? "0") >= 5;
    digits = cut > 0 ? digits.slice(0, cut) : "0";
    const rounded = Number(digits) + Number(round);
    if (!Number.isSafeInteger(rounded)) return null;
    return match[1] === "-" ? -rounded : rounded;
  }
  const result = Number(digits);
  if (!Number.isSafeInteger(result)) return null;
  return match[1] === "-" ? -result : result;
}

function lineNet(line: Item, fallback?: string) {
  const currency = currencyCode(line.currencyCode || fallback);
  if (!currency || !["Purchased", "Charged", "Refunded"].includes(line.billingState ?? "")) return null;
  const payments = line.payments ?? [];
  if (payments.some(payment => payment.currencyCode && currencyCode(payment.currencyCode) !== currency)) return null;
  const paid = minorUnits(line.paidAmount ?? line.totalAmount ?? line.totalPrice ?? line.amount, currency);
  const refundRaw = line.refundAmount ?? (payments.some(payment => payment.refundAmount != null)
    ? payments.reduce<number>((sum, payment) => sum + Math.abs(amount(payment.refundAmount) ?? 0), 0) : undefined);
  const refund = refundRaw == null ? 0 : minorUnits(refundRaw, currency);
  if (paid == null || paid < 0 || refund == null || line.billingState === "Refunded" && refundRaw == null) return null;
  const discount = minorUnits(line.discountAmount, currency);
  return { currency, minor: paid - Math.abs(refund), discountMinor: refund ? null : discount == null ? null : Math.abs(discount) };
}

function orderNet(order: Order) {
  const currency = currencyCode(order.currencyCode);
  const codes = new Set([
    currency,
    ...order.orderLineItems.map(line => currencyCode(line.currencyCode)),
    ...(order.payments ?? []).map(payment => currencyCode(payment.currencyCode)),
    ...order.orderLineItems.flatMap(line => (line.payments ?? []).map(payment => currencyCode(payment.currencyCode))),
  ].filter(Boolean));
  const raw = order.totalAmount ?? order.totalPrice ?? order.paidAmount ?? order.amount;
  if (currency && codes.size === 1 && raw != null) {
    const paid = minorUnits(raw, currency);
    const lineRefunds = order.orderLineItems.flatMap(line => line.refundAmount != null ? [line.refundAmount] :
      (line.payments ?? []).map(payment => payment.refundAmount)).filter(value => value != null);
    const refunds = lineRefunds.length ? lineRefunds : (order.payments ?? []).map(payment => payment.refundAmount).filter(value => value != null);
    const refundRaw = order.totalRefundAmount ?? order.refundAmount;
    const refundParts = refundRaw == null ? refunds : [refundRaw];
    const parsed = refundParts.map(value => minorUnits(value, currency));
    if (paid == null || paid < 0 || parsed.some(value => value == null) ||
      (order.orderState === "Refunded" || order.orderLineItems.some(line => line.billingState === "Refunded")) && !refundParts.length) return null;
    const refund = parsed.reduce<number>((sum, value) => sum + Math.abs(value!), 0);
    if (!Number.isSafeInteger(refund)) return null;
    const discounts = order.orderLineItems.filter(line => line.billingState === "Charged" || line.billingState === "Purchased")
      .map(line => minorUnits(line.discountAmount, currency)).filter(value => value != null);
    return [{ currency, minor: paid - refund,
      discountMinor: refund || !discounts.length ? null : discounts.reduce((sum, value) => sum + Math.abs(value), 0) }];
  }
  if (order.payments?.length) {
    if ((order.totalRefundAmount != null && amount(order.totalRefundAmount) !== 0 ||
      order.refundAmount != null && amount(order.refundAmount) !== 0) &&
      !order.payments.some(payment => payment.refundAmount != null)) return null;
    const entries = order.payments.map(payment => {
      const code = currencyCode(payment.currencyCode || currency);
      if (!code) return null;
      const paid = minorUnits(payment.paymentAmount ?? payment.amount, code);
      const refund = payment.refundAmount == null ? 0 : minorUnits(payment.refundAmount, code);
      if (paid == null || paid < 0 || refund == null || order.orderState === "Refunded" && payment.refundAmount == null) return null;
      return { currency: code, minor: paid - Math.abs(refund), discountMinor: null };
    });
    return entries.every(entry => entry != null) ? entries : null;
  }
  if ((order.totalRefundAmount != null && amount(order.totalRefundAmount) !== 0) ||
      (order.refundAmount != null && amount(order.refundAmount) !== 0)) return null;
  const lines = order.orderLineItems.map(line => lineNet(line, currency));
  return lines.length && lines.every(line => line != null) ? lines : null;
}

export function spendingSummary(orders: readonly Order[], games: readonly Game[]): SpendingSummary {
  const buckets = new Map<string, SpendingBucket>();
  const byProduct = new Map<string, Order[]>();
  let skipped = 0;
  for (const order of orders) {
    if (["Cancelled", "Canceled", "Pending"].includes(order.orderState ?? "")) continue;
    if (games.length) {
      for (const id of new Set(order.orderLineItems.map(item => item.productId))) {
        const list = byProduct.get(id) ?? [];
        list.push(order);
        byProduct.set(id, list);
      }
    }
    const date = order.orderDate == null ? null : new Date(order.orderDate);
    const entries = ["Purchased", "Charged", "Refunded"].includes(order.orderState ?? "") ? orderNet(order) : null;
    if (!date || !Number.isFinite(date.getTime()) || !entries || entries.some(entry => !Number.isSafeInteger(entry.minor))) {
      skipped++;
      continue;
    }
    const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1;
    for (const entry of entries) {
      const key = `${year}-${month}-${entry.currency}`;
      const prior = buckets.get(key);
      const minor = (prior?.minor ?? 0) + entry.minor;
      const discountMinor = prior?.discountMinor == null && entry.discountMinor == null ? null :
        (prior?.discountMinor ?? 0) + (entry.discountMinor ?? 0);
      if (!Number.isSafeInteger(minor) || discountMinor != null && !Number.isSafeInteger(discountMinor)) {
        skipped++;
        continue;
      }
      buckets.set(key, { year, month, currency: entry.currency, minor, discountMinor });
    }
  }
  const products = new Map<string, number>();
  for (const game of games) if (game.productId) {
    const product = game.productId.toUpperCase();
    products.set(product, (products.get(product) ?? 0) + 1);
  }
  const matched = games.flatMap(game => {
    if (!game.productId || game.owned === false || game.subscription && game.owned !== true ||
      products.get(game.productId.toUpperCase()) !== 1) return [];
    const related = byProduct.get(game.productId.toUpperCase());
    if (!related) return [];
    const purchase = purchaseForGame(game, related);
    if (!purchase) return [];
    const uncertain = related.some(order => order.orderLineItems.some(line => line.productId === game.productId!.toUpperCase() &&
      (!game.skuIds?.length || !!line.skuId && game.skuIds.some(sku => sku.toUpperCase() === line.skuId)) &&
      (line.billingState === "Refunded" || order.orderState === "Refunded" ||
        line.refundAmount != null && amount(line.refundAmount) !== 0) &&
      (purchase.orderDate == null || order.orderDate == null || order.orderDate >= purchase.orderDate)));
    if (uncertain) return [];
    const currency = currencyCode(purchase.currency)!;
    const minor = minorUnits(purchase.paid, currency);
    if (minor == null) return [];
    const date = purchase.orderDate == null ? null : new Date(purchase.orderDate);
    const valid = date && Number.isFinite(date.getTime());
    return [{ game, currency, minor, digits: minorDigits(currency),
      year: valid ? date.getUTCFullYear() : null, month: valid ? date.getUTCMonth() + 1 : null }];
  });
  return { buckets: [...buckets.values()].sort((a, b) => b.year - a.year || b.month - a.month || a.currency.localeCompare(b.currency)), games: matched, skipped };
}

export function formatSpending(summary: SpendingSummary, year?: number, month?: number) {
  const totals = new Map<string, number>();
  for (const bucket of summary.buckets) {
    if (year != null && bucket.year !== year || month != null && bucket.month !== month) continue;
    const total = (totals.get(bucket.currency) ?? 0) + bucket.minor;
    if (Number.isSafeInteger(total)) totals.set(bucket.currency, total);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => formatMoney(minor / 10 ** minorDigits(currency), currency, "code")).join(" · ");
}

export function formatMoney(value: number, currency: string, currencyDisplay: "code" | "symbol" = "symbol") {
  return new Intl.NumberFormat(locale(), { style: "currency", currency, currencyDisplay }).format(value);
}

export function receiptAmounts(bill: Order | Item, orderCurrency?: string) {
  const order = "orderLineItems" in bill;
  const currency = bill.currencyCode ?? orderCurrency;
  const total = order ? amount(bill.totalAmount ?? bill.totalPrice ?? bill.paidAmount ?? bill.amount) : lineAmount(bill);
  const refund = amount(order ? bill.totalRefundAmount ?? bill.refundAmount : bill.refundAmount);
  const parts: string[] = [];
  if (currency && total != null) {
    const label = order && bill.orderLineItems.length > 1 ? t("orders.total") + "  " : "";
    parts.push(label + formatMoney(total, currency, "code"));
  }
  // Split payments can use different currencies. Never add them together.
  for (const payment of bill.payments ?? []) {
    const code = payment.currencyCode ?? currency;
    if (!code) continue;
    const paid = amount(payment.paymentAmount ?? payment.amount);
    const returned = amount(payment.refundAmount);
    if ((!currency || total == null) && paid != null) parts.push(formatMoney(paid, code, "code"));
    if ((!currency || !refund) && returned) parts.push(t("orders.refund") + "  " + formatMoney(Math.abs(returned), code, "code"));
  }
  if (!order && currency && !parts.length) {
    const price = amount(bill.unitPrice ?? bill.price);
    if (price != null) parts.push((bill.unitPrice != null ? t("orders.unitPrice") + "  " : "") + formatMoney(price, currency, "code"));
  }
  if (currency && refund) parts.push(t("orders.refund") + "  " + formatMoney(Math.abs(refund), currency, "code"));
  return parts.join("  ·  ");
}
