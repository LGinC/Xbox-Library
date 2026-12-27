import { computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { games, orders } from "../core/state";
import { formatMoney, formatSpending, minorDigits, spendingSummary, type SpendingSummary } from "../services/money";
import { details } from "../store";
import { Caption, Choice, Heading } from "../ui/controls";

function formatMinor(minor: number, currency: string) {
  return formatMoney(minor / 10 ** minorDigits(currency), currency, "code");
}

export function Spending() {
  const year = signal("all");
  const summary = computed(() => spendingSummary(orders(), games()));
  const years = computed(() => [...new Set(summary().buckets.map(bucket => bucket.year))].sort((a, b) => b - a));
  const selected = () => year() === "all" ? undefined : Number(year());
  const buckets = computed(() => summary().buckets.filter(bucket => selected() == null || bucket.year === selected()));
  const matched = computed(() => summary().games.filter(item => selected() == null || item.year === selected()));
  const discounts = computed(() => {
    const totals = new Map<string, number>();
    for (const bucket of buckets()) if (bucket.discountMinor != null) {
      totals.set(bucket.currency, (totals.get(bucket.currency) ?? 0) + bucket.discountMinor);
    }
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, minor]) => formatMinor(minor, currency)).join(" · ");
  });
  const unplayed = computed(() => {
    const totals = new Map<string, number>();
    for (const item of matched()) if (!item.game.played) {
      totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.minor);
    }
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, minor]) => formatMinor(minor, currency)).join(" · ");
  });
  const best = computed(() => {
    const groups = new Map<string, SpendingSummary["games"]>();
    for (const item of matched()) {
      if (!item.game.minutes || item.game.minutes <= 0 || item.minor <= 0) continue;
      const list = groups.get(item.currency) ?? [];
      list.push(item);
      groups.set(item.currency, list);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, items]) => ({
      currency, items: items.sort((a, b) => a.minor / a.game.minutes! - b.minor / b.game.minutes!).slice(0, 5),
    }));
  });
  return <View class="rounded-lg bg-card p-5 gap-3" testID="spending-report">
    <Heading text={t("spending.title")} />
    {years().length > 0 && <Choice label={t("spending.period")} value={year()} width={210}
      options={{ all: t("spending.allYears"), ...Object.fromEntries(years().map(value => [String(value), String(value)])) }} change={year.set} />}
    <Caption text={t("spending.explanation")} />
    <Text class="text-base text-foreground">{t("spending.total") + "  " + (formatSpending(summary(), selected()) || "—")}</Text>
    <Caption text={t("spending.discount") + "  " + (discounts() || "—")} />
    <Caption text={t("spending.unplayed") + "  " + (unplayed() || "—")} />
    {year() === "all" && years().map(value => <Caption text={String(value) + "  " + formatSpending(summary(), value)} />)}
    {summary().skipped > 0 && <Caption text={t("spending.incomplete", { count: summary().skipped })} />}
    {best().length > 0 && <View class="gap-2 pt-3 border-t border-border">
      <Heading text={t("spending.efficiency")} />
      {best().map(group => <View class="gap-1">
        <Caption text={group.currency} />
        {group.items.map(item => <Button onPress={() => details(item.game)} accessibilityLabel={item.game.title}
            class="flex-row items-center gap-2 py-1 rounded hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
          <Text class="flex-1 text-sm text-foreground">{item.game.title}</Text>
          <Caption text={t("spending.perHour", { amount: formatMinor(item.minor * 60 / item.game.minutes!, item.currency) })} />
        </Button>)}
      </View>)}
    </View>}
  </View>;
}
