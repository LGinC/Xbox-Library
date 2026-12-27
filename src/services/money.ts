import { locale } from "nsh";
import { t } from "nsh/i18n";
import { fmtPct, nf } from "../core/i18n.js";
import type { Game, Order } from "../core/state";

type Item = Order["orderLineItems"][number];

export function amount(value: number | string | undefined) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) < Number.MAX_SAFE_INTEGER / 100 ? parsed : null;
}

export const lineTotal = (item: Item) => item.paidAmount ?? item.totalAmount ?? item.totalPrice ?? item.amount;
export const orderTotal = (order: Order) => order.totalAmount ?? order.totalPrice ?? order.paidAmount ?? order.amount;
export const lineAmount = (item: Item) => amount(lineTotal(item));

function purchaseCurrency(order: Order, line: Item) {
  const currency = currencyCode(line.currencyCode || order.currencyCode);
  if (!currency || [line.refundAmount, order.refundAmount, order.totalRefundAmount].some(value => value != null && amount(value) !== 0)) return null;
  const payments = line.payments ?? (line.currencyCode ? [] : order.payments) ?? [];
  if (payments.some(payment => payment.currencyCode && currencyCode(payment.currencyCode) !== currency ||
    payment.refundAmount != null && amount(payment.refundAmount) !== 0)) return null;
  if (order.payments?.some(payment => payment.refundAmount != null && amount(payment.refundAmount) !== 0)) return null;
  return currency;
}

export function purchaseForGame(game: Game, orders: readonly Order[], target?: string) {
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
  const currency = purchaseCurrency(order, line);
  const paid = lineAmount(line);
  if (!currency || paid == null || paid < 0) return null;
  const pricing = itemDiscount(order, line, currency);
  const localMinor = target && order.localPrice?.currency === target ? order.localPrice.lines[order.orderLineItems.indexOf(line)] : null;
  return { paid, localMinor, discount: pricing ? pricing.discountMinor / 10 ** minorDigits(currency) : 0, pricing, currency, orderDate: order.orderDate };
}

type DiscountStats = { discountMinor: number | null; rateSum: number; rateCount: number };

function addDiscount(stats: DiscountStats, discountMinor: number, rateSum: number, count = 1) {
  const saved = (stats.discountMinor ?? 0) + discountMinor;
  if (!Number.isSafeInteger(saved)) return;
  stats.discountMinor = saved;
  stats.rateSum += rateSum;
  stats.rateCount += count;
}

type SpendingBucket = DiscountStats & { year: number; month: number; currency: string; minor: number };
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

export function minorUnits(value: number | string | undefined, currency: string) {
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

export function itemDiscount(order: Order, line: Item, currency = purchaseCurrency(order, line)) {
  const quantity = line.quantity ?? 1;
  if (!currency || !Number.isSafeInteger(quantity) || quantity <= 0 ||
      !["Purchased", "Charged"].includes(order.orderState ?? "") || !["Purchased", "Charged"].includes(line.billingState ?? "")) return null;
  const total = orderTotal(order);
  if (total != null && (amount(total) ?? 0) <= 0) return null;
  const paid = minorUnits(lineTotal(line), currency);
  if (paid == null || paid <= 0) return null;

  // Xbox records retailPrice before discounts and listPrice after discounts, both per unit.
  let charged = paid;
  if (line.isTaxIncluded === false || line.taxType === "TaxesNotIncluded") {
    const beforeTax = minorUnits(line.totalAmountBeforeTax, currency);
    const tax = minorUnits(line.taxAmount, currency);
    const list = minorUnits(line.listPrice, currency);
    charged = beforeTax ?? (tax != null ? paid - tax : list != null ? list * quantity : paid);
    if (charged <= 0 || charged > paid) return null;
  }
  const retail = minorUnits(line.retailPrice, currency);
  const discount = minorUnits(line.discountAmount, currency);
  if (retail == null && discount == null) return null;
  const originalMinor = retail != null ? retail * quantity : charged + Math.abs(discount!);
  if (!Number.isSafeInteger(originalMinor) || originalMinor < charged) return null;
  const discountMinor = originalMinor - charged;
  return { currency, quantity, originalMinor, discountMinor, rate: discountMinor * 100 / originalMinor };
}

export function originalPrice(price: NonNullable<ReturnType<typeof itemDiscount>>, display: "code" | "symbol" = "symbol", showRate = true) {
  const { currency, quantity, originalMinor, rate } = price;
  const unit = originalMinor / quantity / 10 ** minorDigits(currency);
  return t("orders.originalPrice") + "  " + formatMoney(unit, currency, display) +
    (quantity > 1 ? " × " + nf(quantity) : "") + (showRate && rate ? "  (" + fmtPct(-rate) + ")" : "");
}

function lineNet(line: Item, fallback?: string) {
  const currency = currencyCode(line.currencyCode || fallback);
  if (!currency || !["Purchased", "Charged", "Refunded"].includes(line.billingState ?? "")) return null;
  const payments = line.payments ?? [];
  if (payments.some(payment => payment.currencyCode && currencyCode(payment.currencyCode) !== currency)) return null;
  const paid = minorUnits(lineTotal(line), currency);
  const refundRaw = line.refundAmount ?? (payments.some(payment => payment.refundAmount != null)
    ? payments.reduce<number>((sum, payment) => sum + Math.abs(amount(payment.refundAmount) ?? 0), 0) : undefined);
  const refund = refundRaw == null ? 0 : minorUnits(refundRaw, currency);
  if (paid == null || paid < 0 || refund == null || line.billingState === "Refunded" && refundRaw == null) return null;
  return { currency, minor: paid - Math.abs(refund) };
}

export function orderNet(order: Order) {
  const currency = currencyCode(order.currencyCode);
  const codes = new Set([
    currency,
    ...order.orderLineItems.map(line => currencyCode(line.currencyCode)),
    ...(order.payments ?? []).map(payment => currencyCode(payment.currencyCode)),
    ...order.orderLineItems.flatMap(line => (line.payments ?? []).map(payment => currencyCode(payment.currencyCode))),
  ].filter(Boolean));
  const raw = orderTotal(order);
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
    return [{ currency, minor: paid - refund }];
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
      return { currency: code, minor: paid - Math.abs(refund) };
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
    const paid = new Map<string, SpendingBucket>();
    for (const entry of entries) {
      const key = `${year}-${month}-${entry.currency}`;
      const bucket = buckets.get(key) ?? {
        year, month, currency: entry.currency, minor: 0, discountMinor: null, rateSum: 0, rateCount: 0,
      };
      if (!Number.isSafeInteger(bucket.minor + entry.minor)) {
        skipped++;
        continue;
      }
      bucket.minor += entry.minor;
      buckets.set(key, bucket);
      if (entry.minor > 0) paid.set(entry.currency, bucket);
    }
    // Count a SKU once even when its order was split across several payments.
    for (const line of order.orderLineItems) {
      const price = itemDiscount(order, line);
      if (!price) continue;
      const bucket = paid.get(price.currency);
      if (bucket) addDiscount(bucket, price.discountMinor, price.rate);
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

export type SpendingTotal = ReturnType<typeof spendingTotals>[number];

export function spendingTotals(summary: SpendingSummary, year?: number, month?: number) {
  const totals = new Map<string, DiscountStats & { currency: string; minor: number | null; unplayedMinor: number | null }>();
  const during = (item: { year: number | null; month: number | null }) =>
    (year == null || item.year === year) && (month == null || item.month === month);
  function add(currency: string, field: "minor" | "unplayedMinor", value: number) {
    const row = totals.get(currency) ?? { currency, minor: null, discountMinor: null, unplayedMinor: null, rateSum: 0, rateCount: 0 };
    const total = (row[field] ?? 0) + value;
    if (Number.isSafeInteger(total)) {
      row[field] = total;
      totals.set(currency, row);
      return row;
    }
  }
  for (const bucket of summary.buckets) {
    if (!during(bucket)) continue;
    const row = add(bucket.currency, "minor", bucket.minor);
    if (row && bucket.discountMinor != null) addDiscount(row, bucket.discountMinor, bucket.rateSum, bucket.rateCount);
  }
  for (const item of summary.games) {
    if (!item.game.played && during(item)) add(item.currency, "unplayedMinor", item.minor);
  }
  return [...totals.values()].map(({ rateSum, rateCount, ...row }) => ({
    ...row, averageDiscount: rateCount ? rateSum / rateCount : null,
  })).sort((a, b) => a.currency.localeCompare(b.currency));
}

export function formatMinor(minor: number | null, currency: string) {
  if (minor == null) return "—";
  const digits = minorDigits(currency);
  return nf(minor / 10 ** digits, digits);
}

export function formatMoney(value: number, currency: string, currencyDisplay: "code" | "symbol" = "symbol") {
  return new Intl.NumberFormat(locale(), { style: "currency", currency, currencyDisplay }).format(value);
}

export function estimatedMoney(minor: number, currency: string) {
  return "≈ " + formatMoney(minor / 10 ** minorDigits(currency), currency, "code");
}

export function receiptAmounts(bill: Order | Item, orderCurrency?: string) {
  const order = "orderLineItems" in bill;
  const currency = bill.currencyCode ?? orderCurrency;
  const total = order ? amount(orderTotal(bill)) : lineAmount(bill);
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
