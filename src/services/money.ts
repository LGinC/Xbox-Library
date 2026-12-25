import { locale } from "nsh";
import { t } from "nsh/i18n";
import type { Order } from "../core/state";

type Item = Order["orderLineItems"][number];

export function amount(value: number | string | undefined) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) < Number.MAX_SAFE_INTEGER / 100 ? parsed : null;
}

export const lineAmount = (item: Item) => amount(item.paidAmount ?? item.totalAmount ?? item.totalPrice ?? item.amount);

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
