import { computed, openUrl, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Markets, type MarketOffer } from "xbox-native";
import { preference } from "../core/edits";
import { fmtPct } from "../core/i18n.js";
import { favorites, marketNames, primaryMarket, storeUrl } from "../services/markets";
import { estimatedMoney, formatMoney } from "../services/money";
import { catalogRequest } from "../services/products";
import { attempt } from "../store";
import { Action, Caption, Choice, Heading } from "../ui/controls";
import { localCurrency } from "../ui/currency";
import { languageName } from "./Game";

export function MarketPicker() {
  const pending = signal<string[]>();
  const selected = () => pending() ?? favorites();
  const available = computed(() => Object.fromEntries(Object.entries(marketNames()).filter(([code]) => !selected().includes(code))));
  async function save(codes: string[]) {
    pending.set(codes);
    try { await preference("markets", codes); }
    finally { if (pending() === codes) pending.set(undefined); }
  }
  function chooseDefault(code: string) {
    const current = selected();
    if (code !== current[0]) void save([code, ...(current.includes(code) ? current.filter(m => m !== code) : current.slice(1))]);
  }
  return <View class="gap-2">
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Caption text={t("market.default")} />
      <Choice id="store-market" label={t("market.default")} width={230} value={selected()[0]} options={marketNames()} change={chooseDefault} />
    </View>
    <View class="flex-row flex-wrap items-center gap-2">
      {selected().slice(1).map(code => <Action id={"remove-market-" + code} label={code + " ×"} hint={marketNames()[code] + " ×"}
        active tap={() => save(selected().filter(m => m !== code))} />)}
      {selected().length < 6 && <Choice id="add-market" label={t("market.add")} width={200} value="" options={available()}
        change={code => save([...selected(), code])} />}
    </View>
    <Caption text={t("market.watch")} />
  </View>;
}

function RegionPrice(p: { row: MarketOffer; id: string; only: boolean }) {
  const price = () => p.row.price;
  return <View class="gap-1 py-3 border-t border-border" testID={"market-" + p.row.market}>
    <View class="flex-row flex-wrap gap-2 items-center justify-between">
      <Text class="text-base text-foreground font-semibold">{marketNames()[p.row.market]}</Text>
      <Action flat label={t("app.xboxStore") + " ↗"} id={"market-link-" + p.row.market}
        tap={() => attempt(() => openUrl(storeUrl(p.id, p.row.market)))} />
    </View>
    {price() ? <View class="flex-row flex-wrap gap-2 items-center">
      <Text class="text-base font-semibold text-primary">{formatMoney(price()!.current, price()!.currency, "code")}</Text>
      {price()!.original != null && <>
        <Caption text={t("orders.originalPrice") + " " + formatMoney(price()!.original!, price()!.currency, "code")} />
        <Text class="text-sm text-primary">{fmtPct(price()!.discount!)}</Text>
      </>}
      {localCurrency() !== price()!.currency && <Caption text={p.row.localMinor == null ? t("details.rateUnavailable") :
        estimatedMoney(p.row.localMinor, localCurrency()) + (p.row.rateDate ? " · " + p.row.rateDate : "")} />}
      {p.only && <Text class="text-sm text-primary">{t("market.only")}</Text>}
    </View> : <Caption text={t(p.row.unavailable ? "market.unavailable" : "store.failed")} />}
    {!!p.row.platforms.length && <Caption text={p.row.platforms.join(" · ")} />}
    <Caption text={p.row.chinese == null ? t("lists.unknown") : !p.row.chinese.length ? t("market.noChinese") :
      p.row.chinese.map(tag => tag === "zh" ? "中文" : languageName(tag)).join(" · ")} />
  </View>;
}

export function MarketComparison(p: { id: string }) {
  // The initial comparison is a preview. Only saved regions trigger automatic price checks.
  const markets = computed(() => favorites().length > 1 ? favorites() : [...new Set([primaryMarket(), "US", "HK", "JP", "GB"])]);
  const result = computed(async ({ signal }) => {
    const rows = await catalogRequest(signal, token => Markets.compare(token, p.id, markets(), localCurrency()));
    return rows.sort((a, b) => (a.localMinor ?? Number.MAX_VALUE) - (b.localMinor ?? Number.MAX_VALUE));
  });
  const only = computed(() => result()?.reduce((n, row) => n + Number(!row.unavailable), 0) === 1);
  return <View class="rounded-lg bg-card p-4 gap-3" testID="market-comparison">
    <View class="flex-row flex-wrap gap-2 justify-between items-center">
      <Heading text={t("market.compare") + " · " + localCurrency()} />
      <Action id="market-refresh" icon="sync" label={t("leaving.refresh")} disabled={result.loading()} tap={() => result.refetch()} />
    </View>
    <MarketPicker />
    <Caption text={t("market.scope")} />
    {result.loading() ? <Caption text={t("store.loading")} /> : result.error() ?
      <Text role="alert" class="text-sm text-destructive">{t("store.failed")}</Text> :
      result()?.map(row => <RegionPrice row={row} id={p.id} only={only()} />)}
    <Caption text={t("details.languageNote")} />
  </View>;
}
