import { token, computed, createAnimatedValue, List, locale, platform, safeArea, Scroll, signal, Text, View, windowSize, type InputRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Library as NativeLibrary } from "xbox-native";
import { dateS, fmtMin, fmtPct, genreName, nf } from "../core/i18n.js";
import { activeFilters, games, page, positions, query, results, rows, state, stats, type Game } from "../core/state";
import { Action, Caption, Choice, compact, Field, Meter, pad, wide } from "../ui/controls";
import { details, selected, show } from "../store";
import { preference, resetFilters, switchPage, toggle } from "../core/edits";
import { Home, smallScreen } from "../components/Home";
import { FilterChips } from "../components/SmartLists";
import { gameTags, matchTags } from "../services/labels";
import { Cover, hours, LanguageBadge, languageName, Score } from "../components/Game";

const mobile = !platform.desktop;
// Keep virtual rows on whole device pixels at 125% and 150% scaling.
const rowHeight = mobile ? 60 : 72;
// On phones, snap to pairs of columns so neither is cut off by the pinned title.
const columnWidth = 76;
const pairWidth = 2 * columnWidth;
const userWidth = () => mobile ? columnWidth : compact() ? 72 : 100;
const metaWidth = mobile ? columnWidth : 96;
const votesWidth = mobile ? columnWidth : 86;
const yearWidth = 64;
const lengthWidth = mobile ? pairWidth - yearWidth : 104;
const playtimeWidth = mobile ? pairWidth : 140;
const available = () => windowSize().width - safeArea().left - safeArea().right - 2 * pad();
const titleWidth = () => Math.min(284, Math.max(136, available() - pairWidth));
const tableWidth = () => titleWidth() + 4 * pairWidth;
// The native scroll offset is measured from the left, including in RTL layouts.
const origin = () => locale() === "ar" ? Math.max(0, tableWidth() - available()) : 0;
const offset = createAnimatedValue(0);
const pinned = computed(() => mobile ? {
  translate: offset.sub(origin()), backgroundColor: token("background"), zIndex: 1, alignSelf: "stretch",
} as const : undefined);
const tight = () => compact() || (mobile && windowSize().height < 500);
const sortLabels = {
  user: "user", meta: "meta", name: "title", userCount: "votes", year: "year", hltb: "length",
  mine: "playtime", mine_rating: "rating", acquired: "acquired", lastPlayed: "lastPlayed",
} as const;

function GameActions(p: { game: Game }) {
  const active = () => !!p.game.mark?.later;
  return <View class="flex-row">
    <Action icon="heart" flat iconOnly active={active()} label={t(active() ? "later.remove" : "later.add")}
      id={"later-" + p.game.id} tap={() => toggle(p.game, "later")} />
    <Action icon="more" flat iconOnly label={t("library.more")} id={"more-" + p.game.id}
      tap={() => { selected.set(p.game.id); show("gameMenu"); }} />
  </View>;
}

const expanded = () => mobile || windowSize().width >= 1120;

function Column(p: { sortKey: keyof typeof sortLabels; label: string; width?: number }) {
  const current = () => state().sort;
  const active = computed(() => current().key === p.sortKey);
  function sort() {
    const asc = active() ? current().dir === "desc" : p.sortKey === "name";
    preference("sort", { key: p.sortKey, dir: asc ? "asc" : "desc" });
  }
  return <Button testID={"sort-" + p.sortKey} onPress={sort} accessibilityLabel={p.label}
      class="min-h-9 py-1 pe-1 flex-row items-center gap-1 rounded hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
      style={p.width ? { width: p.width } : { flex: 1, ...pinned() }}>
    <Text class="shrink text-sm text-muted-foreground line-clamp-2">{p.label}</Text>
    {active() && <Text class="text-sm text-primary">{current().dir === "desc" ? "↓" : "↑"}</Text>}
    {mobile && p.sortKey === "name" && tableWidth() > available() && <Text class="ms-auto pe-2 text-muted-foreground">↔</Text>}
  </Button>;
}

function GameColumns(p: { g: Game }) {
  const m = () => p.g.score ?? {};
  return <>
    <View class="gap-0.5" style={{ width: userWidth() }}>
      <Score n={m().user} />
      {!expanded() && (m().userCount ?? 0) > 0 && <Text class="text-xs text-muted-foreground">{nf(m().userCount)}</Text>}
    </View>
    {!mobile && expanded() && <View style={{ width: votesWidth }}><Caption text={m().userCount ? nf(m().userCount) : "—"} /></View>}
    {(mobile || !compact()) && <View style={{ width: metaWidth }}><Score n={m().meta} critic /></View>}
    {mobile && <GameActions game={p.g} />}
    {mobile && <View style={{ width: votesWidth }}><Caption text={m().userCount ? nf(m().userCount) : "—"} /></View>}
    {expanded() && <View style={{ width: yearWidth }}><Caption text={String(p.g.year || "—")} /></View>}
    {(mobile || !compact()) && <View class="gap-0.5" style={{ width: lengthWidth }}>
      <Text class="text-sm text-foreground">{hours(p.g.hours)}</Text>
      {(mobile || wide()) && <Text class="text-xs text-muted-foreground">{hours(p.g.length?.full)}</Text>}
    </View>}
    {(mobile || wide()) && <View class="pe-6 gap-2" style={{ width: playtimeWidth }}>
      <Text class="text-sm text-foreground">{fmtMin(p.g.minutes) || (p.g.played ? t("app.played") : t("app.notPlayed"))}</Text>
      {p.g.progress != null && <Meter fraction={p.g.progress! / 100} color={token("info")} />}
    </View>}
  </>;
}

function Item(p: { g: Game; grid: boolean; size: number }) {
  const m = () => p.g.score ?? {};
  const mk = () => p.g.mark ?? {};
  const name = () => p.g.title;
  const label = () => p.g.supportedLanguage ? name() + " · " + languageName(p.g.supportedLanguage) : name();
  const subtitle = () => {
    return [!p.grid && expanded() ? "" : p.g.year, ...matchTags(p.g), ...gameTags(p.g), m().genres?.slice(0, 2).map(genreName).join(" / "),
      mk().rating ? "★ " + mk().rating : "", mk().note ? t("library.note") : ""].filter(Boolean).join("  ·  ") ||
      (p.g.played ? t("app.played") : t("app.notPlayed"));
  };
  return <>{p.grid ? <View class="p-2 gap-1">
    <Button accessibilityLabel={label()} testID={"game-" + p.g.id} onPress={() => details(p.g)}
        class="rounded-md gap-2 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.g} height={p.size} />
      {p.g.supportedLanguage && <View class="absolute top-2 start-2">
        <LanguageBadge id={"language-" + p.g.id} tag={p.g.supportedLanguage!} />
      </View>}
      <Text class="font-semibold text-base text-foreground line-clamp-1">{name()}</Text>
    </Button>
    <Text class="text-xs text-muted-foreground line-clamp-1">{subtitle()}</Text>
    <Text class="text-xs text-muted-foreground line-clamp-1">{[
      hours(p.g.hours), p.g.length?.full ? "100% " + hours(p.g.length.full) : "",
      fmtMin(p.g.minutes) || (p.g.lastPlayed ? dateS(p.g.lastPlayed) : ""), p.g.progress != null ? fmtPct(p.g.progress) : ""
    ].filter(Boolean).join("  ·  ")}</Text>
    <View class="flex-row items-center gap-1">
      <Score n={m().user} />
      <Score n={m().meta} critic />
      <View class="flex-1" />
      <GameActions game={p.g} />
    </View>
  </View> : <View class="flex-row items-center border-b border-divider" style={{ height: rowHeight }}>
    <Button accessibilityLabel={label()} testID={"game-" + p.g.id} onPress={() => details(p.g)}
        style={pinned()}
        class="flex-row items-center h-full flex-1 hover:bg-card rounded-md focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.g} height={mobile ? 42 : 50} width={mobile ? 46 : 62} />
      <View class={mobile ? "flex-1 gap-0.5 px-2" : "flex-1 gap-1 ps-4 pe-3"}>
        <Text class="text-[15px] font-semibold text-foreground line-clamp-1">{name()}{p.g.sus ? "  ≈" : ""}</Text>
        <View class="flex-row items-center gap-1.5">
          {p.g.supportedLanguage && <LanguageBadge id={"language-" + p.g.id} tag={p.g.supportedLanguage!} />}
          <Text class="shrink text-[13px] text-muted-foreground line-clamp-1">{subtitle()}</Text>
        </View>
      </View>
      {!mobile && <GameColumns g={p.g} />}
    </Button>
    {mobile ? <GameColumns g={p.g} /> : <GameActions game={p.g} />}
  </View>}</>;
}

// A short native List keeps only one screen ahead, less than a fast wheel movement.
function DesktopRows() {
  const buffer = 12;
  const first = signal(0);
  const count = computed(() => Math.ceil(windowSize().height / rowHeight) + 2 * buffer);
  const start = computed(() => Math.max(0, Math.min(first() - buffer, positions().length - count())));
  const visible = computed(() => {
    const all = games();
    return positions().slice(start(), start() + count()).map(i => all[i]);
  });
  return <Scroll class={positions().length ? "flex-1" : "hidden"} testID="games"
      contentStyle={{ height: positions().length * rowHeight, paddingTop: start() * rowHeight }}
      onScroll={e => {
        first.set(Math.floor(e.offset.y / rowHeight));
        NativeLibrary.scrolled();
      }}>
    <Each of={visible()} key={(_, i) => count() + ":" + (start() + i) % count()}>
      {game => <Item g={game()} grid={false} size={0} />}
    </Each>
  </Scroll>;
}

function LayoutButtons() {
  return <View class="flex-1 flex-row justify-end gap-1">
    {(["list", "grid"] as const).map(layout =>
      <Action icon={layout} id={layout} iconOnly label={t(layout === "list" ? "views.list" : "views.grid")}
        flat active={state().layout === layout} tap={() => preference("layout", layout)} />)}
  </View>;
}

function ViewTabs() {
  return <View class="flex-row items-center gap-1">
    {["all", "played", "unplayed", "later"].map((view, i) =>
      <Action label={t((["views.all", "overview.played", "overview.unplayed", "views.later"] as const)[i]) + "  " +
        [games().length, stats().played, games().length - stats().played, stats().later][i]}
        active={page() === view} flat tap={() => switchPage(view)} id={"tab-" + view} />)}
  </View>;
}

function TableHeader() {
  return <View class="flex-row border-b border-border items-center">
    <Column sortKey="name" label={t("columns.game") + "  ·  " + positions().length} />
    <Column sortKey="user" label={t("sort.user")} width={userWidth()} />
    {!mobile && expanded() && <Column sortKey="userCount" label={t("columns.votes")} width={votesWidth} />}
    {(mobile || !compact()) && <Column sortKey="meta" label={t("sort.meta")} width={metaWidth} />}
    {mobile && <View style={{ width: columnWidth }} />}
    {mobile && <Column sortKey="userCount" label={t("columns.votes")} width={votesWidth} />}
    {expanded() && <Column sortKey="year" label={t("columns.year")} width={yearWidth} />}
    {(mobile || !compact()) && <Column sortKey="hltb" label={t("app.length")} width={lengthWidth} />}
    {(mobile || wide()) && <Column sortKey="mine" label={t("app.playtime")} width={playtimeWidth} />}
    {!mobile && <View style={{ width: columnWidth }} />}
  </View>;
}

function GameList(p: { grid: boolean }) {
  const count = () => Math.max(2, Math.floor((windowSize().width - 2 * pad()) / 204));
  const size = () => Math.round(((windowSize().width - 2 * pad()) / count() - 16) * 0.64);
  return <List each={rows()} keyExtractor={game => game.id} numColumns={p.grid ? count() : 1} estimatedItemSize={p.grid ? size() + 136 : rowHeight}
      class="flex-1" testID="games" onScroll={() => NativeLibrary.scrolled()} scrollEventThrottle={64}>
    {g => <Item g={g()} grid={p.grid} size={size()} />}
  </List>;
}

function MobileTable() {
  offset.set(origin());
  return <Scroll horizontal testID="games-horizontal" scrollValue={offset} class="flex-1"
      snapToInterval={available() - titleWidth() === pairWidth ? pairWidth : 0}
      scrollsToTop={false} contentStyle={{ minWidth: tableWidth(), flexGrow: 1 }}>
    <TableHeader />
    <GameList grid={false} />
  </Scroll>;
}

export function Library(p: { input: (ref: InputRef) => void }) {
  const homeOpen = signal(false);
  const showHome = computed(() => !smallScreen() || homeOpen());
  const grid = computed(() => state().layout === "grid");
  const hasRows = computed(() => positions().length > 0);
  const sort = () => state().sort;
  const changeSort = (key: string, dir: string) => preference("sort", { key, dir });
  const labels = computed(() => Object.fromEntries(Object.entries(sortLabels).map(([key, s]) => [key, t(`sort.${s}`)])));
  const active = computed(() => activeFilters().length > 0);
  const canClear = computed(() => !!query() || active());
  return <View class={tight() ? "flex-1 pt-2" : "flex-1 pt-5"} style={{ paddingHorizontal: pad() }}>
    {showHome() && <Home closeMobile={() => homeOpen.set(false)} />}
    {compact() ? <Scroll horizontal class="h-10" fadingEdgeLength={12} scrollsToTop={false}>
      <ViewTabs />
    </Scroll> : <View class={tight() ? "flex-row items-center gap-1 pb-2" : "flex-row items-center gap-1 py-3"}>
      <ViewTabs />
      <LayoutButtons />
    </View>}
    <View class={compact() ? "gap-2 py-2" : "flex-row gap-2 pb-3 items-center"}>
      <View class={compact() ? "flex-row gap-2 items-center" : "flex-1 flex-row gap-2 items-center"}>
        <View class="flex-1">
          <Field label={t("filters.search")} id="search" value={query()} edit={query.set} inputRef={p.input}
            hint={t("filters.search") + (compact() ? "" : "   /")} />
        </View>
        {canClear() && <Action icon="close" iconOnly label={t("filters.clear")} tap={resetFilters} />}
        {!showHome() && <Action id="home-toggle" icon="pad" iconOnly label={t("home.show")} tap={() => homeOpen.set(true)} />}
        <Action icon="filter" iconOnly={compact()} label={t("chooseFilter")} active={active()} tap={() => show("filters")} id="filters" />
        <Action icon="more" iconOnly={compact()} label={t("library.tools")} tap={() => show("libraryTools")} id={games().length ? "library-tools" : undefined} />
      </View>
      <View class="flex-row gap-2 items-center">
        <Choice label={t("sort.label")} options={labels()} value={sort().key}
          width={Math.min(176, Math.max(96, windowSize().width - 2 * pad() - 150))}
          change={v => changeSort(v, v === "name" ? "asc" : "desc")} />
        <Action label={sort().dir === "desc" ? "↓" : "↑"} hint={t("sort.direction")} id="direction" tap={() => changeSort(sort().key, sort().dir === "desc" ? "asc" : "desc")} />
        {compact() && <LayoutButtons />}
      </View>
    </View>
    <FilterChips />
    {grid() ? hasRows() && <GameList grid /> : mobile ? hasRows() && <MobileTable /> : <>
      <TableHeader />
      <DesktopRows />
    </>}
    {hasRows() && !tight() && <View class="py-1">
      <Caption text={t("library.results", {
        count: positions().length, scores: results().scores, lengths: results().lengths, missing: results().missing,
      })} />
    </View>}
    <View class={hasRows() ? "hidden" : "flex-1 justify-center items-center gap-4"}>
      <Caption text={t(page() === "later" && !active() && !query() ? "later.empty" : "library.noMatches")} />
      <Action label={t("filters.clear")} tap={() => { resetFilters(); switchPage("all"); }} />
    </View>
  </View>;
}
