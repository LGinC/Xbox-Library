import { Text, View, type Resource } from "nsh";
import { t } from "nsh/i18n";
import { dateS, fmtPct, nf } from "../core/i18n.js";
import { formatMoney } from "../services/money";
import { marketNames, primaryMarket } from "../services/markets";
import type { StoreProduct } from "xbox-native";
import { Action, Caption, Heading } from "../ui/controls";
import { openPlay } from "../store";

export function CurrentStore(p: { product: Resource<StoreProduct | undefined>; productId?: string }) {
  const product = p.product;
  const price = () => product()?.price;
  return <View testID="current-store" class="rounded-lg bg-card p-4 gap-3">
    <Heading text={marketNames()[primaryMarket()]} />
    {product.loading() ? <Caption text={t("store.loading")} /> : product.error() ? <View class="flex-row flex-wrap items-center gap-3">
      <Text role="alert" class="text-sm text-destructive">{t("store.failed")}</Text>
      <Action id="store-product-retry" label={t("details.retry")} tap={() => product.refetch()} />
    </View> : product() ? <>
      {price() && <View testID="store-price" class="gap-1">
        <Caption text={t("store.price")} />
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-base font-semibold text-foreground">{formatMoney(price()!.current, price()!.currency, "code")}</Text>
          {price()!.original != null && <>
            <Caption text={t("orders.originalPrice") + "  " + formatMoney(price()!.original!, price()!.currency, "code")} />
            <Text class="text-sm font-bold text-primary">{fmtPct(price()!.discount!)}</Text>
          </>}
        </View>
      </View>}
      {!price() && <Caption text={t("store.price") + ": —"} />}
      {product()!.rating && <View testID="store-rating" class="gap-1">
        <Caption text={t("store.rating")} />
        <Text class="text-sm text-foreground">
          {[product()!.rating!.average != null && nf(product()!.rating!.average, 1) + " / 5",
            t("store.ratingCount", { count: nf(product()!.rating!.count) })].filter(Boolean).join("  ·  ")}
        </Text>
      </View>}
      {product()!.cloud && <Text testID="store-cloud" class="text-sm text-foreground">
        {[t("store.cloud"), product()!.touch && t("store.touch")].filter(Boolean).join("  ·  ")}
      </Text>}
      {product()!.cloud && p.productId && <View class="items-start">
        <Action id="store-play" icon="play" label={t("stream.cloud")} tap={() => openPlay("cloud", p.productId)} />
      </View>}
      {!!product()!.entries.length && <View testID="store-entry-dates" class="gap-1">
        <Caption text={t("store.entryDates")} />
        {product()!.entries.map(entry => <Text class="text-sm text-foreground">
          {entry.pass + "  ·  " + dateS(entry.date)}
        </Text>)}
      </View>}
      <Caption text={t("store.updated", { date: dateS(product()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />
    </> : <Caption text={t("store.price") + ": —"} />}
  </View>;
}
