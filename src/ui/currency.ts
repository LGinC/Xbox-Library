import { computed, locale } from "nsh";
import { Library } from "xbox-native";
import { flags, names } from "../core/recapCurrencies.generated";
import { state } from "../core/state";

export function currencyForLanguage(lang: string) {
  return Library.currencyForLanguage(lang);
}

export const localCurrency = computed(() => {
  const data = state();
  const currency = data?.settings?.localCurrency;
  return currency && currency !== "auto" ? currency : currencyForLanguage(data?.lang ?? "");
});

export function currencyInfo(code: string) {
  const [region, unit] = (names[locale()] ?? names.en)[code] ?? ["", ""];
  return { code, flag: flags[code], region, unit };
}
