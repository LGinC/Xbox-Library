import { localeSettings } from "nsh";
import { monthStart } from "../services/calendar";
import { computed, createAnimatedValue, effect, List, locale, openUrl, platform, safeArea, Scroll, signal, Text, untracked, View, windowSize, type AnimatedNode, type InputRef, type ListRef, type ReadonlyListSource } from "nsh";
import { Button, type ScrollbarTheme } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { dateS } from "../core/i18n.js";
import type { Receipt as Order } from "xbox-native";
import { index, ordersRevision, state } from "../core/state";
import { storeUrl } from "../services/markets";
import { ratesFailed, ratesLoading, retryRates } from "../services/exchange";
import { estimatedMoney, originalPrice, receiptAmounts } from "../services/money";
import { attempt } from "../store";
import { connect } from "../services/sync";
import { Action, Caption, Choice, compact, Field, Heading, pad } from "../ui/controls";
import { localCurrency } from "../ui/currency";

const statuses = new Map<string, TranslationKey>([
  ["Purchased", "orders.purchased"], ["Charged", "orders.charged"], ["Refunded", "orders.refunded"],
  ["RefundFailed", "orders.refundFailed"], ["ChargedBack", "orders.chargedBack"],
  ["Cancelled", "orders.cancelled"], ["Canceled", "orders.cancelled"], ["Pending", "orders.pending"],
]);
const narrow = () => !platform.desktop && compact();
const detailWidth = 152;

function status(value: string | null) {
  const key = value && statuses.get(value);
  return key ? t(key) : value || t("orders.unknown");
}

function Receipt(p: { order: Order; shift?: AnimatedNode }) {
  const total = computed(() => receiptAmounts(p.order.amounts));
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
          {p.order.localMinor != null
            ? <Caption text={estimatedMoney(p.order.localMinor, localCurrency())} />
            : p.order.needsEstimate && !ratesLoading() && <Caption text={"≈ " + localCurrency() + " · " + t("details.rateUnavailable")} />}
        </View>}
      </View>
      {p.order.orderLineItems.map(item => {
        const price = receiptAmounts(item.amounts);
        const estimate = item.localMinor == null ? "" : estimatedMoney(item.localMinor, localCurrency());
        const original = item.pricing ? originalPrice(item.pricing, "code") : "";
        const name = item.title || item.productId;
        const billing = item.billingState && item.billingState !== p.order.orderState ? status(item.billingState) : "";
        const showPrice = !!price && (p.order.orderLineItems.length > 1 || price !== total());
        const showEstimate = showPrice || p.order.localMinor == null;
        const missingEstimate = item.localMinor == null && !ratesLoading() && !(p.order.needsEstimate && p.order.localMinor == null) &&
          item.needsEstimate && showEstimate;
        return <Button class={p.shift ? "border-t border-divider flex-row items-center focus-visible:ring-2 focus-visible:ring-ring"
            : "border-t border-divider py-3 gap-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"}
            accessibilityLabel={[t("app.xboxStore"), name, price, estimate, missingEstimate ? t("details.rateUnavailable") : "", original].filter(Boolean).join(" · ")}
            onPress={() => attempt(() => openUrl(storeUrl(item.productId)))}>
          {p.shift ? <>
            <View class="flex-1 self-stretch justify-center rounded-lg bg-card px-3 py-2" style={{ translate: p.shift, zIndex: 1 }}>
              <Text class="text-[15px] font-semibold text-foreground">{name}</Text>
            </View>
            <View class="pe-3 py-2 gap-1" style={{ width: detailWidth }}>
              {showPrice && <Text class="text-end text-sm text-foreground">{price}</Text>}
              {!!estimate && showEstimate && <Text class="text-end text-sm text-primary">{estimate}</Text>}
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
              <Text class="max-w-full text-base font-semibold text-foreground">{name}</Text>
              {showPrice && <Text class="ms-auto text-end text-sm text-foreground">{price}</Text>}
              {!!estimate && showEstimate && <Text class="text-end text-sm text-primary">{estimate}</Text>}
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

function Receipts(p: { orders: ReadonlyListSource<Order>; reset: string; shift?: AnimatedNode }) {
  let list: ListRef | undefined;
  effect(() => { p.reset; list?.scrollToOffset({ offset: 0, animated: false }); });
  return <List ref={ref => list = ref} class="flex-1" testID="order-list" scrollbar={receiptScrollbar} each={p.orders} estimatedItemSize={p.shift ? 112 : 140}>
    {order => <Receipt order={order()} shift={p.shift} />}
  </List>;
}

function MobileReceipts(p: { orders: ReadonlyListSource<Order>; reset: string }) {
  const origin = () => locale() === "ar" ? detailWidth : 0;
  const offset = createAnimatedValue(origin());
  const shift = computed(() => offset.sub(origin()));
  return <Scroll horizontal testID="orders-horizontal" class="flex-1" scrollValue={offset} scrollsToTop={false}
      snapToInterval={detailWidth}
      contentStyle={{ width: windowSize().width - safeArea().left - safeArea().right - 2 * pad() + detailWidth }}>
    <Receipts orders={p.orders} reset={p.reset} shift={shift()} />
  </Scroll>;
}

export function Orders(p: { input: (ref: InputRef) => void }) {
  const query = signal("");
  const year = signal("all"), month = signal("0"), orderState = signal("all"), currency = signal("all");
  const sort = signal("newest");
  const currentYear = new Date().getFullYear();
  const filterWidth = () => compact() ? (windowSize().width - safeArea().left - safeArea().right - 2 * pad() - 8) / 2 : 176;
  const filters = computed(() => ({
    timeZone: localeSettings().timeZone,
    year: year() === "all" ? 0 : year() === "this" ? currentYear : year() === "last" ? currentYear - 1 : Number(year().slice(1)),
    month: Number(month()),
    state: orderState() === "all" ? null : orderState().slice(6),
    currency: currency() === "all" ? null : currency(),
    sort: sort(),
  }));
  const filtered = () => !!query() || year() !== "all" || month() !== "0" || orderState() !== "all" || currency() !== "all" || sort() !== "newest";
  const reset = computed(() => JSON.stringify([query(), filters()]));
  function clear() {
    query.set(""); year.set("all"); month.set("0"); orderState.set("all"); currency.set("all"); sort.set("newest");
  }
  const synced = computed(() => state().libAt);
  const results = computed(() => {
    ordersRevision();
    const snapshot = untracked(index), term = query(), target = localCurrency(), selected = filters();
    const size = 32;
    const first = snapshot.orderPage(term, 0, size, target, monthStart, selected);
    // Keep both sides of a page boundary while NSH recycles the visible cells.
    const pages = new Map([[0, first.items]]);
    return {
      length: first.total, visible: first.visible,
      years: first.years, states: first.states, currencies: first.currencies,
      at(i: number) {
        const offset = i - i % size;
        let items = pages.get(offset);
        if (!items) {
          items = snapshot.orderPage(term, offset, size, target, monthStart, selected).items;
          if (pages.size === 2) pages.delete(pages.keys().next().value!);
          pages.set(offset, items);
        }
        return items[i - offset];
      },
    };
  });
  const empty = computed(() => !results().visible);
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
      {!state().orderCount && <Caption text={t("orders.syncHint")} />}
    </View> : <>
      {(ratesLoading() || ratesFailed()) && <View class="flex-row flex-wrap items-center gap-2" testID="orders-rates-status">
        <Caption text={ratesLoading() ? t("spending.localLoading") : t("orders.ratesFailed")} />
        {!ratesLoading() && <Action flat label={t("details.retry")} tap={retryRates} id="orders-rates-retry" />}
      </View>}
      <Field id="order-search" label={t("orders.search")} value={query()} edit={query.set} inputRef={p.input} />
      <View class="flex-row flex-wrap items-end gap-2" testID="orders-filters">
        <View class="gap-1" style={{ width: filterWidth() }}>
          <Caption text={t("orders.year")} />
          <Choice id="order-year" label={t("orders.year")} value={year()} change={year.set} width={filterWidth()}
            options={{ all: t("spending.allYears"), this: t("orders.thisYear", { year: currentYear }),
              last: t("orders.lastYear", { year: currentYear - 1 }),
              ...Object.fromEntries(results().years.filter(value => value !== currentYear && value !== currentYear - 1)
                .map(value => ["y" + value, String(value)])) }} />
        </View>
        <View class="gap-1" style={{ width: filterWidth() }}>
          <Caption text={t("orders.month")} />
          <Choice id="order-month" label={t("orders.month")} value={month()} change={month.set} width={filterWidth()}
            options={{ 0: t("orders.allMonths"), ...Object.fromEntries(Array.from({ length: 12 }, (_, i) =>
              [String(i + 1), dateS(Date.UTC(2024, i, 1), { month: "long", timeZone: "UTC" })])) }} />
        </View>
        <View class="gap-1" style={{ width: filterWidth() }}>
          <Caption text={t("orders.state")} />
          <Choice id="order-state" label={t("orders.state")} value={orderState()} change={orderState.set} width={filterWidth()}
            options={{ all: t("orders.allStates"), ...Object.fromEntries(results().states.map(value => ["state:" + value, status(value)])) }} />
        </View>
        <View class="gap-1" style={{ width: filterWidth() }}>
          <Caption text={t("spending.currency")} />
          <Choice id="order-currency" label={t("spending.currency")} value={currency()} change={currency.set} width={filterWidth()}
            options={{ all: t("orders.allCurrencies"), ...Object.fromEntries(results().currencies.map(value => [value, value])) }} />
        </View>
        <View class="gap-1" style={{ width: filterWidth() }}>
          <Caption text={t("orders.sort")} />
          <Choice id="order-sort" label={t("orders.sort")} value={sort()} change={sort.set} width={filterWidth()}
            options={{ newest: t("orders.newest"), oldest: t("orders.oldest") }} />
        </View>
        <Action flat label={t("filters.clear")} tap={clear} disabled={!filtered()} id="orders-clear-filters" />
      </View>
      {!results().length ? <Caption text={t("orders.noMatches")} /> :
        narrow() ? <MobileReceipts orders={results()} reset={reset()} /> : <Receipts orders={results()} reset={reset()} />}
    </>}
  </View>;
}
