import { computed, effect, linkedSignal, List, locale, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { Enrich, Xbox, type HistoryCheck, type SyncProgress } from "xbox-native";
import { byId, state, type Game } from "../core/state";
import { connect } from "../services/sync";
import { busy, details, previewProduct, sessionEpoch } from "../store";
import { Action, Caption, Heading } from "../ui/controls";

type Change = Pick<Game, "id" | "name" | "devices" | "productId" | "minutes" | "gamePass" | "ach"> & { added: boolean };

function HistoryRow(p: { entry: Change }) {
  const game = () => byId().get(p.entry.id);
  const open = () => {
    const existing = game();
    if (existing) details(existing);
    else if (p.entry.productId) previewProduct({ id: p.entry.productId, title: p.entry.name, platforms: p.entry.devices ?? [] });
  };
  const stats = computed(() => {
    const ach = p.entry.ach!;
    return t(ach.total ? "details.achievementStats" : "details.achievementsEarned", {
      earned: ach.cur, total: ach.total ?? "—", points: ach.gs, possible: ach.gsTotal || "—",
    });
  });
  return <View class="border-t border-border py-3 gap-1" testID={"history-entry-" + p.entry.id}>
    <View class="flex-row flex-wrap gap-2 items-center">
      <Text class="flex-1 font-semibold text-sm text-foreground">{game()?.title ?? p.entry.name}</Text>
      {p.entry.added && <Text class="text-xs text-primary">{t("activity.added")}</Text>}
      {!!(game() || p.entry.productId) && <Action flat label={t("app.details")} tap={open} />}
    </View>
    <Caption text={stats()} />
    <Caption text={[...(p.entry.devices ?? []), p.entry.gamePass && t("device.gamePass"),
      p.entry.minutes && Math.round(p.entry.minutes) + " " + t("time.minutes")].filter(Boolean).join(" · ")} />
  </View>;
}

export function HistoryAudit() {
  const online = computed(() => state().settings.online !== false);
  const session = computed(() => online() && state().accountId ? sessionEpoch() + ":" + state().accountId : "");
  const result = linkedSignal<HistoryCheck | null>(() => { session(); return null; });
  const games = computed(() => (result()?.games ?? []) as Change[]);
  const loading = linkedSignal<SyncProgress | null>(() => { session(); return null; });
  const saved = linkedSignal(() => { session(); return false; });
  const error = linkedSignal<TranslationKey | null>(() => { session(); return null; });
  const blocked = computed(() => !!loading() || (!!busy() && busy() !== "scores"));
  let request: AbortController | undefined;
  effect(() => { session(); return () => request?.abort(); });
  effect(() => {
    const check = result();
    if (check?.games.length) return () => { void Enrich.discard(check.key); };
  });
  async function run(save = false) {
    if (!session() || blocked()) return;
    const owner = session();
    const controller = request = new AbortController();
    const current = () => !controller.signal.aborted && owner === session();
    error.set(null);
    saved.set(false);
    if (!save) result.set(null);
    loading.set({ stage: save ? "saving" : "history", current: 1, total: 0 });
    try {
      if (!await Xbox.signedIn()) throw new Error("auth.expired");
      if (!current()) return;
      if (save) {
        await Enrich.save(result()!.key);
        if (current()) saved.set(true);
      } else {
        const data = await Enrich.scan(locale(), controller.signal, p => { if (current()) loading.set(p); });
        if (current()) result.set(data);
        else await Enrich.discard(data.key);
      }
    } catch (e) {
      if (!current()) return;
      const reason = e instanceof Error ? e.message : String(e);
      result.set(null);
      error.set(reason === "auth.expired" || reason === "sync.incomplete" ? reason : save ? "storage.failed" : "historyAudit.failed");
    } finally {
      controller.abort();
      if (controller === request) loading.set(null);
    }
  }
  const progress = computed(() => {
    const step = loading();
    if (!step) return "";
    if (step.stage === "saving") return t("sync.saving");
    if (step.stage === "history") return t("sync.history", { page: step.current });
    return t("historyAudit.verify", { current: step.current, total: step.total });
  });
  const signIn = computed(() => !session() || error() === "auth.expired");
  return <View class="rounded-lg bg-card p-5 gap-3" testID="history-audit">
    <View class="flex-row flex-wrap gap-2 items-center">
      <View class="flex-1"><Heading text={t("historyAudit.title")} /></View>
      {online() && <Action id="history-scan" icon="sync" disabled={blocked()}
        label={t(signIn() ? "setup.connect" : error() ? "details.retry" : "historyAudit.scan")}
        tap={() => signIn() ? connect() : run()} />}
    </View>
    <Caption text={t(online() ? "historyAudit.scope" : "leaving.offline")} />
    {online() && !!error() && <Text role="alert" class="text-sm text-destructive">{t(error()!)}</Text>}
    {!!session() && !!loading() && <Caption text={progress()} />}
    {!!session() && result() && <>
      {!saved() && <Caption text={t("historyAudit.summary", { checked: result()!.checked, count: games().length })} />}
      {!saved() && !!games().length && <Caption text={t("historyAudit.preview")} />}
      {!!result()!.unresolved && <>
        <Caption text={t("historyAudit.unresolved", { count: result()!.unresolved })} />
        <Caption text={t("historyAudit.unresolvedHint")} />
      </>}
      {!games().length && !result()!.unresolved && <Caption text={t("historyAudit.empty")} />}
      {!!games().length && <>
        {saved() ? <Text class="text-sm text-primary">{t("historyAudit.saved")}</Text> :
          <View class="items-start"><Action primary id="history-save" label={t("historyAudit.save")}
            disabled={blocked()} tap={() => run(true)} /></View>}
        <List viewport="parent" each={games()} estimatedItemSize={100}>
          {entry => <HistoryRow entry={entry()} />}
        </List>
      </>}
    </>}
  </View>;
}
