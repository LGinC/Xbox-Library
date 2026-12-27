import { computed, Image, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { fmtPct } from "../core/i18n.js";
import { orders, type Game } from "../core/state";
import { ratesLoading } from "../services/exchange";
import { estimatedMoney, formatMoney, originalPrice, purchaseForGame } from "../services/money";
import { Caption } from "../ui/controls";
import { currencyInfo, localCurrency } from "../ui/currency";

export function Purchase(p: { game: Game }) {
  const purchase = computed(() => {
    const item = purchaseForGame(p.game, orders(), localCurrency());
    if (!item) return;
    const { paid, currency, discount, pricing } = item;
    const notes = [];
    if (pricing && discount) {
      notes.push(originalPrice(pricing, "symbol", false), t("details.discount") + "  " + formatMoney(discount, currency));
    }
    const minutes = p.game.minutes ?? 0;
    if (minutes > 0) notes.push(t("spending.perHour", { amount: formatMoney(paid * 60 / minutes, currency, "code") }));
    return { ...item, notes, label: t("details.purchasePrice") + "  " + formatMoney(paid, currency) };
  });
  const local = computed(() => currencyInfo(localCurrency()));
  const localPrice = computed(() => {
    const item = purchase(), code = localCurrency();
    if (!item || item.currency === code) return code;
    if (!item.paid) return formatMoney(0, code, "code");
    if (item.localMinor != null) return estimatedMoney(item.localMinor, code);
    return code + " · " + t(ratesLoading() ? "spending.localLoading" : "details.rateUnavailable");
  });
  return purchase() && <View testID="details-purchase" class="rounded-lg bg-muted p-3 gap-2">
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <View class="shrink flex-row flex-wrap items-center gap-2">
        <Text class="shrink text-base font-semibold text-foreground">{purchase()!.label}</Text>
        {purchase()!.pricing && (purchase()!.discount ?
          <View class="rounded bg-selected px-2 py-0.5">
            <Text class="text-sm font-bold text-primary">{fmtPct(-purchase()!.pricing!.rate)}</Text>
          </View> : <Caption text={t("details.fullPrice")} />)}
      </View>
      <View class="shrink flex-row flex-wrap items-center gap-2">
        {local().flag && <Image src={local().flag!} class="w-6 h-[18px] rounded-sm" />}
        {!!local().unit && <Caption text={local().unit} />}
        <Text class={purchase()!.localMinor != null ? "shrink text-base font-semibold text-primary" : "shrink text-sm text-secondary-foreground"}>
          {localPrice()}
        </Text>
      </View>
    </View>
    {purchase()!.notes.length > 0 && <View class="flex-row flex-wrap gap-3">
      {purchase()!.notes.map(note => <Text class="shrink text-sm text-muted-foreground">{note}</Text>)}
    </View>}
  </View>;
}
