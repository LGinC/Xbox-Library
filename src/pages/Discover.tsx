import { computed, openUrl, Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Storefront } from "xbox-native";
import { dateS, nf } from "../core/i18n.js";
import { switchPage } from "../core/edits";
import { state } from "../core/state";
import { attempt, discoverySection as section } from "../store";
import { catalogRequest } from "../services/products";
import { Action, Caption, Choice, compact, Heading, pad } from "../ui/controls";
import { Arrivals } from "../components/Arrivals";
import { Leaving } from "../components/Leaving";
import { CatalogBrowser } from "../components/CatalogBrowser";
import { StoreSearch } from "../components/StoreSearch";
import { drops, Wishlist } from "../components/Wishlist";
import { Community, PlayerCard } from "../components/Social";
import { HistoryAudit } from "../components/HistoryAudit";
import { Hunter } from "../components/Hunter";
import { Series } from "../components/Series";
import { Installs } from "../components/Installs";

export function openDiscovery(name: string) {
  section.set(name);
  return switchPage("discover");
}

function Health() {
  const lang = computed(() => state().lang);
  const report = computed(async ({ signal }) => catalogRequest(signal, token => Storefront.health(token, lang())));
  return <View testID="health" class="rounded-lg bg-card p-4 gap-3">
    <View class="flex-row flex-wrap items-center gap-2">
      <Heading text={t("discover.health")} />
      <View class="flex-1" />
      <Action icon="sync" id="health-refresh" label={t("leaving.refresh")} disabled={report.loading()} tap={() => report.refetch()} />
    </View>
    {report.loading() ? <Caption text={t("leaving.loading")} /> : report.error() ?
      <Text role="alert" class="text-sm text-destructive">{t("discover.healthFailed")}</Text> : report() && <>
      <Text role="status" class={report()!.healthy ? "text-primary font-semibold" : "text-warning font-semibold"}>
        {t(report()!.healthy ? "discover.healthy" : "discover.outage")}
      </Text>
      <Caption text={t("leaving.updated", { date: dateS(report()!.updated, { dateStyle: "medium", timeStyle: "short" }) })} />
      {report()!.services.map(service => <View class="flex-row items-center gap-2 border-t border-border pt-2">
        <Text class="flex-1 text-sm text-foreground">{service.name}</Text>
        <Text class={service.issue ? "flex-1 text-end text-sm text-warning" : "text-sm text-primary"}>{service.issue || t("discover.operational")}</Text>
      </View>)}
    </>}
    <View class="items-start"><Action label={t("discover.health") + " ↗"} tap={() => attempt(() => openUrl("https://support.xbox.com/xbox-live-status"))} /></View>
  </View>;
}

export function Discover() {
  const online = computed(() => state().settings.online);
  const tabs = () => ({
    search: t("discover.search"), pass: t("device.gamePass"), arrivals: t("arrivals.title"), leaving: t("leaving.title"),
    store: t("discover.charts"), wishlist: t("wish.title") + (drops() ? " · " + nf(drops()) : ""),
    hunter: t("hunter.title"), series: t("series.title"),
    community: t("discover.community"), installs: t("installs.title"), history: t("historyAudit.title"), health: t("discover.health"),
  });
  return <View class="flex-1" testID="discover-page" style={{ paddingHorizontal: pad(), paddingTop: compact() ? 8 : 16 }}>
    {compact() ? <View class="flex-row items-center flex-wrap gap-2 justify-between">
      <Heading text={t("discover.title")} />
      <Choice id="discover-section" label={t("discover.title")} options={tabs()} value={section()} change={section.set} />
    </View> : <View class="flex-row flex-wrap gap-1">
      {Object.entries(tabs()).map(([name, label]) => <Action id={"discover-" + name} active={section() === name} flat
        label={label} tap={() => section.set(name)} />)}
    </View>}
    <Scroll class="flex-1" contentStyle={{ paddingTop: 16, paddingBottom: 32, gap: 16 }}>
      {drops() > 0 && section() !== "wishlist" && <View class="items-start">
        <Action id="price-alert" icon="down" active label={t("wish.drops", { count: nf(drops()) })} tap={() => section.set("wishlist")} />
      </View>}
      {section() === "wishlist" ? <Wishlist /> : section() === "installs" ? <Installs /> :
        section() === "hunter" ? <Hunter /> : section() === "series" ? <Series /> :
        !online() ? <Caption text={t("leaving.offline")} /> : <>
          {section() === "search" && <StoreSearch />}
          {section() === "pass" && <CatalogBrowser section="pass" />}
          {section() === "arrivals" && <Arrivals />}
          {section() === "leaving" && <Leaving />}
          {section() === "store" && <CatalogBrowser section="store" />}
          {section() === "community" && <><PlayerCard /><Community /></>}
          {section() === "history" && <HistoryAudit />}
          {section() === "health" && <Health />}
        </>}
    </Scroll>
  </View>;
}
