import { computed, effect, linkedSignal, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Search, Series as Native } from "xbox-native";
import { preference, unsaved } from "../core/edits";
import { fmtMin, fmtPct, fmtRatio, nf } from "../core/i18n.js";
import { games, sameData, state } from "../core/state";
import { primaryMarket } from "../services/markets";
import { catalogRequest } from "../services/products";
import { collectionAdditions, product, release, seriesCatalog, seriesReport, suggestions, validText,
  type Member, type SeriesCatalog, type SeriesData, type Work } from "../services/series";
import { busy, confirmAction, details, previewProduct, sessionEpoch } from "../store";
import { Action, Caption, Choice, compact, Field, Heading, Meter, Sheet } from "../ui/controls";

function badges(entry?: Member) {
  const game = entry?.game;
  return [entry?.owned ? t("export.columns.owned") : t("editions.missing"),
    entry?.wish && t("wish.title"), game?.source === "manual" && t("series.manual"),
    game?.subscription === "GamePass" ? t("device.gamePass") : game?.subscription === "GamesWithGold" ? "Games with Gold" :
      game?.source === "xbox" && !game.owned && t("tag.history"),
    entry?.status ? t(`play.${entry.status}`) : game && t(game.played ? "app.played" : "play.new"),
    game?.completed && t("details.achievementComplete")].filter(Boolean).join(" · ");
}

// Never attach an autosuggestion implicitly, even if the Store returns just one product.
function StoreMatches(p: { title: string; choose: (id: string) => void }) {
  const platform = signal("Xbox");
  const matches = computed(async ({ signal }) => {
    const query = Array.from(p.title).slice(0, 100).join(""), device = platform();
    return catalogRequest(signal, token => Search.games(token, query, device));
  });
  return <View class="gap-2">
    <Choice label={t("filters.device")} value={platform()} options={{ Xbox: "Xbox", PC: "PC" }} change={platform.set} />
    {matches.loading() ? <Caption text={t("storeSearch.loading")} /> : matches.error() ?
      <Action label={t("details.retry")} tap={() => matches.refetch()} /> : !matches()?.length ? <Caption text={t("storeSearch.empty")} /> :
      matches()!.map(item => <View class="gap-1">
        <Text class="text-foreground">{item.title + " · " + item.id}</Text>
        <View class="flex-row flex-wrap gap-2">
          <Action id={"series-preview-" + item.id} label={t("app.xboxStore")}
            tap={() => previewProduct({ id: item.id, title: item.title, platforms: [item.platform] })} />
          <Action id={"series-link-" + item.id} label={t("storeSearch.select")} tap={() => p.choose(item.id)} />
        </View>
      </View>)}
  </View>;
}

function WorkEditor(p: { initial: Work; index: number; catalog: SeriesCatalog; works: Work[]; locked: boolean;
  save: (work: Work) => void; close: () => void }) {
  const title = signal(p.initial.title), date = signal(p.initial.date ?? "");
  const link = signal(p.initial.link ?? "");
  const draft = computed<Work>(() => ({ title: title().trim(), ...(date().trim() && { date: date().trim() }), ...(link() && { link: link() }) }));
  const current = computed(() => p.catalog.resolve(draft()));
  const duplicate = computed(() => {
    const work = draft(), title = work.title.toLowerCase(), year = work.date?.slice(0, 4), entry = current();
    return p.works.some((w, i) => i !== p.index && (
      w.title.toLowerCase() === title && w.date?.slice(0, 4) === year ||
      work.link && work.link !== "none" && work.link === w.link || !!entry && entry === p.catalog.resolve(w)));
  });
  const invalidDate = () => !!draft().date && !release(draft().date);
  const invalidLink = () => link().startsWith("p:") && !product(link().slice(2));
  const search = linkedSignal(() => title());
  const limit = linkedSignal(() => { search(); return 5; });
  const matches = computed(() => {
    const q = search().trim().toLowerCase();
    const found: Member[] = [];
    if (!q) return found;
    const max = limit();
    for (const e of p.catalog.entries) {
      if (e.title.toLowerCase().includes(q) || e.game?.name.toLowerCase().includes(q) || e.link.toLowerCase().includes(q)) {
        found.push(e);
        if (found.length > max) break;
      }
    }
    return found;
  });
  function bind(entry: Member) {
    if (!title().trim()) title.set(entry.title);
    link.set(entry.link);
    search.set("");
  }
  return <Sheet open title={t("series.work")} close={p.close} closeId="series-cancel">
    <Field id="series-title" label={t("export.columns.name")} value={title()} max={200} edit={title.set} />
    <Caption text={t("series.release") + " · YYYY / YYYY-MM-DD"} />
    <Field id="series-date" label={t("series.release")} hint={current()?.date ?? "YYYY-MM-DD"} value={date()} max={10} edit={date.set} />
    <Field id="series-product" label={t("series.product")} value={link().startsWith("p:") ? link().slice(2) : ""} max={12}
      edit={s => link.set(s.trim() ? "p:" + s.trim().toUpperCase() : "")} />
    <View class="flex-row flex-wrap gap-2">
      <Action id="series-auto" label={t("play.auto")} active={!link()} tap={() => link.set("")} />
      <Action id="series-unlink" label={t("series.unlink")} active={link() === "none"} tap={() => link.set("none")} />
    </View>
    <Caption text={current() ? current()!.title + " · " + badges(current()) : link().startsWith("g:") ? link().slice(2) : badges()} />
    <Field id="series-search" label={t("filters.search")} value={search()} edit={search.set} max={200} />
    {matches().slice(0, limit()).map((entry, i) => <View class="flex-row items-center gap-2">
      <View class="flex-1 gap-1"><Text class="text-foreground">{entry.title}</Text>
        <Caption text={[entry.date, entry.link.slice(2), badges(entry)].filter(Boolean).join(" · ")} /></View>
      <Action icon="check" iconOnly id={"series-bind-" + i} label={t("storeSearch.select") + " · " + entry.title}
        disabled={!validText(entry.link, 514)} tap={() => bind(entry)} />
    </View>)}
    {matches().length > limit() && <Action label={t("activity.more")} tap={() => limit.set(limit() + 10)} />}
    {(duplicate() || invalidDate() || invalidLink()) && <Text role="alert" class="text-sm text-destructive">
      {t(duplicate() ? "series.duplicate" : invalidDate() ? "series.release" : "series.product")}
    </Text>}
    <Action id="series-save" label={t("common.save")} primary tap={() => p.save(draft())}
      disabled={p.locked || duplicate() || !validText(draft().title, 200) || invalidDate() || invalidLink()} />
  </Sheet>;
}

export function Series() {
  const account = computed(() => sessionEpoch() + ":" + (state().accountId ?? ""));
  const groups = computed<SeriesData>(() => state().settings.series ?? [], { equals: sameData });
  const selected = linkedSignal(() => { account(); return ""; });
  const current = computed(() => groups().find(g => g.name === selected()) ?? groups()[0]);
  const wishes = computed(() => state().wishlist);
  const catalog = computed(() => seriesCatalog(games(), wishes()));
  const proposals = computed(() => suggestions(catalog().entries));
  const names = computed(() => new Set(groups().map(g => g.name.toLowerCase())));
  const total = computed(() => groups().reduce((n, g) => n + g.works.length, 0));
  const candidates = computed(() => proposals().filter(g => !names().has(g.name.toLowerCase())));
  const limit = linkedSignal(() => { account(); return 3; });
  const name = linkedSignal(() => { account(); return ""; });
  const rename = linkedSignal(() => { account(); current(); return false; });
  const saving = signal(false);
  const locked = () => saving() || unsaved() || busy() === "profile";
  const report = computed(() => seriesReport(current() ?? { name: "", works: [], story: false }, catalog()));
  const full = () => total() >= 2000 || current().works.length >= 250;
  const editor = linkedSignal<{ index: number; work: Work } | null>(() => { account(); current(); return null; });
  const created = linkedSignal(() => { account(); return ""; });
  effect(() => {
    if (!created() || current()?.name !== created()) return;
    editor();
    created.set("");
    editor.set({ index: 0, work: { title: "" } });
  });
  const seriesName = computed(() => current()?.name);
  const rows = linkedSignal(() => { account(); seriesName(); return 12; });
  async function save(next: SeriesData, done?: () => void) {
    if (locked()) return;
    const owner = account();
    saving.set(true);
    try { await preference("series", next, () => { if (owner === account()) done?.(); }); }
    finally { saving.set(false); }
  }
  function update(group: SeriesData[number], done?: () => void) {
    return save(groups().map(g => g === current() ? group : g), done);
  }
  function create(group: SeriesData[number]) {
    void save([...groups(), group], () => {
      selected.set(group.name);
      name.set("");
      if (!group.works.length) created.set(group.name);
    });
  }
  function submitName() {
    const value = name().trim();
    if (rename()) void update({ ...current(), name: value }, () => { selected.set(value); name.set(""); });
    else create({ name: value, story: false, works: [] });
  }
  async function remove(index?: number) {
    const owner = account(), group = current();
    if (!await confirmAction(t("lists.delete"), index == null ? group.name : group.works[index].title, t("lists.delete")) ||
        owner !== account() || current() !== group) return;
    if (index == null) void save(groups().filter(g => g !== group));
    else void update({ ...group, works: group.works.filter((_, i) => i !== index) });
  }
  function put(work: Work) {
    const works = current().works.slice();
    works[editor()!.index] = work;
    void update({ ...current(), works }, () => editor.set(null));
  }
  function move(index: number, to: number) {
    const works = current().works.slice();
    [works[index], works[to]] = [works[to], works[index]];
    void update({ ...current(), works });
  }
  const online = computed(() => state().settings.online);
  const language = computed(() => state().lang);
  const searching = linkedSignal(() => { account(); online(); language(); primaryMarket(); current(); return -1; });
  const igdb = Native.available();
  const lookup = linkedSignal(() => { online(); account(); seriesName(); return ""; });
  const results = computed(async ({ signal }) => {
    const query = lookup();
    if (!query || !online()) return;
    const items = await catalogRequest(signal, token => Native.collection(token, query));
    return { query, items };
  });
  const additions = computed(() => {
    const result = results();
    return result && result.query === lookup() ? collectionAdditions(current().works, result.items) : [];
  });
  const more = linkedSignal(() => { lookup(); return 8; });
  const card = () => compact() ? "rounded-lg bg-card p-3 gap-3" : "rounded-lg bg-card p-5 gap-3";
  return <View class="gap-4" testID="series-panel">
    <View class={card()}>
      <Heading text={t("series.title")} />
      <View class="flex-row items-center gap-2">
        <View class="flex-1"><Field id="series-name" label={t("series.name")} value={name()} max={80} edit={name.set} /></View>
        <Action id="series-create" label={t("common.save")} primary icon={rename() ? "save" : "plus"} iconOnly={compact()}
          disabled={locked() || !validText(name().trim(), 80) || names().has(name().trim().toLowerCase()) || !rename() && groups().length >= 100} tap={submitName} />
      </View>
      {rename() && <Action label={t("common.cancel")} tap={() => { rename.set(false); name.set(""); }} />}
      {current() && <View class="flex-row flex-wrap gap-2">
        <Choice id="series-select" label={t("series.title")} value={String(groups().indexOf(current()))}
          options={Object.fromEntries(groups().map((g, i) => [String(i), g.name]))} change={v => { name.set(""); selected.set(groups()[Number(v)].name); }} />
        <Action id="series-rename" label={t("series.edit")} tap={() => { rename.set(true); name.set(current().name); }} />
        <Action id="series-delete" label={t("lists.delete")} icon="close" iconOnly danger disabled={locked()} tap={() => remove()} />
      </View>}
      <Caption text={t("series.scope")} />
    </View>
    {current() && <View class={card()}>
      <Heading text={current().name} />
      <Text class="text-foreground font-semibold">{t("export.columns.owned") + "  " + fmtRatio(report().owned, report().count) +
        (report().count ? "  ·  " + fmtPct(100 * report().owned / report().count) : "")}</Text>
      <Meter fraction={report().owned / report().count} />
      <Caption text={[t("play.finished") + "  " + fmtRatio(report().finished, report().count), t("app.playtime") + "  " + (fmtMin(report().minutes) || "—"),
        t("activity.totalEarned") + "  " + nf(report().earned)].join("  ·  ")} />
      {report().next && <Text testID="series-next" class="text-primary font-semibold">{t("series.next") + " · " + report().next!.work.title}</Text>}
      <View class="flex-row flex-wrap gap-2">
        <Action id="series-release" active={!current().story} label={t("series.release")} disabled={locked() || !current().story} tap={() => update({ ...current(), story: false })} />
        <Action id="series-story" active={current().story} label={t("series.story")} disabled={locked() || current().story} tap={() => update({ ...current(), story: true })} />
        <Action id="series-add" icon="plus" primary label={t("manual")} disabled={locked() || full()}
          tap={() => editor.set({ index: current().works.length, work: { title: "" } })} />
        {igdb && online() && <Action id="series-igdb" label={t("series.igdb")} disabled={results.loading() || full()}
          tap={() => lookup() ? results.refetch() : lookup.set(current().name)} />}
      </View>
      {report().rows.slice(0, rows()).map(({ entry, work, index, duplicate, date }, i) => {
        const id = work.link?.startsWith("p:") ? work.link.slice(2) : entry?.wish || product(entry?.game?.productId);
        return <View class="gap-2 border-t border-border pt-3" testID={"series-row-" + i}>
          <Text class="text-foreground font-semibold">{(i + 1) + ". " + work.title}</Text>
          <Caption text={(date ?? t("orders.undated")) + " · " + badges(entry)} />
          {!!entry && entry.title !== work.title && <Caption text={entry.title} />}
          {duplicate && <Caption text={t("series.duplicate")} />}
          <View class="flex-row flex-wrap gap-2">
            {entry?.game && <Action id={"series-details-" + i} label={t("app.details")} tap={() => details(entry.game!)} />}
            {online() && (id ? <Action id={"series-store-" + i} label={t("app.xboxStore")} tap={() => previewProduct({ id, title: work.title, platforms: [] })} /> :
              <Action id={"series-find-" + i} label={t("discover.search")} active={searching() === index} tap={() => searching.set(searching() === index ? -1 : index)} />)}
            <Action id={"series-edit-" + i} label={t("series.edit")} disabled={locked()} tap={() => editor.set({ index, work })} />
            {current().story && <>
              <Action id={"series-up-" + i} label="↑" hint={t("details.previous") + " · " + work.title} disabled={locked() || !index} tap={() => move(index, index - 1)} />
              <Action id={"series-down-" + i} label="↓" hint={t("details.next") + " · " + work.title} disabled={locked() || index + 1 === current().works.length} tap={() => move(index, index + 1)} />
            </>}
            <Action id={"series-remove-" + i} label={t("lists.delete") + " · " + work.title} icon="close" iconOnly flat danger disabled={locked()} tap={() => remove(index)} />
          </View>
          {online() && searching() === index && <StoreMatches title={work.title}
            choose={id => editor.set({ index, work: { ...work, link: "p:" + id } })} />}
        </View>;
      })}
      {report().rows.length > rows() && <Action label={t("activity.more")} tap={() => rows.set(rows() + 20)} />}
      {!!lookup() && (results.loading() ? <Caption text="…" /> : results.error() ? <Caption text={t("lists.error")} /> : <>
        {!additions().length && <Caption text={t("series.empty")} />}
        {additions().slice(0, more()).map((item, i) => <View class="flex-row gap-2 items-center">
          <Text class="flex-1 text-foreground">{[item.title, item.date, "IGDB"].filter(Boolean).join(" · ")}</Text>
          <Action id={"series-igdb-add-" + i} icon="plus" iconOnly label={t("common.save") + " · " + item.title} disabled={locked() || full()}
            tap={() => editor.set({ index: current().works.length, work: { title: item.title, ...(item.date && { date: item.date }) } })} />
        </View>)}
        {additions().length > more() && <Action label={t("activity.more")} tap={() => more.set(more() + 20)} />}
      </>)}
    </View>}
    {candidates().length > 0 && <View class={card()}>
      <Heading text={t("series.suggestions")} />
      {candidates().slice(0, limit()).map((group, i) => <View class="gap-1">
        <View class="flex-row gap-2 items-center">
          <Text class="flex-1 text-foreground font-semibold">{group.name}</Text>
          <Action id={"series-suggest-" + i} label={t("common.save")} disabled={locked() || groups().length >= 100 || total() + group.works.length > 2000} tap={() => create(group)} />
        </View>
        <Caption text={group.works.map(w => w.title).join(" · ")} />
      </View>)}
      {candidates().length > limit() && <Action label={t("activity.more")} tap={() => limit.set(limit() + 5)} />}
    </View>}
    {editor() && current() && <WorkEditor initial={editor()!.work} index={editor()!.index} catalog={catalog()} works={current().works}
      locked={locked()} save={put} close={() => editor.set(null)} />}
  </View>;
}
