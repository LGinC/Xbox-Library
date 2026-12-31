import { Canvas, computed, effect, lifecycle, linkedSignal, List, signal, Text, token, View, wakeCount } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Storefront } from "xbox-native";
import { dateS, fmtPct, nf } from "../core/i18n.js";
import { edit } from "../core/edits";
import { ready, state, wishLists, type MarketHistory, type PriceGoal, type Wish } from "../core/state";
import { favorites, primaryMarket, regions } from "../services/markets";
import { formatMoney, minorDigits, minorMoney, parseMinor } from "../services/money";
import { catalogRequest } from "../services/products";
import { busy, confirmAction, discoverySection, previewProduct, sessionEpoch } from "../store";
import { Action, Caption, Field, Heading, Icon } from "../ui/controls";
import { ListPicker, Membership, ShoppingTotal } from "./WishLists";

const wishes = computed<Record<string, Wish>>(() => ready() ? state().wishlist : {});
const online = computed(() => ready() && state().settings.online);
const ids = computed(() => Object.keys(wishes()).filter(id => !wishes()[id].archived).join(","));
const active = computed(() => online() && !!ids() && lifecycle() !== "background" && busy() !== "profile");
const tick = signal(0);
const refresh = computed(async ({ signal, refetching }) => {
  if (!active()) return true;
  ids(); favorites(); sessionEpoch(); tick(); wakeCount();
  return catalogRequest(signal, token => Storefront.refreshPrices(token, refetching));
});

export function watchPrices() {
  effect(() => {
    refresh();
    if (!active()) return;
    const timer = setInterval(() => tick.update(n => n + 1), 6 * 60 * 60 * 1000);
    return () => clearInterval(timer);
  });
}

function alerts(h?: MarketHistory) {
  const latest = h?.prices.at(-1);
  if (!latest || !h || h.unavailable) return false;
  if (h.targetMinor == null && h.discount == null) return latest[1] < (h.prices.at(-2)?.[1] ?? 0);
  const scale = 10 ** minorDigits(latest[2]);
  const amount = Math.round(latest[1] * scale);
  return (h.targetMinor != null && amount <= h.targetMinor) ||
    (h.discount != null && h.original != null && amount * 100 <= Math.round(h.original * scale) * (100 - h.discount));
}

const rows = computed(() => {
  const markets = favorites();
  return Object.entries(wishes()).map(([id, item]) => {
    let alert = false, latest = 0;
    for (const market of markets) {
      const entry = item.regions[market];
      if (!entry) continue;
      if (!item.archived && (entry.passAlert || alerts(entry))) alert = true;
      latest = Math.max(latest, entry.prices.at(-1)?.[0] ?? 0);
    }
    return { id, item, alert, latest };
  });
});
export const drops = computed(() => rows().reduce((count, row) => count + Number(row.alert), 0));

export function WishButton(p: { id: string; title: string; removeArchived?: boolean }) {
  const id = () => p.id.toUpperCase();
  const wished = () => wishes()[id()];
  const restore = () => wished()?.archived && !p.removeArchived;
  async function toggle() {
    const item = wished(), product = id(), title = p.title;
    if (restore()) return edit("wish", { id: product, archived: false });
    const epoch = sessionEpoch();
    if (item && (item.archived || Object.values(item.regions).some(h => h.prices.length || h.targetMinor != null || h.discount != null)) &&
      !await confirmAction(t("wish.remove"), t("wish.forget", { title }), t("wish.remove"))) return;
    if (epoch === sessionEpoch() && busy() !== "profile") await edit("wish", { id: product, title, add: !item });
  }
  return <Action id={"wish-" + id()} icon="heart" active={!!wished()} disabled={busy() === "profile" || !/^[A-Z0-9]{12}$/.test(id())}
    label={t(restore() ? "wish.resume" : wished() ? "wish.remove" : "wish.add")} tap={toggle} />;
}

type WatchProps = { id: string; market: string; entry?: MarketHistory };

function GoalForm(p: WatchProps & { done: () => void }) {
  const currency = () => regions().get(p.market)!.currency;
  const digits = () => minorDigits(currency());
  // A poll may replace the history while the user is editing an unchanged goal.
  const savedPrice = computed(() => p.entry?.targetMinor);
  const savedDiscount = computed(() => p.entry?.discount);
  const price = linkedSignal(() => savedPrice() == null ? "" : (savedPrice()! / 10 ** digits()).toFixed(digits()));
  const discount = linkedSignal(() => String(savedDiscount() ?? ""));
  const goal = computed(() => {
    const result: PriceGoal = {};
    const amount = price().trim();
    if (amount) {
      const minor = parseMinor(amount, currency());
      if (minor == null) return;
      result.targetMinor = minor;
    }
    if (discount().trim()) {
      if (!/^\d+$/.test(discount().trim()) || Number(discount()) < 1 || Number(discount()) > 100) return;
      result.discount = Number(discount());
    }
    return result;
  });
  const key = p.id + "-" + p.market;
  return <View class="gap-2 p-3 bg-secondary rounded-md">
    <Caption text={t("market.targetPrice") + " · " + currency()} />
    <Field id={"target-price-" + key} label={t("market.targetPrice")} max={18} value={price()} edit={price.set} />
    <Caption text={t("market.targetSale") + " · 1–100%"} />
    <Field id={"target-discount-" + key} label={t("market.targetSale")} max={4} value={discount()} edit={discount.set} />
    <View class="flex-row flex-wrap gap-2">
      {[50, 75, 90].map(n => <Action id={"sale-" + key + "-" + n} label={fmtPct(n)} active={Number(discount()) === n}
        tap={() => discount.set(Number(discount()) === n ? "" : String(n))} />)}
    </View>
    <Caption text={t("market.goalInfo")} />
    {!goal() && <Text role="alert" class="text-sm text-destructive">{t("market.invalid")}</Text>}
    <View class="flex-row flex-wrap gap-2">
      <Action primary id={"goal-save-" + key} disabled={!goal() || refresh.loading() || busy() === "profile"} label={t("common.save")}
        tap={() => edit("wish", { id: p.id, market: p.market, goal: goal()! }, p.done)} />
      <Action label={t("common.cancel")} tap={p.done} />
    </View>
  </View>;
}

function PriceChart(p: { prices: MarketHistory["prices"]; id: string; label: (n: number) => string }) {
  const limit = signal(5);
  const history = computed(() => p.prices.slice(-limit()).reverse());
  return <View class="gap-2 p-3 rounded-md bg-secondary">
    <Canvas class="w-full h-[105px]" testID={"price-chart-" + p.id} accessibilityLabel={t("wish.history")} draw={(ctx, { width, height }) => {
      const points = p.prices;
      if (!points.length) return;
      const values = points.map(row => row[1]);
      const min = Math.min(...values), max = Math.max(...values);
      const first = points[0][0], span = points.at(-1)![0] - first;
      ctx.strokeStyle = token("border");
      ctx.beginPath();
      for (const y of [5, height / 2, height - 5]) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
      ctx.stroke();
      ctx.strokeStyle = token("primary");
      ctx.fillStyle = token("primary");
      ctx.lineWidth = 2;
      ctx.beginPath();
      let x = 0, y = 0;
      points.forEach(([at, price], i) => {
        const fraction = span > 0 ? (at - first) / span : points.length > 1 ? i / (points.length - 1) : 0.5;
        x = 5 + fraction * (width - 10);
        y = max > min ? 5 + (max - price) / (max - min) * (height - 10) : height / 2;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
    }} />
    {p.prices.length > 1 && <View class="flex-row justify-between" style={{ direction: "ltr" }}>
      <Caption text={dateS(p.prices[0][0])} /><Caption text={dateS(p.prices.at(-1)![0])} />
    </View>}
    {history().map(point => <View class="flex-row flex-wrap justify-between gap-2">
      <Caption text={dateS(point[0])} /><Text class="text-sm text-foreground">{p.label(point[1])}</Text>
    </View>)}
    {limit() < p.prices.length && <Action flat label={t("activity.more")} tap={() => limit.update(n => n + 20)} />}
  </View>;
}

function RegionWatch(p: WatchProps & { archived: boolean; details: boolean }) {
  const key = computed(() => p.id + "-" + p.market);
  const expanded = linkedSignal(() => { sessionEpoch(); key(); return false; });
  const editing = linkedSignal(() => { sessionEpoch(); key(); return false; });
  const prices = () => p.entry?.prices;
  const current = () => prices()?.at(-1);
  const low = computed(() => p.entry?.low ?? prices()?.reduce((a, b) => b[1] <= a[1] ? b : a, current()!));
  const days = () => {
    tick(); wakeCount();
    const localDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.max(0, (localDay(new Date()) - localDay(new Date(low()![0]))) / 86400000);
  };
  const currency = () => regions().get(p.market)!.currency;
  const targets = computed(() => [p.entry?.targetMinor != null && "≤ " + minorMoney(p.entry.targetMinor, currency(), "code"),
    p.entry?.discount != null && "≥ " + fmtPct(p.entry.discount)].filter(Boolean).join(" / "));
  const label = (amount: number) => formatMoney(amount, currency(), "code");
  return <View class="gap-1" testID={"watch-" + p.id + "-" + p.market}>
    <View class="flex-row flex-wrap items-center gap-2">
      <Text class="text-sm font-semibold text-foreground">{p.market}</Text>
      {p.entry?.unavailable ? <Caption text={t("market.unavailable")} /> : current() ? <>
        <Text class={!p.archived && alerts(p.entry) ? "text-sm text-primary font-bold" : "text-sm text-foreground"}>
          {((prices()?.at(-2)?.[1] ?? 0) > current()![1] ? label(prices()!.at(-2)![1]) + " ↓ " : "") + label(current()![1])}
        </Text>
        {p.entry?.original != null && <Caption text={fmtPct((current()![1] / p.entry.original - 1) * 100)} />}
      </> : <Caption text="—" />}
      {p.details && current() && <Action id={"history-" + p.id + (p.market === primaryMarket() ? "" : "-" + p.market)} flat active={expanded()}
        label={t("wish.history")} tap={() => expanded.set(!expanded())} />}
      {p.details && !p.archived && <Action id={"goal-" + key()} flat active={editing() || !!targets()} label={t("market.goal")} tap={() => editing.set(!editing())} />}
    </View>
    {p.details && !!low() && <Caption text={t("wish.low", { price: label(low()![1]), date: dateS(low()![0]), days: nf(days()) })} />}
    {!p.archived && p.entry?.pass && <View class="flex-row flex-wrap gap-2 items-center">
      <Text class={p.entry?.passAlert ? "text-sm font-bold text-primary" : "text-sm text-secondary-foreground"}>
        {t(p.entry?.passAlert ? "wish.newPass" : "wish.pass")}
      </Text>
      {p.entry?.passAlert && <Action flat icon="check" id={"pass-read-" + key()} label={t("wish.read")}
        tap={() => edit("wish", { id: p.id, market: p.market, dismissPass: true })} />}
    </View>}
    {!p.archived && (p.details || alerts(p.entry)) && !!targets() && <Text class={alerts(p.entry) ? "text-sm text-primary" : "text-sm text-secondary-foreground"}>
      {(alerts(p.entry) ? t("market.reached") + " · " : "") + targets()}
    </Text>}
    {!!p.entry?.checked && <Caption text={t("store.updated", { date: dateS(p.entry.checked, { dateStyle: "medium", timeStyle: "short" }) })} />}
    {p.details && editing() && !p.archived && <GoalForm id={p.id} market={p.market} entry={p.entry} done={() => editing.set(false)} />}
    {p.details && expanded() && current() && <PriceChart id={key()} prices={prices()!} label={label} />}
  </View>;
}

function WishRow(p: { id: string; item: Wish }) {
  const id = computed(() => p.id);
  const archived = computed(() => !!p.item.archived);
  const expanded = linkedSignal(() => { sessionEpoch(); id(); return false; });
  return <View class="gap-2 py-3 border-t border-border" testID={"watch-" + p.id}>
    <View class="flex-row flex-wrap items-center gap-2">
      <Button class="flex-1 min-w-32 flex-row items-center gap-2 rounded py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        accessibilityLabel={t("app.details") + " · " + p.item.title}
        testID={"watch-open-" + p.id} onPress={() => previewProduct({ id: p.id, title: p.item.title, platforms: [], store: true })}>
        <Text class="shrink text-base font-semibold text-foreground">{p.item.title}</Text>
        <Icon name="right" />
      </Button>
      <Action flat id={"watch-manage-" + p.id} active={expanded()} label={t(expanded() ? "details.less" : "details.more")}
        hint={t(expanded() ? "details.less" : "details.more") + " · " + p.item.title} tap={() => expanded.set(!expanded())} />
    </View>
    {expanded() && <View class="flex-row flex-wrap items-center gap-2">
      <Action flat id={"wish-archive-" + p.id} label={t(p.item.archived ? "wish.resume" : "wish.archive")}
        tap={() => edit("wish", { id: p.id, archived: !p.item.archived })} />
      <WishButton id={p.id} title={p.item.title} removeArchived />
      <Membership id={id()} />
    </View>}
    <Each of={archived() ? Object.keys(p.item.regions) : favorites()}>
      {market => <RegionWatch id={id()} market={market()} entry={p.item.regions[market()]} archived={archived()} details={expanded()} />}
    </Each>
  </View>;
}

export function Wishlist() {
  const selected = linkedSignal(() => { sessionEpoch(); return ""; });
  const archived = linkedSignal(() => { sessionEpoch(); return false; });
  const query = linkedSignal(() => { sessionEpoch(); return ""; });
  const name = computed(() => Object.hasOwn(wishLists(), selected()) ? selected() : "");
  const archiveCount = computed(() => rows().reduce((n, row) => n + Number(!!row.item.archived), 0));
  const members = computed(() => name() ? new Set(wishLists()[name()].ids) : undefined);
  const grouped = computed(() => {
    const group = members(), showArchived = archived();
    return rows().filter(row => !!row.item.archived === showArchived && (!group || group.has(row.id)))
      .sort((a, b) => Number(b.alert) - Number(a.alert) || b.latest - a.latest);
  });
  const visible = computed(() => {
    const term = query().trim().toLocaleLowerCase();
    return term ? grouped().filter(row => row.item.title.toLocaleLowerCase().includes(term)) : grouped();
  });
  const hasRows = computed(() => visible().length > 0);
  return <View class="rounded-lg bg-card p-4 gap-3" testID="wishlist">
    <View class="flex-row flex-wrap items-center gap-2">
      <Heading text={t("wish.title")} />
      <View class="flex-1" />
      {(archived() || archiveCount() > 0) && <Action id="wish-archived" flat active={archived()}
        label={t("wish.archived") + " · " + nf(archiveCount())} tap={() => archived.set(!archived())} />}
      <Action label={t("leaving.refresh")} id="wish-refresh" icon="sync" disabled={!active() || refresh.loading()}
        tap={() => refresh.refetch()} />
    </View>
    <Caption text={t(archived() ? "wish.archiveHelp" : "wish.info")} />
    <ListPicker name={name()} select={selected.set} />
    {!archived() && (grouped().length > 0 || !!name()) && <ShoppingTotal name={name()} rows={grouped()} />}
    {(grouped().length > 0 || !!query()) && <Field id="wish-query" label={t("filters.search")} value={query()} edit={query.set} />}
    {!online() ? <Caption text={t("leaving.offline")} /> : refresh.loading() ? <Caption text={t("store.loading")} /> :
      (refresh.error() || refresh() === false) && <Text role="alert" class="text-sm text-destructive">{t("wish.unavailable")}</Text>}
    {!hasRows() ? <View class="items-start gap-2">
      <Caption text={t(grouped().length && query().trim() ? "library.noMatches" : archived() ? "noData" : name() ? "wish.assign" : "wish.empty")} />
      {!!query().trim() && <Action id="wish-clear-query" label={t("filters.clear")} tap={() => query.set("")} />}
      {!grouped().length && ((name() || archived()) ? <Action label={t("views.all")} tap={() => { selected.set(""); archived.set(false); }} /> :
        <Action id="wish-find-games" label={t("discover.search")} tap={() => discoverySection.set("search")} />)}
    </View> : <List viewport="parent" each={visible()} keyExtractor={row => row.id} estimatedItemSize={196}>
      {row => <WishRow id={row().id} item={row().item} />}
    </List>}
  </View>;
}
