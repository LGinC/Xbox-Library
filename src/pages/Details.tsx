import { computed, List, locale, token, openUrl, platform, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Catalog, Xbox } from "xbox-native";
import { byId, games, index, sameData, state, type Game } from "../core/state";
import { t } from "nsh/i18n";
import { HU, dateS, fmtMin, genreName, nGames, nf } from "../core/i18n.js";
import { HLTB_SITE, MC_GAME } from "../core/urls";
import { primaryMarket, storeUrl } from "../services/markets";
import { gameTags } from "../services/labels";
import { Action, Caption, Choice, compact, Field, Heading, Icon, Meter, Sheet } from "../ui/controls";
import { statusOptions } from "../components/SmartLists";
import { Achievements } from "../components/Achievements";
import { ImageViewer, StoreMedia } from "../components/StoreMedia";
import { Purchase } from "../components/Purchase";
import { CurrentStore } from "../components/CurrentStore";
import { WishButton } from "../components/Wishlist";
import { StoreExtras } from "../components/StoreExtras";
import { StoreSearch } from "../components/StoreSearch";
import { GameSocial } from "../components/Social";
import { catalogRequest } from "../services/products";
import { Cover, Extras, hours, LanguageBadge, languageName, Score } from "../components/Game";
import { attempt, busy, close, details, fixing, lengthDraft, selected, show, type PreviewGame } from "../store";
import { edit, hide, toggle, unsaved } from "../core/edits";
import { updateScores } from "../services/sync";

function RelatedGame(p: { game: Game; closeCompany?: () => void }) {
  function visit() {
    const game = p.game;
    p.closeCompany?.();
    details(game);
  }
  return <Button onPress={visit} testID={(p.closeCompany ? "company-game-" : "similar-") + p.game.id}
      accessibilityLabel={p.game.title}
      class="flex-row items-center justify-between gap-3 py-1 rounded-md hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
    <Cover game={p.game} width={52} height={44} />
    <View class="flex-1 gap-1">
      <Text class="text-sm text-foreground line-clamp-1">{p.game.title}</Text>
      <Caption text={[p.game.year, t(p.game.played ? "app.played" : "app.notPlayed")].filter(Boolean).join("  ·  ")} />
    </View>
    <Score n={p.game.score?.user} />
  </Button>;
}

function CompanyLink(p: { role: "developer" | "publisher"; name: string }) {
  const open = signal(false);
  const dismiss = () => open.set(false);
  const label = () => t(`details.${p.role}`);
  const catalog = computed(() => {
    const lang = locale();
    return index().company(selected(), p.role, (a, b) => a.localeCompare(b, lang));
  });
  const others = computed(() => catalog().others.map(i => games()[i]));
  const summary = computed(() => {
    const { count, played, minutes, first, last, genres } = catalog();
    const years = last ? t("sort.year") + " " + (first === last ? first : first + "–" + last) : "";
    return {
      games: [nGames(count), t("overview.played") + " " + nf(played),
        minutes && t("overview.playtime") + " " + fmtMin(minutes)].filter(Boolean).join("  ·  "),
      releases: [years, ...genres.map(genre => genreName(genre))].filter(Boolean).join("  ·  "),
    };
  });
  return <>
    <Button testID={"details-" + p.role} accessibilityLabel={label() + " · " + p.name} onPress={() => open.set(true)}
        class="flex-row items-center gap-2 rounded-md bg-secondary px-3 py-2 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        style={{ flex: compact() ? undefined : 1 }}>
      <View class="flex-1 gap-1">
        <Caption text={label()} />
        <Text class="text-sm font-semibold text-primary line-clamp-2">{p.name}</Text>
      </View>
      <Text class="text-lg text-muted-foreground rtl:-scale-x-100" style={{ writingDirection: "ltr" }}>›</Text>
    </Button>
    {open() && <Sheet open title={label()} close={dismiss} closeId="company-close">
      <View class="gap-2">
        <Text role="header" class="text-xl font-bold text-foreground">{p.name}</Text>
        <Caption text={summary().games} />
        {!!summary().releases && <Caption text={summary().releases} />}
      </View>
      {others().length ? <View class="gap-2 pt-4 border-t border-border">
        <Heading text={t("details.otherGames")} />
        <List viewport="parent" each={others()} estimatedItemSize={52}>
          {game => <RelatedGame game={game()} closeCompany={dismiss} />}
        </List>
      </View> : <Caption text={t("details.noOtherGames")} />}
    </Sheet>}
  </>;
}

function SupportedLanguages(p: { game: Game }) {
  const open = signal(false);
  const current = () => locale() === "zh-TW" ? "zh-Hant" : locale() === "zh-CN" ? "zh-Hans" : locale();
  const rows = computed(() => {
    const groups = index().supportedLanguages(p.game.id) as Record<string, string[]>;
    const language = locale().split("-")[0];
    const priority = (code: string) => code === current() ? 0 : code.split("-")[0] === language ? 1 : 2;
    return Object.entries(groups).sort(([a], [b]) => priority(a) - priority(b));
  }, { equals: sameData });
  return <View class="ms-auto">
    <Action id="details-languages" icon="globe" label={t("details.supportedLanguages")} tap={() => open.set(true)} />
    {open() && <Sheet open title={t("details.supportedLanguages")} width={420} close={() => open.set(false)} closeId="languages-close">
      <Text class="text-base font-semibold text-foreground">{p.game.title}</Text>
      {rows().length ? <View testID="languages-list">
        {rows().map(([code, tags]) => <View class="flex-row items-center gap-3 py-2 border-t border-border">
          <Text class={code === current() ? "text-sm font-semibold text-primary" : "text-sm text-foreground"}>{languageName(code)}</Text>
          <Text class="flex-1 text-end text-xs text-muted-foreground" style={{ writingDirection: "ltr" }}>{tags.join("  ·  ").toUpperCase()}</Text>
        </View>)}
      </View> : <Caption text={t("details.noLanguages")} />}
      {!!rows().length && <Caption text={t("details.languageNote")} />}
    </Sheet>}
  </View>;
}

function LengthEditor(p: { g: Game }) {
  const keys = ["main", "plus", "full"] as const;
  const current = () => p.g.length;
  const editing = computed(() => !!lengthDraft());
  function commit(auto: boolean) {
    const draft = lengthDraft();
    edit("lengths", auto ? { id: p.g.id } : { id: p.g.id, values: draft! }, () => {
      if (lengthDraft() === draft) lengthDraft.set(null);
      if (auto) updateScores(true, p.g);
    });
  }
  return <View class="gap-2">
    <View class={compact() ? "flex-row flex-wrap gap-2" : "flex-row gap-2"}>
      <Action label={t("editLength")} disabled={!!busy()} tap={() => {
        lengthDraft.set(lengthDraft() ? null : Object.fromEntries(keys.map(k => [k, String(current()?.[k] ?? "")])));
      }} />
      {current()?.manual && <Action label={t("match.automatic")} disabled={!!busy()} tap={() => commit(true)} />}
    </View>
    {editing() && <View class="gap-2">
      <View class={compact() ? "gap-3" : "flex-row gap-3"}>
        {keys.map((key, i) => <View class={compact() ? "gap-1" : "flex-1 gap-1"}>
          <Caption text={t((["hltb.main", "hltb.extras", "hltb.complete"] as const)[i])} />
          <Field id={"length-" + key} value={lengthDraft()?.[key] ?? ""} label={HU()} edit={v => lengthDraft.set({ ...lengthDraft(), [key]: v })} />
        </View>)}
      </View>
      <Action label={t("common.save")} primary tap={() => commit(false)} />
    </View>}
  </View>;
}

function releaseDate(raw?: string | null) {
  const text = typeof raw === "string" ? raw.trim() : "";
  const day = text.match(/^\d{4}-\d{2}-\d{2}(?=T|$)/)?.[0];
  if (!day) return "";
  const date = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(day)) return "";
  if (text === day) return dateS(date, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return "";
  const instant = new Date(text);
  return Number.isFinite(instant.getTime()) ? dateS(instant) : "";
}

export function CatalogDetails(p: { game: PreviewGame }) {
  const lang = computed(() => state().lang);
  const online = computed(() => state().settings.online);
  const saving = signal(false);
  const choosing = signal(false);
  const matched = computed(() => {
    const match = index().leavingMatches([p.game.id])[0];
    return match?.gameId && !match.base ? byId().get(match.gameId) : undefined;
  });
  const product = computed(async ({ signal }) => online() && p.game.store ?
    (await catalogRequest(signal, token => Catalog.product(token, p.game.id, primaryMarket()))) ?? undefined : undefined);
  async function add() {
    if (!p.game.suggestion || !online() || busy() || saving() || unsaved() || matched()) return;
    saving.set(true);
    try { await edit("add", { products: [p.game.suggestion] }); }
    finally { saving.set(false); }
  }
  const media = computed(async () => online() && p.game.id ? Xbox.media(p.game.id, lang()) : undefined);
  const platforms = computed(() => [...new Set(p.game.platforms)].join(" · "));
  const released = computed(() => {
    const raw = media()?.releaseDate;
    return raw && Number(raw.slice(0, 4)) < 2100 ? releaseDate(raw) : "";
  });
  return <View testID="catalog-details" class="gap-5">
    <View class="gap-2">
      <Text role="header" class="text-xl font-bold text-foreground">{p.game.title}</Text>
      {!!platforms() && <Caption text={t("arrivals.platforms", { platforms: platforms() })} />}
      {!!released() && <Caption text={t("app.released") + "  " + released()} />}
    </View>
    <View class="flex-row flex-wrap gap-2">
      <WishButton id={p.game.id} title={p.game.title} />
      <Action label={t("app.xboxStore")} tap={() => attempt(() => openUrl(storeUrl(p.game.id)))} />
      {p.game.store && (matched() ? <>
        <Action id="preview-library" label={t("storeSearch.inLibrary")} tap={() => details(matched()!)} />
        <Action id="preview-later" label={t(matched()!.mark?.later ? "later.remove" : "later.add")}
          active={!!matched()!.mark?.later} tap={() => toggle(matched()!, "later")} />
      </> : <Action id="preview-add" label={t("storeSearch.add")} icon="plus"
        disabled={!online() || !!busy() || saving() || unsaved()} tap={() => p.game.suggestion ? add() : choosing.set(!choosing())} />)}
    </View>
    {choosing() && !matched() && <StoreSearch query={p.game.title} />}
    {p.game.store && online() && <CurrentStore product={product} productId={p.game.id} />}
    <StoreMedia media={media} />
    {online() && <StoreExtras id={p.game.id}
      website={media.state() === "ready" && !media.loading() && !media.error() ? media()?.website : undefined} />}
  </View>;
}

function PlayInfo(p: { game: Game }) {
  const tag = signal("");
  const tags = () => p.game.mark?.tags ?? [];
  const save = (value: string[]) => edit("tags", { id: p.game.id, tags: value }, () => tag.set(""));
  return <View class="gap-2">
    <View class="flex-row items-center justify-between flex-wrap gap-2">
      <Caption text={t("play.status")} />
      <Choice id="play-status" label={t("play.status")} value={p.game.mark?.status ?? ""}
        options={statusOptions()} change={status => {
          if (status === "" || status === "playing" || status === "finished" || status === "paused" || status === "dropped") {
            edit("status", { id: p.game.id, status });
          }
        }} />
    </View>
    <View class="flex-row items-center gap-2">
      <View class="flex-1"><Field id="tag-name" label={t("play.tags")} value={tag()} edit={tag.set} max={40} /></View>
      <Action id="add-tag" icon="plus" iconOnly label={t("play.addTag")} disabled={!tag().trim() || tags().includes(tag().trim()) || tags().length >= 32}
        tap={() => save([...tags(), tag().trim()])} />
    </View>
    {!!tags().length && <View class="flex-row flex-wrap gap-1">
      {tags().map(name => <Action label={name} hint={t("lists.delete") + " " + name} icon="close" flat tap={() => save(tags().filter(t => t !== name))} />)}
    </View>}
  </View>;
}

export function Details() {
  const initial = byId().get(selected());
  if (!initial) return <View />;
  const g = computed(() => byId().get(selected()) ?? initial, { equals: sameData });
  const productId = computed(() => g().productId);
  const lang = computed(() => state().lang);
  const online = computed(() => state().settings.online !== false);
  const media = computed(async () => {
    online();
    return productId() ? Xbox.media(productId()!, lang()) : undefined;
  });
  const product = computed(async ({ signal: abort }) => {
    const id = productId();
    if (!id || !online()) return;
    return (await catalogRequest(abort, token => Catalog.product(token, id, primaryMarket()))) ?? undefined;
  });
  const coverOpen = signal(false);
  const refresh = signal<"idle" | "loading" | "done" | "failed">("idle");
  const refreshing = () => refresh() === "loading" || media.loading() || product.loading() || busy() === "xbox";
  async function refreshStore() {
    if (refreshing()) return;
    const id = g().id;
    refresh.set("loading");
    product.refetch();
    try {
      const updated = await Xbox.refreshStore(id);
      if (selected() !== id) return;
      media.mutate(updated);
      refresh.set("done");
    } catch {
      if (selected() === id) refresh.set("failed");
    }
  }
  const m = () => g().score ?? {};
  const released = computed(() => releaseDate(m().releaseDate) ||
    releaseDate(media.state() === "ready" ? media()?.releaseDate : null) || releaseDate(g().releaseDate) || g().year);
  const h = () => g().length ?? {};
  const mk = () => g().mark ?? {};
  const note = signal(mk().note || "");
  const match = signal(g().slug || m().slug || "");
  const editing = signal(fixing());
  const similar = computed(() => index().similar(g().id).map(i => games()[i]), { equals: sameData });
  const link = (url: string) => attempt(() => openUrl(url));
  const length = (key: "mine" | "main" | "plus" | "full") => key === "mine" ? (g().minutes || 0) / 60 : h()[key] ?? 0;
  const scale = () => Math.max(1, length("mine"), length("main"), length("plus"), length("full"));
  const comparison = () => {
    const { user, meta } = m();
    if (user == null || meta == null) return "";
    return t(user * 10 - meta >= 8 ? "app.playersLikedMore" : meta - user * 10 >= 8 ? "app.criticsLikedMore" : "app.bothAgree");
  };
  const progressNote = () => {
    const mine = length("mine"), main = length("main"), full = length("full");
    if (h().status !== "ok" || mine <= 0 || main <= 0) return "";
    const ratio = mine / main;
    if (ratio < 0.25) return t("details.justStarted", { value: nf(Math.round(ratio * 100)) });
    if (ratio < 0.9) return t("details.storyProgress", { value: nf(Math.round(ratio * 100)) });
    if (ratio < 1) return t("details.almostDone");
    if (full > 0 && mine > full) return t("details.beyondCompletion", { value: nf(mine / full, 1) });
    return t("details.likelyDone");
  };
  function fix(auto: boolean) {
    edit("match", auto ? { id: g().id } : { id: g().id, input: match() }, () => {
      match.set(g().slug || m().slug || "");
      editing.set(false);
      updateScores(true, g());
    });
  }
  const cover = () => <Cover game={g()} height={compact() ? 150 : 110} width={compact() ? undefined : 146}
    fit={platform.os === "android" ? "contain" : "cover"} />;
  return <View class="gap-5">
    <View class={compact() ? "gap-3" : "flex-row gap-5 items-center"}>
      {g().image ? <Button testID="details-cover" accessibilityLabel={t("details.viewCover")} onPress={() => coverOpen.set(true)}
          class="rounded-md hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring">
        {cover()}
        <View class="absolute bottom-2 end-2 rounded-md bg-scrim/75 p-2"><Icon name="fullscreen" color={token("foreground")} /></View>
      </Button> : cover()}
      <View class={compact() ? "gap-2" : "flex-1 gap-2"}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="shrink text-xl font-bold text-foreground">{g().title}</Text>
          {g().supportedLanguage && <LanguageBadge id="details-language" tag={g().supportedLanguage!} />}
        </View>
        <Caption text={[g().year, ...(m().genres || []).map(genreName), ...gameTags(g())].filter(Boolean).join("  ·  ")} />
        {!!(g().developer || g().publisher) && <View class={compact() ? "gap-2" : "flex-row gap-2"}>
          {g().developer && <CompanyLink role="developer" name={g().developer!} />}
          {g().publisher && <CompanyLink role="publisher" name={g().publisher!} />}
        </View>}
        <View class="flex-row gap-3 flex-wrap items-start">
          <View class="gap-1">
            <Caption text={t("sort.user")} />
            <View class="flex-row items-center gap-2"><Score n={m().user} /><Caption text={"(" + nf(m().userCount) + ")"} /></View>
          </View>
          <View class="gap-1">
            <Caption text={t("sort.meta")} />
            <View class="flex-row items-center gap-2"><Score n={m().meta} critic /><Caption text={"(" + nf(m().metaCount) + ")"} /></View>
            {!!comparison() && <Caption text={comparison()} />}
          </View>
          <SupportedLanguages game={g()} />
        </View>
      </View>
    </View>
    {coverOpen() && g().image && <ImageViewer kind="cover" urls={[g().image!]} initial={0}
      label={() => g().title} close={() => coverOpen.set(false)} />}
    <View class="flex-row gap-2 flex-wrap">
      <Action label={t("overview.later")} icon="heart" active={!!mk().later} tap={() => toggle(g(), "later")} id="mark-later" />
      {productId() && <WishButton id={productId()!} title={g().title} />}
      <Action label={t("app.played")} active={g().played} icon="check" tap={() => toggle(g(), "played")} id="mark-played" />
      <Action label={t("app.notPlayed")} active={!g().played} tap={() => toggle(g(), "unplayed")} />
      {(!!mk().played || !!mk().unplayed) && <Action label={t(mk().played ? "app.removePlayedMark" : "app.removeNotPlayedMark")}
        flat tap={() => toggle(g(), mk().played ? "played" : "unplayed")} />}
      {(g().skuIds?.some(Boolean) || productId() || g().titleId) && <View class="ms-auto">
        <Action id="details-refresh-store" icon="sync" disabled={refreshing()} tap={refreshStore}
          label={t(refresh() === "loading" ? "details.refreshingStore" : "details.refreshStore")} />
      </View>}
    </View>
    {refresh() === "done" && <Text role="status" class="text-sm text-end text-primary">{t("details.storeRefreshed")}</Text>}
    {refresh() === "failed" && <Text role="alert" class="text-sm text-end text-destructive">{t("details.storeRefreshFailed")}</Text>}
    {productId() && <Purchase game={g()} />}
    {productId() && online() && <CurrentStore product={product} productId={productId()!} />}
    {(g().titleId || g().ach || g().progress != null) && <Achievements game={g()} />}
    {productId() && <StoreMedia media={media} />}
    {productId() && online() && <StoreExtras id={productId()!} developer={g().developer} publisher={g().publisher}
      website={media.state() === "ready" && !media.loading() && !media.error() ? media()?.website : undefined} />}
    {g().titleId && online() && <GameSocial game={g()} />}
    <PlayInfo game={g()} />
    <View class="gap-2">
      <Heading text={t("app.rating")} />
      <View class="flex-row flex-wrap gap-1">
        {Array.from({ length: 10 }, (_, i) => <Action id={"rate-" + (i + 1)} label={String(i + 1)} primary={mk().rating === i + 1} tap={() => edit("rate", { id: g().id, rating: i + 1 })} />)}
      </View>
      <Field label={t("app.myNote")} id="note" hint={t("app.noteAboutGameStaysDevice")} lines={78} value={note()} edit={v => {
        note.set(v);
        edit("note", { id: g().id, note: v });
      }} />
    </View>
    <View class="gap-3 pt-4 border-t border-border">
      <Heading text={t("app.howLong")} />
      {([["mine", "details.you"], ["main", "hltb.main"], ["plus", "hltb.extras"], ["full", "hltb.complete"]] as const).map(([key, label]) =>
        <View class={compact() ? "flex-row flex-wrap items-center gap-2" : "flex-row items-center gap-4"}>
          <View class={compact() ? "flex-1" : "w-[122px]"}><Caption text={t(label)} /></View>
          {!compact() && <View class="flex-1"><Meter fraction={length(key) / scale()} color={key === "mine" ? undefined : token("info")} /></View>}
          <Text class={compact() ? "text-end text-sm text-foreground" : "w-[88px] text-end text-sm text-foreground"}>{key === "mine" ? fmtMin(g().minutes) || "—" : hours(h()[key])}</Text>
          {compact() && <View class="w-full"><Meter fraction={length(key) / scale()} color={key === "mine" ? undefined : token("info")} /></View>}
        </View>)}
      {!!progressNote() && <Caption text={progressNote()} />}
      {h().status === "error" && <Caption text={t("hltb.error", { reason: h().error || "" })} />}
      {h().status === "notfound" && <Caption text={t("details.noMatch")} />}
      <LengthEditor g={g()} />
      {!!released() && <Caption text={t("app.released") + "  " + released()} />}
      {g().lastPlayed && <Caption text={t("app.lastPlayed") + "  " + dateS(g().lastPlayed!)} />}
      {g().acquired && <Caption text={t("app.purchased") + "  " + dateS(g().acquired!)} />}
    </View>
    <Extras game={g()} />
    {similar().length > 0 && <View class="gap-2">
      <Heading text={t("app.similarLibrary")} />
      {similar().map(x => <RelatedGame game={x} />)}
    </View>}
    <View class="gap-2 pt-4 border-t border-border">
      {!!m().title && <Caption text={"Metacritic  ·  " + m().title} />}
      {m().status === "error" && <Caption text={"Metacritic  ·  " + m().error} />}
      {m().status === "notfound" && <Caption text={t("match.notFound")} />}
      {g().sus && <Caption text={t("details.matchWarning", { year: m().year! })} />}
      <View class="flex-row gap-2 flex-wrap">
        {!!m().slug && <Action label="Metacritic" tap={() => link(MC_GAME + encodeURIComponent(m().slug!) + "/")} />}
        <Action label="HowLongToBeat" tap={() => link(HLTB_SITE + (h().id ? "game/" + encodeURIComponent(h().id!) : "?q=" + encodeURIComponent(g().name)))} />
        {productId() && <Action label={t("app.xboxStore")} tap={() => link(storeUrl(productId()!))} />}
      </View>
      <View class="flex-row gap-2 flex-wrap">
        <Action label={t("details.fix")} disabled={!!busy()} tap={() => editing.set(!editing())} />
        <Action label={t("library.refreshScores")} disabled={!!busy()} icon="sync" tap={() => updateScores(true, g())} />
        <Action label={t("app.hideList")} flat danger tap={() => hide(g())} id="hide" />
      </View>
      {editing() && <View class="gap-2">
        <Field label={t("match.example")} value={match()} edit={match.set} id="match" />
        <View class={compact() ? "flex-row flex-wrap gap-2" : "flex-row gap-2"}>
          <Action label={t("common.save")} primary disabled={!!busy()} tap={() => fix(false)} />
          <Action label={t("match.automatic")} disabled={!!busy()} tap={() => fix(true)} />
        </View>
      </View>}
    </View>
  </View>;
}

export function GameMenu() {
  const initial = byId().get(selected());
  if (!initial) return <View />;
  const g = computed(() => byId().get(selected()) ?? initial, { equals: sameData });
  const m = () => g().score ?? {};
  const h = () => g().length ?? {};
  const mark = () => g().mark ?? {};
  const playKey = () => mark().played ? "played" : mark().unplayed ? "unplayed" : g().played ? "unplayed" : "played";
  const playLabel = () => mark().played ? t("app.removePlayedMark") : mark().unplayed ? t("app.removeNotPlayedMark") : g().played ? t("app.countNotPlayed") : t("app.markPlayed");
  const act = (fn: (game: Game) => void) => { const game = g(); close(); fn(game); };
  const link = (url: string) => { close(); attempt(() => openUrl(url)); };
  return <View class="gap-2 items-start">
    <Heading text={g().title} />
    <Action id="menu-details" label={t("app.detailsMyRatingNote")} flat tap={() => details(g())} />
    <Action id="menu-played" label={playLabel()} flat tap={() => { const key = playKey(); act(game => toggle(game, key)); }} />
    <Action id="menu-later" label={t(mark().later ? "later.remove" : "later.add")} flat tap={() => act(game => toggle(game, "later"))} />
    {m().status === "ok" && !!m().slug && <Action id="menu-metacritic" label={t("app.openMetacritic")} flat tap={() => link(MC_GAME + encodeURIComponent(m().slug!) + "/user-reviews/")} />}
    {h().status === "ok" && h().id != null && <Action id="menu-hltb" label={t("app.openHowlongtobeat")} flat tap={() => link(HLTB_SITE + "game/" + encodeURIComponent(h().id!))} />}
    <Action id="menu-fix" label={t("app.fixMetacriticMatch")} disabled={!!busy()} flat tap={() => { fixing.set(true); show("details"); }} />
    <Action id="menu-refresh" label={t("app.reFetchScoreLength")} disabled={!!busy()} flat tap={() => act(game => updateScores(true, game))} />
    <Action id="menu-hide" label={t("app.hideList")} danger flat tap={() => hide(g())} />
  </View>;
}
