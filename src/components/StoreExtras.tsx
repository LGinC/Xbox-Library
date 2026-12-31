import { computed, locale, openUrl, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Storefront } from "xbox-native";
import { nf } from "../core/i18n.js";
import { catalogRequest } from "../services/products";
import { primaryMarket } from "../services/markets";
import { Editions } from "./Editions";
import { MarketComparison } from "./Markets";
import { attempt } from "../store";
import { Action, Caption, Meter } from "../ui/controls";

function Reviews(p: { id: string }) {
  const us = signal(false);
  const stars = signal(0);
  const list = computed(async ({ signal }) => catalogRequest(signal, token =>
    Storefront.reviews(token, p.id, us() ? "en" : locale(), stars())));
  const counts = () => list()?.stars ?? [];
  const total = computed(() => counts().reduce((sum, n) => sum + n, 0));
  return <View class="gap-2" testID="store-reviews">
    <View class="flex-row items-center flex-wrap gap-2">
      <Action active={!stars()} label={t("reviews.all")} tap={() => stars.set(0)} />
      {locale() !== "en" && <Action id="reviews-us" active={us()} label={t("store.title")} tap={() => us.set(!us())} />}
    </View>
    {list.loading() ? <Caption text={t("store.loading")} /> : list.error() ? <View class="items-start gap-2">
      <Caption text={t("store.failed")} /><Action label={t("details.retry")} tap={() => list.refetch()} />
    </View> : list() && <>
      {[5, 4, 3, 2, 1].map(n => <View class="flex-row items-center gap-2">
        <Action id={"reviews-star-" + n} flat active={stars() === n} label={nf(n) + " ★"} tap={() => stars.set(stars() === n ? 0 : n)} />
        <View class="flex-1"><Meter fraction={counts()[n - 1] / Math.max(total(), 1)} /></View>
        <Caption text={nf(counts()[n - 1])} />
      </View>)}
      <Caption text={t("reviews.helpful", { count: nf(list()!.total) })} />
      {list()!.reviews.map(row => <View class="border-t border-border pt-3 gap-1">
        <Text class="text-sm font-semibold text-primary">{nf(row.rating) + " ★  " + row.author}</Text>
        {!!row.heading && <Text class="text-base font-semibold text-foreground">{row.heading}</Text>}
        {!!row.body && <Text class="text-sm text-secondary-foreground">{row.body}</Text>}
      </View>)}
    </>}
  </View>;
}

type DisplayedInfo = { developer?: string | null; publisher?: string | null; website?: string | null };

function Support(p: { id: string } & DisplayedInfo) {
  const info = computed(async ({ signal }) => catalogRequest(signal, token => Storefront.support(token, p.id, locale(), primaryMarket())));
  return <View class="gap-2 items-start" testID="store-support">
    {info.loading() ? <Caption text={t("store.loading")} /> : info.error() ? <>
      <Caption text={t("store.failed")} /><Action label={t("details.retry")} tap={() => info.refetch()} />
    </> : info() && <>
      {info()!.developer && info()!.developer !== p.developer && <Caption text={t("details.developer") + " · " + info()!.developer} />}
      {info()!.publisher && info()!.publisher !== p.publisher && <Caption text={t("details.publisher") + " · " + info()!.publisher} />}
      {info()!.devices && <Caption text={t("arrivals.platforms", { platforms: info()!.devices! })} />}
      {info()!.playAnywhere && <Text class="text-sm text-primary">Xbox Play Anywhere</Text>}
      <View class="flex-row flex-wrap gap-2">
        {(["website", "support", "privacy"] as const).map(key => info()![key] && (key !== "website" || info()!.website !== p.website) &&
          <Action label={t(key === "website" ? "details.officialWebsite" : `reviews.${key}`) + " ↗"} tap={() => attempt(() => openUrl(info()![key]!))} />)}
      </View>
    </>}
  </View>;
}

export function StoreExtras(p: { id: string } & DisplayedInfo) {
  const tab = signal("");
  return <View class="gap-3">
    <View class="flex-row flex-wrap gap-2">
      {([["editions", "editions.title"], ["markets", "market.compare"], ["reviews", "reviews.title"], ["support", "reviews.info"]] as const)
        .map(([key, label]) => <Action id={"show-" + key} active={tab() === key} label={t(label)} tap={() => tab.set(tab() === key ? "" : key)} />)}
    </View>
    {tab() === "editions" && <Editions id={p.id} />}
    {tab() === "markets" && <MarketComparison id={p.id} />}
    {tab() === "reviews" && <Reviews id={p.id} />}
    {tab() === "support" && <Support id={p.id} developer={p.developer} publisher={p.publisher} website={p.website} />}
  </View>;
}
