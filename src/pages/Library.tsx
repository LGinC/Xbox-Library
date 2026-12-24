import { token, computed, Image, List, signal, Text, View, windowSize, type InputRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { fmtMin, genreName, nf } from "../core/i18n.js";
import { byId, filters, games, index, page, query, rows, state, stats, type Game } from "../core/state";
import { Action, Caption, Choice, compact, Field, primary, Icon, Meter, pad, wide } from "../ui/controls";
import { details, preference, resetFilters, show, switchPage, toggle } from "../store";
import lookout from "../../assets/lookout.png";

import { Cover, hours, Score } from "../components/Game";
const sortLabels = {
  user: "user", meta: "meta", name: "title", userCount: "votes", year: "year", hltb: "length",
  mine: "playtime", mine_rating: "rating", acquired: "acquired", lastPlayed: "lastPlayed",
} as const;

function Today() {
  const seed = signal<number | null>(null);
  const choice = computed(() => games()[index().today(seed())!]);
  const anniversary = () => byId().get(stats().anniversary || "");
  return <View class="flex-row gap-5 h-[142px]">
    <View class="flex-1 rounded-lg overflow-hidden bg-banner justify-center px-6">
      <Image src={lookout} class="absolute inset-0 w-full h-full" style={{ objectFit: "cover", objectPosition: "40% 52%" }} />
      <View class="gap-1.5 items-start" style={{ width: "45%" }}>
        <Text class="text-sm font-semibold text-primary">{t("today")}</Text>
        <Button onPress={() => details(choice())} class="hover:opacity-75 focus-visible:ring-2 focus-visible:ring-ring">
          <Text class="text-xl font-bold text-foreground line-clamp-1">{choice()?.title || ""}</Text>
        </Button>
        <View class="flex-row gap-2 items-center">
          <Action primary label={t("see")} tap={() => details(choice())} />
          <Action icon="sync" iconOnly flat label={t("home.next")} tap={() => seed.set(Math.random())} />
        </View>
      </View>
    </View>
    <View class="w-[32%] rounded-lg bg-card px-5 justify-center gap-3">
      <View class="flex-row items-center gap-2">
        <Icon name="flag" color={primary} />
        <Text class="flex-1 text-sm text-foreground font-semibold">{t("monthly")}</Text>
        <Text class="text-base font-semibold text-foreground">{stats().month} / {state().settings.goal}</Text>
      </View>
      <Meter fraction={stats().month / state().settings.goal} />
      <Text class="text-sm text-muted-foreground line-clamp-2">
        {anniversary() ? t("flashback", { title: anniversary()!.title }) : t("fact", { played: stats().played, achievements: stats().unlocked })}
      </Text>
    </View>
  </View>;
}

function Later(p: { game: Game }) {
  const active = () => !!p.game.mark?.later;
  return <Action icon="heart" flat iconOnly active={active()} label={t(active() ? "later.remove" : "later.add")}
    id={"later-" + p.game.id} tap={() => toggle(p.game, "later")} />;
}

function Item(p: { g: Game; grid: boolean; size: number }) {
  const m = () => p.g.score ?? {};
  const mk = () => p.g.mark ?? {};
  const name = () => p.g.title;
  const subtitle = () => {
    return [p.g.year, m().genres?.slice(0, 2).map(genreName).join(" / "), p.g.gamePass ? "Game Pass" : null,
      mk().rating ? "★ " + mk().rating : "", mk().note ? t("library.note") : ""].filter(Boolean).join("  ·  ") ||
      (p.g.played ? t("app.played") : t("app.notPlayed"));
  };
  return p.grid ? <View class="p-2 gap-1">
    <Button accessibilityLabel={name()} testID={"game-" + p.g.id} onPress={() => details(p.g)}
        class="rounded-md gap-2 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.g} height={p.size} />
      <Text class="font-semibold text-base text-foreground line-clamp-1">{name()}</Text>
    </Button>
    <View class="flex-row items-center gap-3">
      <Score n={m().user} />
      {!compact() && <Caption text={hours(p.g.hours)} />}
      <View class="flex-1" />
      <Later game={p.g} />
    </View>
  </View> : <View class="flex-row items-center border-b border-divider h-[74px]">
    <Button accessibilityLabel={name()} testID={"game-" + p.g.id} onPress={() => details(p.g)}
        class="flex-row items-center h-full flex-1 hover:bg-card rounded-md focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.g} height={50} width={62} />
      <View class="flex-1 gap-1 pl-4 pr-3">
        <Text class="text-[15px] font-semibold text-foreground line-clamp-1">{name()}{p.g.sus ? "  ≈" : ""}</Text>
        <Text class="text-[13px] text-muted-foreground line-clamp-1">{subtitle()}</Text>
      </View>
      <View class="gap-0.5" style={{ width: compact() ? 72 : 100 }}>
        <Score n={m().user} />
        {(m().userCount ?? 0) > 0 && <Text class="text-xs text-muted-foreground">{nf(m().userCount)}</Text>}
      </View>
      {!compact() && <View class="w-[96px]"><Score n={m().meta} critic /></View>}
      {!compact() && <View class="w-[104px] gap-0.5">
        <Text class="text-sm text-foreground">{hours(p.g.hours)}</Text>
        {wide() && <Text class="text-xs text-muted-foreground">{hours(p.g.length?.full)}</Text>}
      </View>}
      {wide() && <View class="w-[140px] pr-6 gap-2">
        <Text class="text-sm text-foreground">{fmtMin(p.g.minutes) || (p.g.played ? t("app.played") : t("app.notPlayed"))}</Text>
        {p.g.progress != null && <Meter fraction={p.g.progress! / 100} color={token("info")} />}
      </View>}
    </Button>
    <Later game={p.g} />
  </View>;
}

function LayoutButtons() {
  return <View class="flex-1 flex-row justify-end gap-1">
    {(["list", "grid"] as const).map(layout =>
      <Action icon={layout} id={layout} iconOnly label={t(layout === "list" ? "views.list" : "views.grid")}
        flat active={state().layout === layout} tap={() => preference("layout", layout)} />)}
  </View>;
}

export function Library(p: { input: (ref: InputRef) => void }) {
  const grid = () => state().layout === "grid";
  const count = () => Math.max(2, Math.floor((windowSize().width - 2 * pad()) / 204));
  const size = () => Math.round(((windowSize().width - 2 * pad()) / count() - 16) * 0.64);
  const sort = () => state().sort;
  const changeSort = (key: string, dir: string) => preference("sort", { key, dir });
  const labels = computed(() => Object.fromEntries(Object.entries(sortLabels).map(([key, s]) => [key, t(`sort.${s}`)])));
  const active = () => Object.values(filters()).some(v => v && v !== "0");
  return <View class="flex-1 pt-5" style={{ paddingHorizontal: pad() }}>
    {wide() && windowSize().height >= 680 && <Today />}
    <View class={compact() ? "flex-row flex-wrap items-center gap-1 pt-3" : "flex-row items-center gap-1 py-3"}>
      {["all", "played", "unplayed", "later"].map((view, i) =>
        <Action label={t((["views.all", "app.played", "app.notPlayed", "views.later"] as const)[i]) + "  " +
          [games().length, stats().played, games().length - stats().played, stats().later][i]}
          active={page() === view} flat tap={() => switchPage(view)} id={"tab-" + view} />)}
      {!compact() && <LayoutButtons />}
    </View>
    <View class={compact() ? "gap-2 py-3" : "flex-row gap-2 pb-3 items-center"}>
      <View class={compact() ? "flex-row gap-2 items-center" : "flex-1 flex-row gap-2 items-center"}>
        <View class="flex-1">
          <Field label={t("filters.search")} id="search" value={query()} edit={query.set} inputRef={p.input}
            hint={t("filters.search") + (compact() ? "" : "   /")} />
        </View>
        {(!!query() || active()) && <Action icon="close" iconOnly label={t("filters.clear")} tap={resetFilters} />}
        <Action icon="filter" iconOnly={compact()} label={t("chooseFilter")} active={active()} tap={() => show("filters")} id="filters" />
      </View>
      <View class="flex-row gap-2 items-center">
        <Choice label={t("sort.label")} options={labels()} value={sort().key}
          width={Math.min(176, Math.max(96, windowSize().width - 2 * pad() - 150))}
          change={v => changeSort(v, v === "name" ? "asc" : "desc")} />
        <Action label={sort().dir === "desc" ? "↓" : "↑"} hint={t("sort.direction")} id="direction" tap={() => changeSort(sort().key, sort().dir === "desc" ? "asc" : "desc")} />
        {compact() && <LayoutButtons />}
      </View>
    </View>
    {!grid() && <View class="flex-row py-2 border-b border-border items-center">
      <Text class="text-sm flex-1 text-muted-foreground">{t("columns.game")}  ·  {rows().length}</Text>
      <View style={{ width: compact() ? 72 : 100 }}>
        {compact() ? <Text class="text-sm text-muted-foreground line-clamp-1">{t("sort.user")}</Text> : <Caption text={t("sort.user")} />}
      </View>
      {!compact() && <View class="w-[96px]"><Caption text={t("sort.meta")} /></View>}
      {!compact() && <View class="w-[104px]"><Caption text={t("app.length")} /></View>}
      {wide() && <View class="w-[140px]"><Caption text={t("app.playtime")} /></View>}
      <View class="w-[38px]" />
    </View>}
    <List each={rows()} numColumns={grid() ? count() : 1} estimatedItemSize={grid() ? size() + 96 : 74}
      class={rows().length ? "flex-1" : "hidden"} testID="games">
      {g => <Item g={g()} grid={grid()} size={size()} />}
    </List>
    <View class={rows().length ? "hidden" : "flex-1 justify-center items-center gap-4"}>
      <Caption text={t(page() === "later" && !active() && !query() ? "later.empty" : "library.noMatches")} />
      <Action label={t("filters.clear")} tap={() => { resetFilters(); switchPage("all"); }} />
    </View>
  </View>;
}
