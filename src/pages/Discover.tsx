import { computed, Scroll, signal, View } from "nsh";
import { t } from "nsh/i18n";
import { nf } from "../core/i18n.js";
import { state } from "../core/state";
import { discoveryPassTab as tab, discoverySection as section, sessionEpoch } from "../store";
import { Action, Choice, compact, Heading, pad } from "../ui/controls";
import { Arrivals } from "../components/Arrivals";
import { Leaving } from "../components/Leaving";
import { CatalogBrowser } from "../components/CatalogBrowser";
import { StoreSearch } from "../components/StoreSearch";
import { drops, Wishlist } from "../components/Wishlist";

function GamePass(p: { active: boolean }) {
  const platform = signal("all");
  const visited = computed<string[]>(previous => previous?.includes(tab()) ? previous : [...(previous ?? []), tab()]);
  return <View class="flex-1 gap-3">
    <View class="flex-row flex-wrap items-center gap-2">
      {([["catalog", "discover.catalog"], ["arrivals", "arrivals.title"], ["leaving", "leaving.title"]] as const).map(([key, label]) =>
        <Action id={"pass-tab-" + key} active={tab() === key} label={t(label)} tap={() => tab.set(key)} />)}
      <Choice id="pass-platform" label={t("filters.device")} value={platform()} change={platform.set}
        options={{ all: t("filters.allDevices"), console: "Xbox", pc: "PC" }} />
    </View>
    <Each of={["catalog", "arrivals", "leaving"]} key={name => name}>{name => {
      const opened = computed(() => visited().includes(name()));
      return <Scroll class={tab() === name() ? "flex-1" : "hidden"} testID={"pass-scroll-" + name()} contentStyle={{ paddingBottom: 32, gap: 16 }}>
        {opened() && (name() === "catalog" ? <CatalogBrowser section="pass" platform={platform()} active={p.active && tab() === name()} /> :
          name() === "arrivals" ? <Arrivals platform={platform()} active={p.active && tab() === name()} /> :
            <Leaving platform={platform()} active={p.active && tab() === name()} />)}
      </Scroll>;
    }}
    </Each>
  </View>;
}

export function Discover() {
  const account = computed(() => state().accountId);
  const visited = computed<{ account: string | null | undefined; epoch: number; names: string[] }>(previous => {
    const name = section();
    const current = account(), epoch = sessionEpoch();
    const names = previous?.account === current && previous?.epoch === epoch ? previous.names : [];
    return { account: current, epoch, names: names.includes(name) ? names : [...names, name] };
  });
  const tabs = () => ({ search: t("discover.search"), pass: t("device.gamePass"), store: t("discover.charts"),
    wishlist: t("wish.title") + (drops() ? " · " + nf(drops()) : "") });
  const hasPass = computed(() => visited().names.includes("pass"));
  return <View class="flex-1 gap-3" testID="discover-page" style={{ paddingHorizontal: pad(), paddingTop: compact() ? 8 : 16 }}>
    <Heading text={t("discover.title")} />
    <Scroll testID="discover-navigation" horizontal class="h-11 shrink-0" fadingEdgeLength={12} scrollsToTop={false}>
      <View class="flex-row gap-1">
        {Object.entries(tabs()).map(([name, label]) => <Action id={"discover-" + name} active={section() === name} flat
          label={label} tap={() => section.set(name)} />)}
      </View>
    </Scroll>
    {drops() > 0 && section() !== "wishlist" && <View class="items-start">
      <Action id="price-alert" icon="down" active label={t("wish.drops", { count: nf(drops()) })} tap={() => section.set("wishlist")} />
    </View>}
    <View class={section() === "pass" ? "flex-1" : "hidden"}>{hasPass() && <GamePass active={section() === "pass"} />}</View>
    <Each of={["search", "store", "wishlist"]} key={name => name}>{name => {
      const opened = computed(() => visited().names.includes(name()));
      return <Scroll class={section() === name() ? "flex-1" : "hidden"} testID={"discover-scroll-" + name()} contentStyle={{ paddingBottom: 32, gap: 16 }}>
        {opened() && (name() === "search" ? <StoreSearch /> : name() === "store" ? <CatalogBrowser section="store" active={section() === "store"} /> : <Wishlist />)}
      </Scroll>;
    }}
    </Each>
  </View>;
}
