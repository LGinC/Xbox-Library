import { token, computed, List, platform, Scroll, signal, Text, View, windowSize, type InputRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Library as NativeLibrary } from "xbox-native";
import { dateS, fmtMin, fmtPct, genreName, nf } from "../core/i18n.js";
import { filters, games, page, positions, query, results, rows, state, stats, type Game } from "../core/state";
import { Action, Caption, Choice, compact, Field, Meter, pad, wide } from "../ui/controls";
import { details, preference, resetFilters, selected, show, switchPage, toggle } from "../store";
import { Home } from "../components/Home";
import { gameTags } from "../services/labels";
import { Cover, hours, LanguageBadge, languageName, Score } from "../components/Game";

// Keep virtual rows on whole device pixels at 125% and 150% scaling.
const rowHeight = 72;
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

const expanded = () => windowSize().width >= 1120;

function Column(p: { sortKey: keyof typeof sortLabels; label: string; width?: number }) {
  const current = () => state().sort;
  const active = computed(() => current().key === p.sortKey);
  function sort() {
    const asc = active() ? current().dir === "desc" : p.sortKey === "name";
    preference("sort", { key: p.sortKey, dir: asc ? "asc" : "desc" });
  }
  return <Button testID={"sort-" + p.sortKey} onPress={sort} accessibilityLabel={p.label}
      class="min-h-9 py-1 pe-1 flex-row items-center gap-1 rounded hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
      style={p.width ? { width: p.width } : { flex: 1 }}>
    <Text class="shrink text-sm text-muted-foreground line-clamp-2">{p.label}</Text>
    {active() && <Text class="text-sm text-primary">{current().dir === "desc" ? "↓" : "↑"}</Text>}
  </Button>;
}

function Item(p: { g: Game; grid: boolean; size: number }) {
  const m = () => p.g.score ?? {};
  const mk = () => p.g.mark ?? {};
  const name = () => p.g.title;
  const label = () => p.g.supportedLanguage ? name() + " · " + languageName(p.g.supportedLanguage) : name();
  const subtitle = () => {
    return [!p.grid && expanded() ? "" : p.g.year, ...gameTags(p.g), m().genres?.slice(0, 2).map(genreName).join(" / "),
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
        class="flex-row items-center h-full flex-1 hover:bg-card rounded-md focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.g} height={50} width={62} />
      <View class="flex-1 gap-1 ps-4 pe-3">
        <Text class="text-[15px] font-semibold text-foreground line-clamp-1">{name()}{p.g.sus ? "  ≈" : ""}</Text>
        <View class="flex-row items-center gap-1.5">
          {p.g.supportedLanguage && <LanguageBadge id={"language-" + p.g.id} tag={p.g.supportedLanguage!} />}
          <Text class="shrink text-[13px] text-muted-foreground line-clamp-1">{subtitle()}</Text>
        </View>
      </View>
      <View class="gap-0.5" style={{ width: compact() ? 72 : 100 }}>
        <Score n={m().user} />
        {!expanded() && (m().userCount ?? 0) > 0 && <Text class="text-xs text-muted-foreground">{nf(m().userCount)}</Text>}
      </View>
      {expanded() && <View class="w-[86px]"><Caption text={m().userCount ? nf(m().userCount) : "—"} /></View>}
      {!compact() && <View class="w-[96px]"><Score n={m().meta} critic /></View>}
      {expanded() && <View class="w-[64px]"><Caption text={String(p.g.year || "—")} /></View>}
      {!compact() && <View class="w-[104px] gap-0.5">
        <Text class="text-sm text-foreground">{hours(p.g.hours)}</Text>
        {wide() && <Text class="text-xs text-muted-foreground">{hours(p.g.length?.full)}</Text>}
      </View>}
      {wide() && <View class="w-[140px] pe-6 gap-2">
        <Text class="text-sm text-foreground">{fmtMin(p.g.minutes) || (p.g.played ? t("app.played") : t("app.notPlayed"))}</Text>
        {p.g.progress != null && <Meter fraction={p.g.progress! / 100} color={token("info")} />}
      </View>}
    </Button>
    <GameActions game={p.g} />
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

export function Library(p: { input: (ref: InputRef) => void }) {
  const grid = computed(() => state().layout === "grid");
  const hasRows = computed(() => positions().length > 0);
  const count = () => Math.max(2, Math.floor((windowSize().width - 2 * pad()) / 204));
  const size = () => Math.round(((windowSize().width - 2 * pad()) / count() - 16) * 0.64);
  const sort = () => state().sort;
  const changeSort = (key: string, dir: string) => preference("sort", { key, dir });
  const labels = computed(() => Object.fromEntries(Object.entries(sortLabels).map(([key, s]) => [key, t(`sort.${s}`)])));
  const active = computed(() => Object.values(filters()).some(v => v && v !== "0"));
  const canClear = computed(() => !!query() || active());
  return <View class="flex-1 pt-5" style={{ paddingHorizontal: pad() }}>
    {wide() && windowSize().height >= 680 && <Home />}
    <View class={compact() ? "flex-row flex-wrap items-center gap-1 pt-3" : "flex-row items-center gap-1 py-3"}>
      {["all", "played", "unplayed", "later"].map((view, i) =>
        <Action label={t((["views.all", "overview.played", "overview.unplayed", "views.later"] as const)[i]) + "  " +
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
        {canClear() && <Action icon="close" iconOnly label={t("filters.clear")} tap={resetFilters} />}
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
    {!grid() && <View class="flex-row border-b border-border items-center">
      <Column sortKey="name" label={t("columns.game") + "  ·  " + positions().length} />
      <Column sortKey="user" label={t("sort.user")} width={compact() ? 72 : 100} />
      {expanded() && <Column sortKey="userCount" label={t("columns.votes")} width={86} />}
      {!compact() && <Column sortKey="meta" label={t("sort.meta")} width={96} />}
      {expanded() && <Column sortKey="year" label={t("columns.year")} width={64} />}
      {!compact() && <Column sortKey="hltb" label={t("app.length")} width={104} />}
      {wide() && <Column sortKey="mine" label={t("app.playtime")} width={140} />}
      <View class="w-[76px]" />
    </View>}
    {platform.desktop && !grid() ? <DesktopRows /> :
      <List each={rows()} keyExtractor={game => game.id} numColumns={grid() ? count() : 1} estimatedItemSize={grid() ? size() + 136 : rowHeight}
        class={hasRows() ? "flex-1" : "hidden"} testID="games" onScroll={() => NativeLibrary.scrolled()} scrollEventThrottle={64}>
        {g => <Item g={g()} grid={grid()} size={size()} />}
      </List>}
    {hasRows() && !compact() && <View class="py-1">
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
