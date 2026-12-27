import { computed, Image, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { fmtPct } from "../core/i18n.js";
import { games, orders } from "../core/state";
import { estimatedMoney, formatMinor, formatMoney, spendingSummary, spendingTotals, type SpendingSummary, type SpendingTotal } from "../services/money";
import { localSpending, localTotals, ratesLoading } from "../services/exchange";
import { details } from "../store";
import { Caption, Choice, compact, Heading, Icon, wide } from "../ui/controls";
import { currencyInfo, localCurrency } from "../ui/currency";

const columns = [
  ["minor", "spending.total"], ["discountMinor", "spending.discount"], ["averageDiscount", "spending.avgDiscount"],
  ["unplayedMinor", "spending.unplayed"],
] as const;

function CurrencyLabel(p: { code: string; flagId?: string }) {
  const info = computed(() => currencyInfo(p.code));
  return <View class="flex-row items-center gap-3 flex-1">
    {info().flag ? <Image testID={p.flagId} src={info().flag!} class="w-8 h-6 rounded-sm" /> :
      <View class="w-8 items-center"><Icon name="globe" size={22} /></View>}
    <View class="flex-1 gap-0.5">
      <Text class="text-[15px] font-semibold text-foreground">{info().region || info().unit || p.code}</Text>
      {!!info().unit && <Text class="text-[13px] text-muted-foreground">
        {info().region ? info().unit + " · " + p.code : p.code}
      </Text>}
    </View>
  </View>;
}

export function Spending() {
  const year = signal("all");
  const expanded = signal("");
  const summary = computed(() => spendingSummary(orders(), games()));
  const converted = computed(() => localSpending(orders(), localCurrency()));
  const years = computed(() => [...new Set(summary().buckets.map(bucket => bucket.year))].sort((a, b) => b - a));
  const selected = () => year() === "all" ? undefined : Number(year());
  const rows = computed(() => spendingTotals(summary(), selected()));
  const local = computed(() => localTotals(converted(), selected()));
  const fields = computed(() => columns.filter(([field]) => field === "minor" || rows().some(row => row[field] != null)));
  const stacked = () => compact() || (!wide() && fields().length === 4);
  const yearly = computed(() => years().map(value => ({
    value, totals: spendingTotals(summary(), value), local: localTotals(converted(), value),
  })));
  const breakdown = computed(() => expanded() ? yearly().flatMap(({ value, totals, local }) => {
    const row = totals.find(item => item.currency === expanded());
    return row ? [{ value, row, local }] : [];
  }) : []);
  const best = computed(() => {
    const groups = new Map<string, SpendingSummary["games"]>();
    for (const item of summary().games) {
      if (selected() != null && item.year !== selected()) continue;
      if (!item.game.minutes || item.game.minutes <= 0 || item.minor <= 0) continue;
      const list = groups.get(item.currency) ?? [];
      list.push(item);
      groups.set(item.currency, list);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, items]) => ({
      currency, items: items.sort((a, b) => a.minor / a.game.minutes! - b.minor / b.game.minutes!).slice(0, 5),
    }));
  });
  function amountRow(row: SpendingTotal, totals: ReturnType<typeof localTotals>, at?: number) {
    const code = row.currency;
    const info = currencyInfo(code);
    const minor = totals.amounts.get(code);
    const estimate = code !== localCurrency() && minor != null && row.minor ? estimatedMoney(minor, localCurrency()) : "";
    const cells = fields().map(([field, key]) => ({
      field, title: t(key), muted: !row[field],
      value: field === "averageDiscount" ? (row[field] == null ? "—" : fmtPct(row[field])) : formatMinor(row[field], code),
    }));
    const label = [at, info.region, info.unit, code, ...cells.map(cell => cell.title + " " + cell.value), estimate].filter(Boolean).join(" · ");
    const id = at == null ? "spending-row-" + code : "spending-year-" + code + "-" + at;
    const expandable = at == null && year() === "all" && row.minor != null;
    const open = () => expanded() === code;
    const arrow = expandable && <View style={{ rotate: open() ? 180 : 0 }}><Icon name="down" size={16} /></View>;
    const body = <View class={stacked() ? "gap-2 py-3 px-2" : "flex-row items-center gap-3 py-2.5 px-3"}>
      <View class="flex-row items-center gap-2" style={{ flex: stacked() ? undefined : 1.6 }}>
        {at == null ? <CurrencyLabel code={code} flagId={"spending-flag-" + code} /> :
          <Text class="text-sm font-semibold text-secondary-foreground" style={{ paddingStart: stacked() ? 0 : 44 }}>{at}</Text>}
        {stacked() && arrow}
      </View>
      {cells.map(cell => <View class={stacked() ? "flex-row items-center justify-between gap-2" : "flex-1"}>
        {stacked() && <Text class="shrink text-sm text-muted-foreground">{cell.title}</Text>}
        <View class="items-end gap-0.5">
          <Text class={cell.muted ? "text-sm text-end text-muted-foreground" :
              cell.field === "minor" && at == null ? "text-base text-end font-semibold text-primary" : "text-sm text-end text-foreground"}
            style={{ fontVariant:"tabular-nums" }}>{cell.value}</Text>
          {cell.field === "minor" && !!estimate && <Text class="text-xs text-end text-muted-foreground">{estimate}</Text>}
        </View>
      </View>)}
      {!stacked() && year() === "all" && <View class="w-4">{arrow}</View>}
    </View>;
    return expandable ?
      <Button testID={id} accessibilityLabel={label + " · " + t("spending.byYear")} expanded={open()}
        class="rounded-md hover:bg-secondary aria-expanded:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        onPress={() => expanded.set(open() ? "" : code)}>{body}</Button> :
      <View testID={id} accessible accessibilityLabel={label}>{body}</View>;
  }
  return <View class={compact() ? "rounded-lg bg-card p-3 gap-3" : "rounded-lg bg-card p-5 gap-3"} testID="spending-report">
    <View class="flex-row flex-wrap gap-2 items-center justify-between">
      <Heading text={t("spending.title")} />
      {years().length > 0 && <Choice id="spending-year" label={t("spending.period")} value={year()} width={compact() ? 156 : 210}
        options={{ all: t("spending.allYears"), ...Object.fromEntries(years().map(value => [String(value), String(value)])) }}
        change={value => { expanded.set(""); year.set(value); }} />}
    </View>
    {rows().length > 0 && <View class="gap-1 rounded-md bg-muted p-3" testID="spending-local">
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Heading text={t("spending.localTotal") + " · " + (currencyInfo(localCurrency()).unit || localCurrency())} />
        <Text testID="spending-local-total" class="text-xl font-semibold text-primary" style={{ fontVariant:"tabular-nums" }}>
          {local().total == null ? "—" : estimatedMoney(local().total!, localCurrency())}
        </Text>
      </View>
      {ratesLoading() ? <Caption text={t("spending.localLoading")} /> :
        local().missing > 0 && <Caption text={t("spending.localMissing", { count: local().missing })} />}
      <Caption text={t("spending.localNote")} />
    </View>}
    <Caption text={t("spending.explanation")} />
    {rows().some(row => row.averageDiscount != null) && <Caption text={t("spending.discountNote")} />}
    {summary().skipped > 0 && <Caption text={t("spending.incomplete", { count: summary().skipped })} />}
    {rows().length ? <View>
      {!stacked() && <View class="flex-row items-center gap-3 px-3 py-2.5 rounded-md bg-muted">
        <Text class="text-sm text-muted-foreground" style={{ flex:1.6 }}>{t("spending.currency")}</Text>
        {fields().map(([,key]) => <Text class="flex-1 text-sm text-end text-muted-foreground">{t(key)}</Text>)}
        {year() === "all" && <View class="w-4" />}
      </View>}
      {rows().map(row => <View class="border-b border-divider">
        {amountRow(row, local())}
        {expanded() === row.currency && <View class="rounded-md bg-muted">
          {breakdown().map(item => amountRow(item.row, item.local, item.value))}
        </View>}
      </View>)}
    </View> : <Caption text={t("noData")} />}
    {best().length > 0 && <View class="pt-3 gap-2">
      <Heading text={t("spending.efficiency")} />
      {best().map(group => <View class="gap-2 py-2 border-t border-divider" style={{ flexDirection:wide() ? "row" : "column" }}>
        <View class="flex-row px-3 py-1" style={{ width:wide() ? "34%" : undefined }}><CurrencyLabel code={group.currency} /></View>
        <View style={{ flex:wide() ? 1 : undefined }}>
          {group.items.map(item => {
            const amount = formatMoney(item.minor * 60 / item.game.minutes! / 10 ** item.digits, item.currency, "code");
            const price = t("spending.perHour", { amount });
            return <Button onPress={() => details(item.game)} accessibilityLabel={item.game.title + " · " + price}
              class="px-3 py-2 gap-2 rounded hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
              style={{ flexDirection:compact() ? "column" : "row" }}>
              <Text class="text-sm text-foreground" style={{ flex:compact() ? undefined : 1 }}>{item.game.title}</Text>
              <Caption text={price} />
            </Button>;
          })}
        </View>
      </View>)}
    </View>}
  </View>;
}
