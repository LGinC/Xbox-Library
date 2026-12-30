import { computed, openUrl, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Editions as StoreEditions, type EditionProduct } from "xbox-native";
import { dateS, fmtPct, fmtRatio, nf } from "../core/i18n.js";
import { libraryRevision, state } from "../core/state";
import { compareEditions } from "../services/editions";
import { marketNames, primaryMarket, storeUrl } from "../services/markets";
import { minorMoney } from "../services/money";
import { catalogRequest } from "../services/products";
import { attempt, sessionEpoch } from "../store";
import { Action, Caption, Heading, Meter } from "../ui/controls";

function StoreItem(p: { item: EditionProduct; currency: string; kind: string; added?: boolean; main?: boolean }) {
  const label = computed(() => [p.kind, p.added && t("editions.added"),
    p.item.owned == null ? t("arrivals.unknown") : t(p.item.owned ? "export.columns.owned" : "editions.missing"),
    p.item.priceMinor == null ? t("store.price") + ": —" : minorMoney(p.item.priceMinor, p.currency, "code")]
    .filter(Boolean).join("  ·  "));
  const platforms = computed(() => t("arrivals.platforms", { platforms: p.item.platforms.join(" · ") || "—" }));
  return <Button class="gap-1 py-1 rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    testID={p.main ? "edition-store-" + p.item.id : undefined}
    accessibilityLabel={[t("app.xboxStore"), p.item.title, label(), platforms()].join(" · ")}
    onPress={() => attempt(() => openUrl(storeUrl(p.item.id)))}>
    <Text class={p.main ? "text-base font-semibold text-primary" : "text-sm font-semibold text-foreground"}>{p.item.title + " ↗"}</Text>
    <Text class="text-sm text-foreground">{label()}</Text>
    <Caption text={platforms()} />
  </Button>;
}

function Contents(p: { items: EditionProduct[]; added?: EditionProduct[]; currency: string; title: string }) {
  const expanded = signal(false);
  const visible = computed(() => expanded() ? p.items : p.items.slice(0, 4));
  return <View class="gap-1 rounded-md bg-secondary p-3">
    <Text class="text-sm font-semibold text-foreground">{p.title}</Text>
    {visible().map(item => <StoreItem item={item} currency={p.currency} added={p.added?.includes(item)}
      kind={item.kind === "Game" ? t("columns.game") : item.kind === "Durable" ? "DLC" : ""} />)}
    {p.items.length > 4 && <View class="items-start">
      <Action label={t(expanded() ? "details.less" : "details.more")} tap={() => expanded.set(!expanded())} />
    </View>}
  </View>;
}

export function Editions(p: { id: string }) {
  const online = computed(() => state().settings.online !== false);
  const source = computed(() => ({ id: p.id, market: primaryMarket(), revision: libraryRevision(), epoch: sessionEpoch() }));
  const request = computed(async ({ signal }) => {
    const key = source();
    if (!online() || !key.revision) return;
    const report = await catalogRequest(signal, token => StoreEditions.compare(token, key.id, key.market, key.revision!));
    if (signal.aborted) return;
    return { key, report, ...compareEditions(report) };
  });
  const data = computed(() => !request.loading() && !request.error() && request()?.key === source() ? request() : undefined);
  const currency = () => data()!.report.currency;
  return <View testID="editions" class="rounded-lg bg-card p-3 gap-3">
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Heading text={t("editions.title")} />
      <Action id="editions-refresh" icon="sync" disabled={!online() || request.loading()}
        label={t(request.error() || data()?.report.partial ? "details.retry" : "leaving.refresh")} tap={() => request.refetch()} />
    </View>
    <Caption text={marketNames()[primaryMarket()]} />
    {!online() ? <Caption text={t("leaving.offline")} /> : request.loading() ? <Caption text={t("store.loading")} /> :
      request.error() ? <Text class="text-sm text-destructive" role="alert">{t("store.failed")}</Text> : data() && <>
        <Caption text={t("editions.scope")} />
        {data()!.report.partial ? <Caption text={t("arrivals.partial")} /> : data()!.cards.length === 1 &&
          <Caption text={t("editions.none")} />}
        {data()!.cards.map(card => <View class="gap-2 border-t border-border pt-2" testID={"edition-" + card.offer.id}>
          <StoreItem item={card.offer} main currency={currency()}
            kind={card.pack ? t("editions.pack") : card.bundled ? t("editions.bundle") : card.offer.kind === "Game" ?
              t("columns.game") : card.offer.kind === "Durable" ? "DLC" : ""} />
          {(card.duplicate || card.owned > 0) && <Text testID={"edition-warning-" + card.offer.id} class="text-sm font-semibold text-destructive">
            {t(card.duplicate ? "editions.duplicate" : "editions.overlap")}
          </Text>}
          {card.bundled && <>
            {card.complete && <>
              <Caption text={[t("export.columns.owned") + "  " + (card.known ? fmtRatio(nf(card.owned), nf(card.items.length)) : t("arrivals.unknown")),
                card.known && fmtPct(card.owned * 100 / card.items.length),
                card.added.length > 0 && t("editions.added") + "  " + nf(card.added.length)].filter(Boolean).join(" · ")} />
              {card.known && <Meter fraction={card.owned / card.items.length} />}
            </>}
            {card.compare && <View class="gap-1" testID={"edition-separate-" + card.offer.id}>
              <Text class="text-sm text-foreground">{t("editions.separate") + "  " + (card.separate == null ? "—" : minorMoney(card.separate, currency(), "code"))}</Text>
              {card.separate != null && card.offer.priceMinor != null && card.separate !== card.offer.priceMinor &&
                <Text class="text-sm font-semibold text-primary">{t(card.separate < card.offer.priceMinor ? "editions.saveSingle" : "editions.saveBundle",
                  { amount: minorMoney(Math.abs(card.separate - card.offer.priceMinor), currency(), "code") })}</Text>}
              {card.upgrade && <Text testID={"edition-upgrade-" + card.offer.id} class="text-sm font-semibold text-primary">
                {t("editions.upgrade") + "  " + card.upgrade.title + " · " + minorMoney(card.upgrade.priceMinor!, currency(), "code")}
              </Text>}
            </View>}
            <Contents title={t("editions.includes")} items={card.items} added={card.added} currency={currency()} />
          </>}
        </View>)}
        {!!data()!.extras.length && <Contents title={t("editions.other")} items={data()!.extras} currency={currency()} />}
        <Caption text={t("store.updated", { date: dateS(data()!.report.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />
      </>}
  </View>;
}
