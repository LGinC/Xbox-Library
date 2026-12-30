import { locale } from "nsh";
import { t } from "nsh/i18n";
import type { ItemDiscount, ReceiptAmount } from "xbox-native";
import { fmtPct, nf } from "../core/i18n.js";

const currencyDigits = new Map<string, number>();
export function minorDigits(currency: string) {
  let digits = currencyDigits.get(currency);
  if (digits == null) {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    currencyDigits.set(currency, digits);
  }
  return digits;
}

export function parseMinor(amount: string, currency: string) {
  if (!/^\d+([.,]\d+)?$/.test(amount)) return;
  const digits = minorDigits(currency);
  const [whole, fraction = ""] = amount.split(/[.,]/);
  if (fraction.length > digits) return;
  const value = Number(whole + fraction.padEnd(digits, "0"));
  return Number.isSafeInteger(value) ? value : undefined;
}

export function formatMinor(minor: number | null | undefined, currency: string) {
  if (minor == null) return "—";
  const digits = minorDigits(currency);
  return nf(minor / 10 ** digits, digits);
}

export function formatMoney(value: number, currency: string, currencyDisplay: "code" | "symbol" = "symbol") {
  return new Intl.NumberFormat(locale(), { style: "currency", currency, currencyDisplay }).format(value);
}

export function minorMoney(minor: number, currency: string, display: "code" | "symbol" = "symbol") {
  return formatMoney(minor / 10 ** minorDigits(currency), currency, display);
}

export function estimatedMoney(minor: number, currency: string) {
  return "≈ " + minorMoney(minor, currency, "code");
}

export function originalPrice(price: ItemDiscount, display: "code" | "symbol" = "symbol", showRate = true) {
  const { currency, quantity, originalMinor, rate } = price;
  return t("orders.originalPrice") + "  " + minorMoney(originalMinor / quantity, currency, display) +
    (quantity > 1 ? " × " + nf(quantity) : "") + (showRate && rate ? "  (" + fmtPct(-rate) + ")" : "");
}

export function receiptAmounts(parts: ReceiptAmount[]) {
  return parts.map(({ label, currency, minor }) => {
    const prefix = label === "total" || label === "refund" || label === "unitPrice" ? t(`orders.${label}`) + "  " : "";
    return prefix + minorMoney(minor, currency, "code");
  }).join("  ·  ");
}
