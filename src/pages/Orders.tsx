import { computed, List, openUrl, signal, Text, View, type InputRef } from "nsh";
import { Button } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { dateS } from "../core/i18n.js";
import { orders, state, type Order } from "../core/state";
import { XBOX_STORE } from "../core/urls";
import { receiptAmounts } from "../services/money";
import { attempt, connect } from "../store";
import { Action, Caption, compact, Field, Heading, pad } from "../ui/controls";

const statuses = new Map<string, TranslationKey>([
  ["Purchased", "orders.purchased"], ["Charged", "orders.charged"], ["Refunded", "orders.refunded"],
  ["Cancelled", "orders.cancelled"], ["Canceled", "orders.cancelled"], ["Pending", "orders.pending"],
]);

function status(value: string | null) {
  const key = value && statuses.get(value);
  return key ? t(key) : value || t("orders.unknown");
}

function Receipt(p: { order: Order }) {
  const total = computed(() => receiptAmounts(p.order));
  return <View class="pb-3">
    <View class="bg-card rounded-lg px-4">
      <View class="flex-row flex-wrap items-center gap-3 py-3">
        <Text class="text-sm font-semibold text-foreground">{p.order.orderDate == null ? t("orders.undated") : dateS(p.order.orderDate)}</Text>
        <Text class={p.order.orderState === "Purchased" ? "text-sm font-semibold text-primary" : "text-sm text-muted-foreground"}
          style={{ marginLeft: total() ? undefined : "auto" }}>{status(p.order.orderState)}</Text>
        {!!total() && <Text class="ml-auto text-right text-sm font-semibold text-foreground">{total()}</Text>}
      </View>
      {p.order.orderLineItems.map(item => {
        const price = receiptAmounts(item, p.order.currencyCode);
        const name = item.title || item.productId;
        return <Button class="border-t border-divider py-3 gap-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            accessibilityLabel={[t("app.xboxStore"), name, price].filter(Boolean).join(" · ")}
            onPress={() => attempt(() => openUrl(XBOX_STORE + encodeURIComponent(item.productId)))}>
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="text-base font-semibold text-foreground">{name}</Text>
            {!!price && (p.order.orderLineItems.length > 1 || price !== total()) &&
              <Text class="ml-auto text-right text-sm text-foreground">{price}</Text>}
          </View>
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Caption text={[item.title && item.productId, item.skuId && "SKU " + item.skuId].filter(Boolean).join("  ·  ")} />
            {item.billingState && item.billingState !== p.order.orderState && <Caption text={status(item.billingState)} />}
          </View>
        </Button>;
      })}
    </View>
  </View>;
}

export function Orders(p: { input: (ref: InputRef) => void }) {
  const query = signal("");
  const synced = computed(() => state().libAt);
  const results = computed(() => {
    const term = query().trim().toLowerCase();
    return term ? orders().filter(order => order.orderLineItems.some(item =>
      [item.title, item.productId, item.skuId].some(value => value?.toLowerCase().includes(term)))) : orders();
  });
  const empty = computed(() => !orders().length);
  return <View class="flex-1 pt-5 gap-3" testID="orders-page" style={{ paddingHorizontal: pad() }}>
    <View class="flex-row items-center justify-between gap-2">
      <View class="flex-1 gap-1">
        <Text role="header" class="text-2xl font-bold text-foreground">{t("views.orders")}</Text>
        <Caption text={t("orders.count", { count: results().length })} />
      </View>
      <Action label={t(synced() ? "library.refreshXbox" : "setup.connect")} icon="sync" iconOnly={compact() && !empty()}
        tap={connect} id="orders-sync" />
    </View>
    {empty() ? <View class="flex-1 items-center justify-center gap-2" testID="orders-empty">
      <Heading text={t("orders.empty")} />
      <Caption text={t("orders.syncHint")} />
    </View> : <>
      <Field id="order-search" label={t("orders.search")} value={query()} edit={query.set} inputRef={p.input} />
      <List class="flex-1" testID="order-list" each={results()} estimatedItemSize={140}
        empty={<Caption text={t("orders.noMatches")} />}>
        {order => <Receipt order={order()} />}
      </List>
    </>}
  </View>;
}
