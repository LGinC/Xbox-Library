import { computed, locale } from "nsh";
import { flags, names } from "../core/recapCurrencies.generated";
import { state } from "../core/state";

const languageCurrencies: Record<string, string> = {
  ar: "SAR", de: "EUR", en: "USD", es: "EUR", fr: "EUR", it: "EUR", ja: "JPY", ko: "KRW",
  pt: "BRL", ru: "RUB", th: "THB", tr: "TRY", vi: "VND", "zh-CN": "CNY", "zh-TW": "TWD",
};

export function currencyForLanguage(lang: string) {
  return languageCurrencies[lang] ?? "CNY";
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
