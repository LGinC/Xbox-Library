import { computed } from "nsh";
import { t } from "nsh/i18n";
import { Markets } from "xbox-native";
import { ready, sameData, state } from "../core/state";
import { currencyInfo } from "../ui/currency";

export const regions = computed(() => new Map(Markets.list().map(item => [item.locale.slice(3), item])));
export const favorites = computed(() => ready() ? state().settings.markets : [], { equals: sameData });
export const primaryMarket = computed(() => favorites()[0] ?? "US");
export const marketNames = computed(() => Object.fromEntries([...regions()].map(([code, { currency }]) => {
  const region = currency === "EUR" ? t(`market.${code as "DE" | "FR" | "ES" | "IT"}`) : currencyInfo(currency).region;
  return [code, [code, region, currency].filter(Boolean).join(" · ")];
})));

export function storeUrl(id: string, market = primaryMarket()) {
  const locale = regions().get(market)!.locale.toLowerCase();
  return `https://www.microsoft.com/${locale}/store/productId/${encodeURIComponent(id)}`;
}
