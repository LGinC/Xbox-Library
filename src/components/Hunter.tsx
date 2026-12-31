import { computed, effect, lifecycle, linkedSignal, List, signal, Text, View, wakeCount } from "nsh";
import { t } from "nsh/i18n";
import { fmtRatio, nf } from "../core/i18n.js";
import { games, type Game } from "../core/state";
import { hunter, load, locked, overview, records, save, savedEntries, scope, summary } from "../services/hunter";
import { connect } from "../services/sync";
import { busy, details } from "../store";
import { Action, Caption, Choice, compact, Field, Heading, Meter, Sheet } from "../ui/controls";
import { AchievementRows } from "./Achievements";

function Goals(p: { close: () => void }) {
  const day = signal(String(hunter().day || "")), month = signal(String(hunter().month || ""));
  const valid = computed(() => [day(), month()].every(s => /^\d{0,7}$/.test(s.trim())));
  return <Sheet open title={t("hunter.goals")} close={p.close} closeId="hunter-goals-close">
    <Caption text={t("hunter.day")} />
    <Field id="hunter-day" label={t("hunter.day")} value={day()} edit={day.set} />
    <Caption text={t("hunter.month")} />
    <Field id="hunter-month" label={t("hunter.month")} value={month()} edit={month.set} />
    <Caption text={t("hunter.range")} />
    <View class="flex-row flex-wrap gap-2">
      <Action id="hunter-goals-save" primary label={t("common.save")} disabled={locked() || !valid()}
        tap={() => save({ ...hunter(), day: Number(day()), month: Number(month()) }, p.close)} />
      <Action label={t("common.cancel")} tap={p.close} />
    </View>
  </Sheet>;
}

export function Hunter() {
  const mode = linkedSignal(() => { scope(); return "games"; });
  const editing = linkedSignal(() => { scope(); return false; });
  const search = linkedSignal(() => { scope(); return ""; });
  const sort = signal("count"), descending = signal(false), near = signal(false), one = signal(false);
  const favorites = signal(false);
  const clock = linkedSignal(() => { lifecycle(); wakeCount(); return Date.now(); });
  effect(() => {
    if (lifecycle() === "background") return;
    const midnight = new Date(clock()).setHours(24, 0, 0, 0);
    const timer = setTimeout(() => clock.set(Date.now()), midnight - Date.now());
    return () => clearTimeout(timer);
  });
  const library = computed(() => {
    const titles = new Map<string, Game>(), local: Game[] = [];
    for (const game of games()) {
      const id = game.titleId;
      if (!id || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 4294967295) {
        if (game.ach) local.push(game);
      } else {
        const previous = titles.get(id);
        if (!previous || !previous.ach && game.ach) titles.set(id, game);
      }
    }
    return { titles, local };
  });
  const report = computed(() => { clock(); return overview(library().titles, records(), Date.now(), mode()); });
  const summaries = computed(() => {
    const { titles, local } = library(), cache = records();
    return [...titles.values(), ...local].map(game => summary(game, cache.get(game.titleId!)));
  });
  const visible = computed(() => {
    const query = search().trim().toLowerCase();
    const list = summaries().filter(row => (!near() || row.near) && (!one() || row.count === 1) &&
      (!query || row.game.title.toLowerCase().includes(query) || row.game.name.toLowerCase().includes(query)));
    const key = sort() === "count" ? "count" : "score";
    const direction = descending() ? -1 : 1;
    return list.sort((a, b) => {
      const x = a[key], y = b[key];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (x - y) * direction;
    });
  });
  const failed = linkedSignal<string[]>(() => { scope(); return []; });
  const remaining = computed(() => {
    const list: string[] = [], cache = records(), titles = library().titles, skipped = new Set(failed());
    for (const { game: { titleId } } of visible()) {
      if (titleId && titles.has(titleId) && !cache.has(titleId) && !skipped.has(titleId)) list.push(titleId);
    }
    return list;
  });
  const pending = computed(() => remaining().slice(0, 5));
  const rows = computed(() => {
    if (mode() === "timeline") return report().rows;
    const marks = hunter().marks, onlyFavorites = favorites();
    const entries = mode() === "saved" ? savedEntries(library().titles, records(), marks) : report().rows;
    return entries.filter(row => !onlyFavorites || marks[row.key]?.favorite)
      .sort((a, b) => Number(!!marks[b.key]?.pinned) - Number(!!marks[a.key]?.pinned));
  });

  const active = linkedSignal(() => { scope(); return ""; });
  const expired = linkedSignal(() => { scope(); return false; });
  let request: AbortController | undefined;
  effect(() => { scope(); return () => request?.abort(); });
  const blocked = () => !!active() || busy() === "xbox" || busy() === "profile";
  async function run(ids: string[]) {
    if (blocked() || !scope().xuid) return;
    const owner = scope(), controller = request = new AbortController();
    const current = () => !controller.signal.aborted && owner === scope();
    for (const id of ids) {
      if (!current()) break;
      active.set(id);
      try {
        await load(id, controller.signal);
        if (current() && failed().includes(id)) failed.set(failed().filter(v => v !== id));
      } catch (error) {
        if (!current()) break;
        const reason = error instanceof Error ? error.message : error;
        if (reason === "auth.cancelled") break;
        if (reason === "auth.expired") {
          expired.set(true);
          break;
        }
        // Repeated failures must not monopolize the first five retry slots.
        failed.set([...failed().filter(v => v !== id), id]);
      }
    }
    if (current()) active.set("");
  }
  const signedOut = () => !scope().xuid || expired();
  return <View class={compact() ? "rounded-lg bg-card p-3 gap-3" : "rounded-lg bg-card p-5 gap-3"} testID="hunter">
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Heading text={t("hunter.title")} />
      <Action id="hunter-goals" label={t("hunter.goals")} tap={() => editing.set(true)} />
    </View>
    <View class="flex-row flex-wrap gap-4">
      {(["day", "month"] as const).map(period => <View class="flex-1 gap-1">
        <Caption text={t(period === "day" ? "hunter.day" : "hunter.month")} />
        <Text testID={"hunter-progress-" + period} class="font-semibold text-foreground">
          {fmtRatio(report().loaded ? nf(report()[period]) : "—", hunter()[period] ? nf(hunter()[period]) : "—")} G
        </Text>
        {!!hunter()[period] && <Meter fraction={report()[period] / hunter()[period]} />}
      </View>)}
    </View>
    <Caption text={t("hunter.scope", { loaded: report().loaded, total: library().titles.size, incomplete: report().incomplete })} />
    <Text testID="hunter-queue" class="text-sm text-muted-foreground">{t("hunter.queue", { remaining: remaining().length, failed: failed().length })}</Text>
    {signedOut() ? <View class="items-start gap-2">
      <Caption text={t("details.achievementsSignIn")} />
      <Action id="hunter-connect" label={t("setup.connect")} disabled={!!busy()} tap={connect} />
    </View> : <View class="flex-row flex-wrap items-center gap-2">
      {active() ? <>
        <Action id="hunter-stop" label={t("common.stop")} tap={() => { request?.abort(); active.set(""); }} />
        <Text role="status" class="flex-1 text-sm text-primary">{t("details.achievementsLoading") + " " + library().titles.get(active())?.title}</Text>
      </> : <>
        {!!pending().length && <Action id="hunter-load" icon="sync" label={t("hunter.load", { count: pending().length })}
          disabled={blocked()} tap={() => run(pending())} />}
        {!!failed().length && <Action id="hunter-retry" label={t("details.retry")} disabled={blocked()} tap={() => run(failed().slice(0, 5))} />}
      </>}
    </View>}
    {!!failed().length && <Text role="alert" class="text-sm text-destructive">{t("details.achievementsFailed") + " " +
      failed().map(id => library().titles.get(id)?.title).join(" · ")}</Text>}
    <View class="flex-row flex-wrap gap-1">
      {([ ["games", "views.all"], ["remaining", "details.achievementLocked"], ["saved", "hunter.saved"], ["timeline", "hunter.timeline"] ] as const)
        .map(([id, label]) => <Action id={"hunter-" + id} flat label={t(label)} active={mode() === id} tap={() => mode.set(id)} />)}
    </View>
    {mode() === "games" ? <>
      <Field id="hunter-search" label={t("filters.search")} value={search()} edit={search.set} />
      <View class="flex-row flex-wrap gap-2">
        <Choice id="hunter-sort" label={t("sort.label")} options={{ count: t("hunter.count"), score: t("hunter.score") }}
          value={sort()} change={sort.set} width={210} />
        <Action id="hunter-direction" label={descending() ? "↓" : "↑"} hint={t("sort.direction")} active={descending()} tap={() => descending.set(!descending())} />
        <Action id="hunter-near" label={t("hunter.near")} active={near()} tap={() => near.set(!near())} />
        <Action id="hunter-one" label={t("hunter.one")} active={one()} tap={() => one.set(!one())} />
      </View>
      <Caption text={visible().length ? t("hunter.count") + " · " + t("hunter.score") : t("library.noMatches")} />
      <List viewport="parent" each={visible()} estimatedItemSize={84}>
        {row => <View class="flex-row items-center gap-2 border-t border-border py-2" testID={"hunter-game-" + row().game.id}>
          <View class="flex-1 items-start gap-1">
            <Text class="text-sm font-semibold text-foreground">{row().game.title}</Text>
            <Caption text={[nf(row().count), nf(row().score) + " G", row().count === 0 && t("details.achievementComplete")].filter(Boolean).join(" · ")} />
            {records().get(row().game.titleId!)?.length === 0 && <Caption text={t("details.achievementsEmpty")} />}
          </View>
          {!!row().game.titleId && library().titles.has(row().game.titleId!) && !signedOut() &&
            <Action id={"hunter-fetch-" + row().game.titleId} iconOnly icon={records().has(row().game.titleId!) ? "sync" : "plus"}
              label={t(records().has(row().game.titleId!) ? "leaving.refresh" : "app.achievements") + " · " + row().game.title}
              disabled={blocked()} tap={() => run([row().game.titleId!])} />}
          <Action id={"hunter-details-" + row().game.id} iconOnly flat icon="right" label={t("app.details") + " · " + row().game.title}
            tap={() => details(row().game)} />
        </View>}
      </List>
    </> : <>
      {mode() !== "timeline" && <View class="items-start">
        <Action id="hunter-favorites" icon="heart" label={t("hunter.favorite")} active={favorites()} tap={() => favorites.set(!favorites())} />
      </View>}
      {!rows().length ? <Caption text={t("library.noMatches")} /> : <AchievementRows rows={rows()} cross />}
    </>}
    {editing() && <Goals close={() => editing.set(false)} />}
  </View>;
}
