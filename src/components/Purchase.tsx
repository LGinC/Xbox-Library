import { computed, View } from "nsh";
import { t } from "nsh/i18n";
import { orders, type Game } from "../core/state";
import { amount, formatMoney, lineAmount } from "../services/money";
import { Caption } from "../ui/controls";

export function Purchase(p: { game: Game }) {
  const product = computed(() => p.game.productId?.toUpperCase());
  const lines = computed(() => orders().flatMap(order => order.orderLineItems
    .filter(line => line.productId === product()).map(line => ({ order, line }))));
  const purchase = computed(() => {
    const game = p.game;
    if (!game.productId || (game.baseProductIds?.length ?? 0) > 1) return null;
    const owned = game.skuIds?.map(sku => sku.toUpperCase()) ?? [];
    if (!owned.length && new Set(lines().map(({ line }) => line.skuId)).size !== 1) return null;
    const matching = lines().filter(({ order, line }) =>
      (order.orderState === "Purchased" || order.orderState === "Charged") &&
      (line.billingState === "Charged" || line.billingState === "Purchased") &&
      (!owned.length || !!line.skuId && owned.includes(line.skuId)));
    if (!matching.length || matching.length > 1 && matching.some(({ order }) => order.orderDate == null)) return null;
    matching.sort((a, b) => (b.order.orderDate ?? 0) - (a.order.orderDate ?? 0));
    if (matching.length > 1 && matching[0].order.orderDate === matching[1].order.orderDate) return null;
    const { order, line } = matching[0];
    if (line.quantity != null && line.quantity !== 1) return null;
    if ([line.refundAmount, order.refundAmount, order.totalRefundAmount].some(v => v != null && amount(v) !== 0)) return null;
    const currency = line.currencyCode || order.currencyCode;
    if (!currency || !/^[A-Za-z]{3}$/.test(currency)) return null;
    const payments = line.payments ?? (line.currencyCode ? [] : order.payments) ?? [];
    if (payments.some(payment => payment.currencyCode && payment.currencyCode !== currency)) return null;
    const paid = lineAmount(line);
    if (paid == null || paid < 0) return null;
    return { paid, discount: Math.abs(amount(line.discountAmount) ?? 0), currency };
  });
  return purchase() && <View testID="details-purchase" class="gap-1">
    <Caption text={t("details.purchasePrice") + "  " + formatMoney(purchase()!.paid, purchase()!.currency)} />
    {!!purchase()!.discount && <Caption text={t("details.discount") + "  " + formatMoney(purchase()!.discount, purchase()!.currency)} />}
  </View>;
}
