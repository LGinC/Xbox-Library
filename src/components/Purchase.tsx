import { computed, View } from "nsh";
import { t } from "nsh/i18n";
import { orders, type Game } from "../core/state";
import { formatMoney, purchaseForGame } from "../services/money";
import { Caption } from "../ui/controls";

export function Purchase(p: { game: Game }) {
  const purchase = computed(() => purchaseForGame(p.game, orders()));
  return purchase() && <View testID="details-purchase" class="gap-1">
    <Caption text={t("details.purchasePrice") + "  " + formatMoney(purchase()!.paid, purchase()!.currency)} />
    {!!purchase()!.discount && <Caption text={t("details.discount") + "  " + formatMoney(purchase()!.discount, purchase()!.currency)} />}
    {!!p.game.minutes && p.game.minutes > 0 && <Caption text={t("spending.perHour", {
      amount: formatMoney(purchase()!.paid * 60 / p.game.minutes, purchase()!.currency, "code"),
    })} />}
  </View>;
}
