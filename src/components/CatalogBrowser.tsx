import { computed, linkedSignal, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Discovery, type CatalogOffer, type RankingPage } from "xbox-native";
import { dateS, fmtMin, fmtPct, fmtRatio, nGames, nf } from "../core/i18n.js";
import { byId, games, index, ordersRevision, sameData, state } from "../core/state";
import { formatMoney, minorMoney } from "../services/money";
import { marketNames, primaryMarket } from "../services/markets";
import { catalogRequest } from "../services/products";
import { details, previewProduct } from "../store";
import { Action, Caption, Choice, compact, Heading } from "../ui/controls";
import { hours, Score } from "./Game";
import { WishButton } from "./Wishlist";

const size = 25;
function options(store: boolean): Record<string, string> {
  if (store) return {
    deals: t("discoverFeed.deals"), popular: t("discoverFeed.popular"),
    wishlisted: t("discoverFeed.wishlisted"), newest: t("discoverFeed.newest"),
  };
  return {
    recent: t("discoverFeed.recent"), popular: t("discoverFeed.popular"), dayOne: t("discoverFeed.dayOne"),
    console: t("genres.console") + " · " + t("views.all"), pc: "PC · " + t("views.all"), cloud: t("store.cloud"),
    ea: "EA Play", bethesda: "Bethesda", riot: "Riot Games", indie: t("genres.indie"), rpg: t("genres.role-playing"),
    strategy: t("genres.strategy"), family: t("genres.family"), simulation: t("genres.simulation"), sports: t("genres.sports"),
  };
}

export function CatalogBrowser(p: { section?: "pass" | "store" }) {
  const store = computed(() => p.section === "store");
  const enabled = computed(() => state().settings.online !== false);
  const key = linkedSignal<string>(() => store() ? "deals" : "recent");
  const ownership = signal("all"), mode = signal("");
  const refresh = signal(0);
  // Keep only public catalog data here. Account matches, marks and purchases always use the live index.
  const source = computed(() => ({
    key: key(), store: store(), enabled: enabled(), refresh: refresh(), market: primaryMarket(),
    pages: [] as (RankingPage & { offset: number; checkedAt: number })[],
    products: new Map<string, CatalogOffer>(),
  }));
  const rankingIndex = linkedSignal(() => { source(); return 0; });
  const passIndex = linkedSignal(() => { source(); ownership(); mode(); return 0; });
  const catalog = computed(async ({ signal }) => {
    const s = source();
    if (!s.enabled) return;
    if (!s.store) {
      const ids = await catalogRequest(signal, token => Discovery.pass(token, s.key));
      return { ids: [...new Set(ids)], checkedAt: Date.now(), page: undefined };
    }
    const i = rankingIndex();
    let page = s.pages[i];
    if (!page) {
      const previous = s.pages[i - 1];
      const result = await catalogRequest(signal, token => Discovery.browse(token, s.key, previous?.next ?? "", s.market));
      if (signal.aborted) return;
      if (result.next && s.pages.some(item => item.next === result.next)) throw new Error("Repeated ranking cursor");
      page = { ...result, offset: previous ? previous.offset + previous.count : 0, checkedAt: Date.now() };
      s.pages[i] = page;
    }
    return { ids: page.games.map(game => game.id), checkedAt: page.checkedAt, page };
  });
  const data = computed(() => catalog.loading() || catalog.error() ? undefined : catalog());
  const rows = computed(() => {
    const result = data();
    if (!result?.ids.length) return [];
    const { ids, page } = result;
    const links = index().leavingMatches(ids);
    const library = byId();
    return ids.map((id, i) => {
      const { gameId, base } = links[i];
      const game = gameId ? library.get(gameId) : undefined;
      const score = game?.score?.meta ?? (game?.score?.user ?? 0) * 10;
      const main = game?.length?.main;
      return { id, game, base, owned: game?.owned === true, score, main, offer: page?.games[i] };
    });
  });
  const stats = computed(() => {
    const list = rows();
    if (!list.length) return "";
    const matched = new Set<string>();
    let played = 0, owned = 0;
    for (const row of list) {
      if (row.game) matched.add(row.game.id);
      if (row.game?.played) played++;
      if (row.owned) owned++;
    }
    const ratio = (n: number, total: number) => fmtRatio(nf(n), nf(total)) + " (" + fmtPct(100 * n / total) + ")";
    return [nGames(list.length), t("export.columns.owned") + " " + nf(owned),
      t("overview.played") + " " + ratio(played, list.length),
      !store() && games().length > 0 && t("discoverFeed.coverage", { ratio: ratio(matched.size, games().length) }),
    ].filter(Boolean).join("  ·  ");
  });
  const filtered = computed(() => {
    const condition = ownership(), sort = mode();
    const list = rows().filter(row => (condition === "all" || row.owned === (condition === "owned")) &&
      (!sort || !row.game?.played) && (sort !== "picks" || row.score >= 80));
    if (sort === "picks") list.sort((a, b) => (a.main || Infinity) - (b.main || Infinity) || b.score - a.score);
    return list;
  });
  const passPages = computed(() => Math.max(1, Math.ceil(filtered().length / size)));
  const current = () => store() ? rankingIndex() : Math.min(passIndex(), passPages() - 1);
  const visible = computed(() => store() ? filtered() : filtered().slice(current() * size, (current() + 1) * size));
  const ids = computed(() => visible().map(row => row.id), { equals: sameData });
  const offers = computed(async ({ signal }) => {
    const s = source();
    if (!s.enabled || s.store || !ids().length) return;
    const missing = ids().filter(id => !s.products.has(id));
    if (missing.length) {
      const result = await catalogRequest(signal, token => Discovery.offers(token, missing, s.market));
      if (signal.aborted) return;
      for (const item of result) s.products.set(item.id, item);
    }
    return s.products;
  });
  const hasOrders = computed(() => state().orderCount > 0);
  const payments = computed(async () => {
    const revision = ordersRevision();
    if (!revision || !hasOrders() || !ids().length) return;
    const result = await Discovery.payments(revision, ids());
    return { revision, entries: new Map(result.map(item => [item.id, item])) };
  });
  const items = computed(() => {
    const page = data()?.page;
    const products = !page && !offers.loading() ? offers() : undefined;
    const paid = !payments.loading() && payments()?.revision === ordersRevision() ? payments()?.entries : undefined;
    return visible().map(row => {
      const item = row.offer ?? products?.get(row.id);
      const title = row.game?.title || item?.title || row.id;
      const payment = paid?.get(row.id);
      const price = item?.price;
      const delta = page && price && payment?.currency === price.currency ?
        price.currentMinor - payment.paidMinor : undefined;
      return { ...row, item, title, payment, delta, price, rank: page && item ? page.offset + item.position + 1 : 0 };
    });
  });
  const pending = () => catalog.loading() || (!store() && offers.loading());
  const failed = computed(() => catalog.error() || (!store() && offers.error()));
  const partial = computed(() => store() ? data()?.page?.partial : items().some(row => !row.item));
  const next = computed(() => store() ? !!data()?.page?.next : current() + 1 < passPages());
  const heading = computed(() => (store() ? "" : t("device.gamePass") + " · ") + marketNames()[primaryMarket()]);
  const prefix = () => store() ? "ranking-" : "pass-";
  function retry() {
    if (catalog.error()) catalog.refetch();
    else if (!store() && (offers.error() || partial())) offers.refetch();
    else if (payments.error()) payments.refetch();
    else refresh.set(refresh() + 1);
  }
  return <View class={compact() ? "rounded-lg bg-card p-3 gap-3" : "rounded-lg bg-card p-5 gap-3"} testID={prefix() + "catalog"}>
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Heading text={heading()} />
      <Action id={prefix() + "refresh"} icon="sync" label={t(failed() || payments.error() ? "details.retry" : "leaving.refresh")}
        disabled={!enabled() || pending()} tap={retry} />
    </View>
    <Caption text={t(store() ? "discoverFeed.storeScope" : "discoverFeed.passScope")} />
    <View class="flex-row flex-wrap items-center gap-2">
      <Choice id={prefix() + "feed"} label={heading()} options={options(store())} value={key()} width={218} change={value => key.set(value)} />
      <Choice id={prefix() + "ownership"} label={t("filters.ownership")} value={ownership()} change={value => ownership.set(value)}
        options={{ all: t("views.all"), owned: t("filters.owned"), hide: t("discoverFeed.hideOwned") }} />
      <Action id={prefix() + "unplayed"} label={t("app.notPlayed")} active={mode() === "unplayed"}
        tap={() => mode.set(mode() === "unplayed" ? "" : "unplayed")} />
      <Action id={prefix() + "picks"} label={t("discoverFeed.picks")} active={mode() === "picks"}
        tap={() => mode.set(mode() === "picks" ? "" : "picks")} />
    </View>
    {mode() === "picks" && <Caption text={t("discoverFeed.criteria")} />}
    {!enabled() ? <Caption text={t("leaving.offline")} /> : <>
      {data() && <Caption text={t("leaving.updated", { date: dateS(data()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />}
      {!!stats() && <Caption text={stats()} />}
      {pending() ? <Caption text={t("leaving.loading")} /> : failed() ?
        <Text role="alert" class="text-sm text-destructive">{t("leaving.failed")}</Text> : data() && <>
          {(partial() || payments.error()) && <Caption text={t("arrivals.partial")} />}
          {!items().length && <Caption text={t("library.noMatches")} />}
          {items().map(row => <View class="flex-row flex-wrap items-center gap-2 py-2 border-t border-border" testID={prefix() + row.id}>
            <Button class="flex-1 min-w-32 items-start gap-1 py-1 focus-visible:ring-2 focus-visible:ring-ring"
              accessibilityLabel={row.title} testID={prefix() + "open-" + row.id}
              onPress={() => row.game ? details(row.game) : previewProduct({ id: row.id, title: row.title, platforms: row.item?.platforms ?? [] })}>
              <Text class="text-sm font-semibold text-foreground">{(row.rank ? "#" + nf(row.rank) + "  " : "") + row.title}</Text>
              <View class="flex-row flex-wrap items-center gap-2">
                {row.price && <Text class="text-sm font-semibold text-foreground">{formatMoney(row.price.current, row.price.currency, "code")}</Text>}
                {row.price?.discount != null && <Text class="text-sm font-bold text-primary">{fmtPct(row.price.discount)}</Text>}
                {row.owned && <Caption text={t("export.columns.owned")} />}
                {row.base && <Caption text={t("leaving.baseMatch")} />}
                {row.game && <Caption text={fmtMin(row.game.minutes) || t(row.game.played ? "app.played" : "app.notPlayed")} />}
                {row.game?.score?.meta != null ? <><Caption text="MC" /><Score n={row.game.score.meta} critic /></> :
                  row.game?.score?.user != null && <><Caption text={t("filters.score")} /><Score n={row.game.score.user} /></>}
                {!!row.main && <Caption text={"HLTB · " + hours(row.main)} />}
              </View>
              {row.payment && <Caption text={t("details.purchasePrice") + "  " + minorMoney(row.payment.paidMinor, row.payment.currency, "code") +
                (row.delta != null ? "  ·  Δ " + (row.delta > 0 ? "+" : "") + minorMoney(row.delta, row.payment.currency) : "")} />}
              {!!row.item?.platforms.length && <Caption text={row.item.platforms.join(" · ")} />}
            </Button>
            <WishButton id={row.id} title={row.title} />
          </View>)}
        </>}
      {(current() > 0 || next()) && <View class="flex-row flex-wrap justify-center items-center gap-3">
        <Action id={prefix() + "previous"} label={t("discoverFeed.previous")} disabled={pending() || current() === 0}
          tap={() => (store() ? rankingIndex : passIndex).set(current() - 1)} />
        <Caption text={store() ? nf(current() + 1) : fmtRatio(nf(current() + 1), nf(passPages()))} />
        <Action id={prefix() + "next"} label={t("discoverFeed.next")} disabled={pending() || !next()}
          tap={() => (store() ? rankingIndex : passIndex).set(current() + 1)} />
      </View>}
    </>}
  </View>;
}
