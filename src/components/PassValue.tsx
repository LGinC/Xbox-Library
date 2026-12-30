import { computed, effect, lifecycle, linkedSignal, signal, Text, View, wakeCount } from "nsh";
import { t } from "nsh/i18n";
import { PassValue as Native, type PassHistory, type PassOffer } from "xbox-native";
import { preference, unsaved } from "../core/edits";
import { dateS, fmtMin, fmtRatio, nGames, nf } from "../core/i18n.js";
import { byId, games, libraryRevision, ordersRevision, sameData, state } from "../core/state";
import { primaryMarket } from "../services/markets";
import { minorMoney } from "../services/money";
import { calendarDay, comparePlans, passGames, passTotals, periodStart, renewal, type PassBudget } from "../services/pass-value";
import { catalogRequest } from "../services/products";
import { busy, sessionEpoch } from "../store";
import { Action, Caption, compact, Field, Heading } from "../ui/controls";
import { localCurrency } from "../ui/currency";

const empty: PassHistory = { plays: [], charges: [], unresolvedRefunds: [], incomplete: 0 };
const defaults: PassBudget = { renewals: [], confirmed: [] };

export function PassValue() {
  const account = computed(() => sessionEpoch() + ":" + (state().accountId ?? ""));
  const budget = computed(() => state().settings.passBudget ?? defaults);
  const confirmed = computed(() => budget().confirmed, { equals: sameData });
  const fees = computed(() => budget().renewals, { equals: sameData });
  const days = signal(0);
  const clock = linkedSignal(() => { lifecycle(); wakeCount(); return Date.now(); });
  effect(() => {
    if (lifecycle() === "background") return;
    const midnight = new Date(clock());
    const timer = setTimeout(() => clock.set(Date.now()), midnight.setHours(24, 0, 0, 0) - Date.now());
    return () => clearTimeout(timer);
  });
  const today = computed(() => calendarDay(clock()));
  const period = computed(() => {
    account(); games(); today();
    const now = Date.now();
    return { revision: libraryRevision()!, orders: ordersRevision()!, start: periodStart(days(), now), now };
  });
  const history = computed(async () => {
    const p = period();
    return { period: p, report: await Native.history(p.revision, p.orders, p.start, p.now) };
  });
  const report = computed(() => history()?.period === period() ? history()!.report : empty);
  const totals = computed(() => passTotals(report(), fees(), period().start, period().now));
  const play = computed(() => passGames(report(), byId(), confirmed()));
  const costs = computed(() => Array.from(totals().amounts, ([currency, minor]) => {
    const { minutes, finished } = play();
    const money = (n: number) => Number.isFinite(n) ? minorMoney(n, currency, "code") : "—";
    return [money(minor), t("spending.perHour", { amount: minutes ? money(minor * 60 / minutes) : "—" }),
      t("pass.perFinish", { amount: finished ? money(minor / finished) : "—" })].join("  ·  ");
  }));
  const saving = signal(false);
  const locked = () => saving() || unsaved() || busy() === "profile" || history.loading() || !!history.error();
  async function save(next: PassBudget, done?: () => void) {
    if (locked()) return;
    saving.set(true);
    try { await preference("passBudget", next, done); }
    finally { saving.set(false); }
  }
  function toggle(id: string, remove: boolean) {
    const b = budget();
    void save({ ...b, confirmed: remove ? b.confirmed.filter(key => key !== id) : [...b.confirmed, id] });
  }
  const date = linkedSignal(() => { account(); return today(); });
  const fee = linkedSignal(() => { account(); return ""; });
  const currency = linkedSignal(() => { account(); return localCurrency(); });
  const entry = computed(() => renewal(date(), fee().trim(), currency()));
  const duplicate = computed(() => totals().orders.has(date()) || fees().some(r => r.date === date()));
  const renewals = computed(() => fees().slice().sort((a, b) => b.date.localeCompare(a.date)));
  const renewalLimit = linkedSignal(() => { account(); return 5; });
  function record() {
    const row = entry();
    if (row && !duplicate()) void save({ ...budget(), renewals: [...budget().renewals, row] }, () => fee.set(""));
  }

  const online = computed(() => state().settings.online);
  const ids = computed(() => {
    const products = new Set<string>();
    for (const { product } of play().included) if (/^[A-Z0-9]{12}$/.test(product)) products.add(product);
    return [...products];
  }, { equals: sameData });
  // Each click sends at most one Store batch. Any change to the selection cancels the old request.
  const source = computed(() => ({ account: account(), enabled: online(), market: primaryMarket(), ids: ids(), items: new Map<string, PassOffer>() }));
  const batch = linkedSignal(() => { source(); return -1; });
  const lookup = computed(async ({ signal }) => {
    const s = source(), offset = batch();
    if (offset < 0 || !s.enabled) return;
    const result = await catalogRequest(signal, token => Native.offers(token, s.ids.slice(offset, offset + 50), s.market));
    if (signal.aborted) return;
    if (!offset) s.items.clear();
    for (const item of result) s.items.set(item.id, item);
    return { source: s, next: offset + 50 };
  });
  const next = computed(() => lookup()?.source === source() && lookup()!.next < ids().length ? lookup()!.next : 0);
  const pc = linkedSignal(() => { account(); return false; });
  const plans = computed(() => {
    lookup();
    return comparePlans(play().included, source().items, pc());
  });
  const value = computed(() => Array.from(plans().prices, ([currency, minor]) =>
    Number.isSafeInteger(minor) ? minorMoney(minor, currency, "code") : "—").join("  ·  ") || "—");
  const limit = linkedSignal(() => { period(); return 12; });
  const paper = () => compact() ? "rounded-lg bg-card p-3 gap-3" : "rounded-lg bg-card p-5 gap-3";
  return <View class="gap-4" testID="pass-report">
    <View class={paper()}>
      <Heading text={t("pass.title")} />
      <View class="flex-row flex-wrap gap-2">
        {[0, 30, 90, 365].map(n => <Action id={"pass-period-" + n} active={days() === n} label={n ? t("pass.days", { days: n }) : t("pass.year")} tap={() => days.set(n)} />)}
      </View>
      <Caption text={dateS(period().start) + " – " + dateS(period().now)} />
      {history.error() ? <Action id="pass-retry" label={t("details.retry")} tap={() => history.refetch()} /> : history.loading() ? <Caption text="…" /> : <>
        <View class="flex-row flex-wrap gap-4">
          {[[t("overview.played"), nGames(play().played)], [t("app.playtime"), fmtMin(play().minutes) || "—"],
            [t("play.finished"), nGames(play().finished)]].map(([label, number]) => <View class="gap-1">
              <Caption text={label} /><Text class="text-xl text-foreground font-semibold">{number}</Text>
            </View>)}
        </View>
        <Caption text={t("spending.total")} />
        <Text testID="pass-cost" class="text-foreground font-semibold">{costs().join("\n") || "—"}</Text>
        {report().incomplete > 0 && <Caption text={t("spending.incomplete", { count: report().incomplete })} />}
        <Caption text={report().since ? t("activity.since", { date: dateS(report().since!) }) + " – " + dateS(report().until!) : t("activity.noTracking")} />
        <Caption text={t("pass.time")} />
      </>}
    </View>
    <View class={paper()}>
      <Heading text={t("pass.renewal")} />
      <Caption text={t("pass.billing")} />
      <View class="flex-row flex-wrap items-center gap-2">
        <View style={{ width: 146 }}><Field id="pass-date" label={t("pass.renewal")} hint="YYYY-MM-DD" max={10} value={date()} edit={date.set} /></View>
        <View style={{ width: 118 }}><Field id="pass-fee" label={t("pass.fee")} max={18} value={fee()} edit={fee.set} /></View>
        <View style={{ width: 90 }}><Field id="pass-currency" label={t("spending.currency")} max={3} value={currency()} edit={currency.set} /></View>
        <Action id="pass-save" label={t("common.save")} primary disabled={locked() || !entry() || duplicate() || renewals().length >= 500} tap={record} />
      </View>
      {!!fee() && !entry() && <Caption text={t("pass.invalid")} />}
      {duplicate() && <Caption text={t("pass.duplicate")} />}
      {renewals().slice(0, renewalLimit()).map(row => <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-foreground">{row.date} · {minorMoney(row.minor, row.currency, "code")}{totals().orders.has(row.date) ? " · " + t("views.orders") : ""}</Text>
        <Action flat danger id={"pass-delete-" + row.date} label={t("lists.delete")} hint={t("lists.delete") + " · " + row.date} disabled={locked()}
          tap={() => save({ ...budget(), renewals: budget().renewals.filter(r => r.date !== row.date) })} />
      </View>)}
      {renewals().length > renewalLimit() && <Action label={t("activity.more")} tap={() => renewalLimit.set(renewalLimit() + 10)} />}
    </View>
    <View class={paper()}>
      <Heading text={t("pass.check") + " · " + primaryMarket()} />
      <Caption text={t("pass.plans")} />
      <View class="flex-row flex-wrap items-center gap-2">
        <Action label="Xbox" id="pass-xbox" active={!pc()} tap={() => pc.set(false)} />
        <Action label="PC" id="pass-pc" active={pc()} tap={() => pc.set(true)} />
        <Action label={t(lookup.error() ? "details.retry" : next() ? "activity.more" : "leaving.refresh")} id="pass-check" icon="sync"
          disabled={!online() || !ids().length || lookup.loading()} tap={() => lookup.error() || batch() === next() ? lookup.refetch() : batch.set(next())} />
      </View>
      {!online() ? <Caption text={t("leaving.offline")} /> : lookup.loading() ? <Caption text={t("leaving.loading")} /> :
        !!lookup.error() && <Caption text={t("details.storeRefreshFailed")} />}
      <Caption text={t("pass.value", { ratio: fmtRatio(plans().priced, play().played) })} />
      <Text testID="pass-value" class="text-xl text-foreground font-semibold">{value()}</Text>
      {lookup()?.source === source() && source().items.size > 0 && <>
        <Text testID="pass-ultimate" class="text-foreground">{t("pass.ultimate")} · {plans().required.join(" · ") || "—"}</Text>
        {plans().coverage.map(row => <View class="gap-1">
          <Text class="font-semibold text-foreground">{row.tier} · {fmtRatio(row.covered, play().included.length)}</Text>
          {row.lost.length > 0 && <Caption text={t("pass.lost") + " · " + row.lost.join(" · ")} />}
        </View>)}
      </>}
      {plans().unknown.length > 0 && <Caption text={t("pass.unknown") + " · " + plans().unknown.slice(0, limit()).join(" · ")} />}
      {plans().unknown.length > limit() && <Action label={t("activity.more")} tap={() => limit.set(limit() + 12)} />}
    </View>
    <View class={paper()}>
      <Caption text={t("pass.source")} />
      {(["pending", "included", "owned"] as const).map(key => <View class="gap-2">
        <Heading text={t(key === "owned" ? "pass.owned" : key === "included" ? "device.gamePass" : "arrivals.unknown") + " · " + nf(play()[key].length)} />
        {play()[key].slice(0, limit()).map(row => <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
          <View class="gap-1" style={{ flexGrow: 1, flexBasis: 170, flexShrink: 1 }}>
            <Text class="text-foreground">{row.game.title}</Text>
            <Caption text={[row.played ? fmtMin(row.minutes) || "—" : t("play.playing"), row.finished && t("play.finished"), row.game.subscription === "GamesWithGold" && "Games with Gold"].filter(Boolean).join(" · ")} />
          </View>
          {key !== "owned" && !row.explicit && <Action id={"pass-confirm-" + row.id} label={t(key === "included" ? "common.undo" : "pass.confirm")}
            hint={t(key === "included" ? "common.undo" : "pass.confirm") + " · " + row.game.title} disabled={locked() || (key !== "included" && budget().confirmed.length >= 2000)}
            tap={() => toggle(row.id, key === "included")} />}
        </View>)}
        {play()[key].length > limit() && <Action label={t("activity.more")} tap={() => limit.set(limit() + 12)} />}
      </View>)}
    </View>
  </View>;
}
