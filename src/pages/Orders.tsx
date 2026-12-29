import { computed, createAnimatedValue, List, locale, openUrl, platform, safeArea, Scroll, signal, Text, View, windowSize, type AnimatedNode, type InputRef } from "nsh";
import { Button, type ScrollbarTheme } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { dateS } from "../core/i18n.js";
import { orders, state, type Order } from "../core/state";
import { XBOX_STORE } from "../core/urls";
import { needsEstimate, ratesFailed, ratesLoading, retryRates } from "../services/exchange";
import { estimatedMoney, itemDiscount, lineTotal, orderTotal, originalPrice, receiptAmounts } from "../services/money";
import { attempt, connect } from "../store";
import { Action, Caption, compact, Field, Heading, pad } from "../ui/controls";
import { localCurrency } from "../ui/currency";

const statuses = new Map<string, TranslationKey>([
  ["Purchased", "orders.purchased"], ["Charged", "orders.charged"], ["Refunded", "orders.refunded"],
  ["RefundFailed", "orders.refundFailed"], ["ChargedBack", "orders.chargedBack"],
  ["Cancelled", "orders.cancelled"], ["Canceled", "orders.cancelled"], ["Pending", "orders.pending"],
]);
const visibleOrderStates = new Set(["Purchased", "Refunded", "RefundFailed", "ChargedBack"]);
const narrow = () => !platform.desktop && compact();
const detailWidth = 152;

function status(value: string | null) {
  const key = value && statuses.get(value);
  return key ? t(key) : value || t("orders.unknown");
}

function Receipt(p: { order: Order; shift?: AnimatedNode }) {
  const total = computed(() => receiptAmounts(p.order));
  const local = computed(() => p.order.localPrice?.currency === localCurrency() ? p.order.localPrice : null);
  const needsLocal = computed(() => needsEstimate(p.order, p.order.currencyCode, orderTotal(p.order), localCurrency()));
  const fixed = () => p.shift ? { translate: p.shift, marginEnd: detailWidth } : undefined;
  return <View class="pb-3">
    <View class={p.shift ? "" : "bg-card rounded-lg px-4"}>
      {p.shift && <View class="absolute inset-0 rounded-lg bg-card" style={fixed()} />}
      <View class={p.shift ? "flex-row flex-wrap items-center gap-2 px-3 py-2" : "flex-row flex-wrap items-center gap-3 py-3"}
          style={fixed()}>
        <Text class="text-sm font-semibold text-foreground">{p.order.orderDate == null ? t("orders.undated") : dateS(p.order.orderDate)}</Text>
        <Text class={p.order.orderState === "Purchased" ? "text-sm font-semibold text-primary" : "text-sm text-muted-foreground"}
          style={{ marginStart: total() ? undefined : "auto" }}>{status(p.order.orderState)}</Text>
        {!!total() && <View class="ms-auto items-end gap-0.5">
          <Text class="text-end text-sm font-semibold text-foreground">{total()}</Text>
          {local()?.totalMinor != null
            ? <Caption text={estimatedMoney(local()!.totalMinor!, localCurrency())} />
            : needsLocal() && !ratesLoading() && <Caption text={"≈ " + localCurrency() + " · " + t("details.rateUnavailable")} />}
        </View>}
      </View>
      {p.order.orderLineItems.map((item, i) => {
        const price = receiptAmounts(item, p.order.currencyCode);
        const converted = local()?.lines[i];
        const estimate = converted == null ? "" : estimatedMoney(converted, localCurrency());
        const pricing = itemDiscount(p.order, item);
        const original = pricing ? originalPrice(pricing, "code") : "";
        const name = item.title || item.productId;
        const billing = item.billingState && item.billingState !== p.order.orderState ? status(item.billingState) : "";
        const showPrice = !!price && (p.order.orderLineItems.length > 1 || price !== total());
        const missingEstimate = converted == null && !ratesLoading() && !(needsLocal() && local()?.totalMinor == null) &&
          needsEstimate(p.order, item.currencyCode || p.order.currencyCode, lineTotal(item), localCurrency()) &&
          (showPrice || local()?.totalMinor == null);
        return <Button class={p.shift ? "border-t border-divider flex-row items-center focus-visible:ring-2 focus-visible:ring-ring"
            : "border-t border-divider py-3 gap-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"}
            accessibilityLabel={[t("app.xboxStore"), name, price, estimate, missingEstimate ? t("details.rateUnavailable") : "", original].filter(Boolean).join(" · ")}
            onPress={() => attempt(() => openUrl(XBOX_STORE + encodeURIComponent(item.productId)))}>
          {p.shift ? <>
            <View class="flex-1 self-stretch justify-center rounded-lg bg-card px-3 py-2" style={{ translate: p.shift, zIndex: 1 }}>
              <Text class="text-[15px] font-semibold text-foreground">{name}</Text>
            </View>
            <View class="pe-3 py-2 gap-1" style={{ width: detailWidth }}>
              {showPrice && <Text class="text-end text-sm text-foreground">{price}</Text>}
              {!!estimate && (showPrice || local()?.totalMinor == null) && <Text class="text-end text-sm text-primary">{estimate}</Text>}
              {missingEstimate && <Text class="text-end text-sm text-muted-foreground">{t("details.rateUnavailable")}</Text>}
              {!!original && <Text class="text-end text-sm text-muted-foreground">{original}</Text>}
              {!!billing && <Text class="text-end text-sm text-muted-foreground">{billing}</Text>}
            </View>
            <View class="pe-3 py-2 gap-1" style={{ width: detailWidth }}>
              <Text class="text-end text-sm text-foreground">{item.productId}</Text>
              {item.skuId && <Text class="text-end text-sm text-muted-foreground">SKU {item.skuId}</Text>}
            </View>
          </> : <>
            <View class="flex-row flex-wrap items-center gap-2">
              <Text class="text-base font-semibold text-foreground">{name}</Text>
              {showPrice && <Text class="ms-auto text-end text-sm text-foreground">{price}</Text>}
              {!!estimate && (showPrice || local()?.totalMinor == null) && <Text class="text-end text-sm text-primary">{estimate}</Text>}
              {missingEstimate && <Text class="text-end text-sm text-muted-foreground">{t("details.rateUnavailable")}</Text>}
            </View>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Caption text={[item.title && item.productId, item.skuId && "SKU " + item.skuId].filter(Boolean).join("  ·  ")} />
              {!!original && <Text class="ms-auto text-end text-sm text-muted-foreground">{original}</Text>}
              {!!billing && <Caption text={billing} />}
            </View>
          </>}
        </Button>;
      })}
    </View>
  </View>;
}

// NSH 0.11.1 on Windows can leave a scroll view ticking when its native
// indicator fades without another composited frame: later scrolls move the
// content but never report the offset, so virtualized rows go blank. The
// app-drawn bar replaces that indicator and its native fade.
const receiptScrollbar: ScrollbarTheme | undefined = platform.os === "windows" ? {
  vertical: {
    class: "absolute inset-y-0 right-0 w-3 p-0.5",
    thumbClass: "w-full rounded-full bg-foreground/30",
  },
} : undefined;

function Receipts(p: { orders: Order[]; shift?: AnimatedNode }) {
  return <List class="flex-1" testID="order-list" scrollbar={receiptScrollbar} each={p.orders} estimatedItemSize={p.shift ? 112 : 140}>
    {order => <Receipt order={order()} shift={p.shift} />}
  </List>;
}

function MobileReceipts(p: { orders: Order[] }) {
  const origin = () => locale() === "ar" ? detailWidth : 0;
  const offset = createAnimatedValue(origin());
  const shift = computed(() => offset.sub(origin()));
  return <Scroll horizontal testID="orders-horizontal" class="flex-1" scrollValue={offset} scrollsToTop={false}
      snapToInterval={detailWidth}
      contentStyle={{ width: windowSize().width - safeArea().left - safeArea().right - 2 * pad() + detailWidth }}>
    <Receipts orders={p.orders} shift={shift()} />
  </Scroll>;
}

export function Orders(p: { input: (ref: InputRef) => void }) {
  const query = signal("");
  const synced = computed(() => state().libAt);
  const visible = computed(() => orders().filter(order => visibleOrderStates.has(order.orderState ?? "")));
  const results = computed(() => {
    const term = query().trim().toLowerCase();
    return term ? visible().filter(order => order.orderLineItems.some(item =>
      [item.title, item.productId, item.skuId].some(value => value?.toLowerCase().includes(term)))) : visible();
  });
  const empty = computed(() => !visible().length);
  return <View class="flex-1 pt-5 gap-3" testID="orders-page" style={{ paddingHorizontal: pad() }}>
    <View class="flex-row items-center justify-between gap-2">
      <View class="flex-1 gap-1">
        <Text role="header" class="text-2xl font-bold text-foreground">{t("views.orders")}</Text>
        <View class="flex-row items-center gap-2">
          <Caption text={t("orders.count", { count: results().length })} />
          {narrow() && results().length > 0 && <Caption text="↔" />}
        </View>
      </View>
      <Action label={t(synced() ? "library.refreshXbox" : "setup.connect")} icon="sync" iconOnly={compact() && !empty()}
        tap={connect} id="orders-sync" />
    </View>
    {empty() ? <View class="flex-1 items-center justify-center gap-2" testID="orders-empty">
      <Heading text={t("orders.empty")} />
      {!orders().length && <Caption text={t("orders.syncHint")} />}
    </View> : <>
      {(ratesLoading() || ratesFailed()) && <View class="flex-row flex-wrap items-center gap-2" testID="orders-rates-status">
        <Caption text={ratesLoading() ? t("spending.localLoading") : t("orders.ratesFailed")} />
        {!ratesLoading() && <Action flat label={t("details.retry")} tap={retryRates} id="orders-rates-retry" />}
      </View>}
      <Field id="order-search" label={t("orders.search")} value={query()} edit={query.set} inputRef={p.input} />
      {!results().length ? <Caption text={t("orders.noMatches")} /> :
        narrow() ? <MobileReceipts orders={results()} /> : <Receipts orders={results()} />}
    </>}
  </View>;
}
