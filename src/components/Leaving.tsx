import { computed, signal, Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { byId, index, state } from "../core/state";
import { dateS, fmtMin } from "../core/i18n.js";
import { cachedLeaving, leavingCatalog, leavingRemaining } from "../services/leaving";
import { catalogResource } from "../services/catalog-cache";
import { details, previewProduct } from "../store";
import { Action, Caption, Heading } from "../ui/controls";
import { hours, Score } from "./Game";

function remainingText(left: ReturnType<typeof leavingRemaining>) {
  if (left.kind === "expired") return t("leaving.expired");
  if (left.kind === "days") return t(left.value === 1 ? "leaving.dayLeft" : "leaving.daysLeft", { days: left.value });
  return t(left.value === 1 ? "leaving.hourLeft" : "leaving.hoursLeft", { hours: left.value });
}

function planText(platform: string, plans?: string[]) {
  return platform + " · " + t("arrivals.minimum", { plans: plans?.join(" / ") || "-" });
}

export function Leaving(p: { platform?: string; active?: boolean } = {}) {
  const online = computed(() => state().settings.online !== false);
  const enabled = computed(() => online() && p.active !== false);
  const { catalog, data, incomplete, now, refresh } = catalogResource(enabled, leavingCatalog, cachedLeaving);
  const libraryOnly = signal(false);
  const expired = () => !!data() && (data()!.checkedAt > now() || data()!.expiresAt <= now());
  const matches = computed(() => {
    const games = data()?.games;
    if (!games?.length) return [];
    const links = index().leavingMatches(games.map(game => game.id));
    return games.map((item, i) => {
      const { gameId, base, remaining } = links[i];
      const game = gameId ? byId().get(gameId) : undefined;
      return { ...item, game, base, remaining, title: game?.title || item.title };
    });
  });
  const visible = computed(() => matches().filter(item =>
    (!libraryOnly() || !!item.game) && (!p.platform || p.platform === "all" ||
      (p.platform === "pc" ? item.pc : item.console))));
  return <View class="rounded-lg bg-card p-5 gap-3" testID="leaving-soon">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("leaving.title")} /></View>
      <Action id="leaving-refresh" icon="sync" label={t("leaving.refresh")} disabled={!enabled() || catalog.loading()}
        tap={refresh} />
    </View>
    <Caption text={t("leaving.scope")} />
    {catalog.loading() && <Caption text={t("leaving.loading")} />}
    {!!catalog.error() && <Text role="alert" class="text-sm text-destructive">{t("leaving.failed")}</Text>}
    {!online() && !catalog.loading() && <Caption text={t(data() ? "catalog.cached" : "leaving.offline")} />}
    {data() && <>
        <Caption text={t("leaving.updated", { date: dateS(data()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />
        {expired() && <Caption text={t("catalog.expired")} />}
        {(data()!.partial || incomplete()) && <Caption text={t("leaving.partial")} />}
        <View class="items-start"><Action id="leaving-library-only" active={libraryOnly()} label={t("catalog.libraryOnly")}
          tap={() => libraryOnly.set(!libraryOnly())} /></View>
        {visible().length ? visible().map(item => {
          const left = !expired() && item.day != null ? leavingRemaining(item.day, now()) : undefined;
          const minutes = item.game?.minutes;
          const remaining = item.remaining;
          return <Button onPress={() => item.game ? details(item.game) : previewProduct({
              id: item.id, title: item.title, platforms: [...(item.console ? ["Xbox"] : []), ...(item.pc ? ["PC"] : [])],
            })} testID={"leaving-" + item.id}
              accessibilityLabel={item.title === "-" ? item.id : item.title} class="w-full items-start gap-1 py-2 border-t border-border focus-visible:ring-2 focus-visible:ring-ring">
            <View class="w-full flex-row items-start gap-3">
              <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground">{item.title}</Text>
              <View class="flex-row items-center gap-1.5 shrink-0" testID={"leaving-mc-" + item.id}>
                <Caption text="MC" />{item.game?.score?.meta != null ? <Score n={item.game.score.meta} critic /> : <Caption text="-" />}
              </View>
            </View>
            <Caption text={t("leaving.departure", {
              date: item.day == null ? "-" : dateS(item.day, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }),
            })} />
            <View class="w-full flex-row flex-wrap gap-x-4 gap-y-1">
              <View class="max-w-full" testID={"leaving-playtime-" + item.id}><Caption text={t("leaving.playtime", {
                time: minutes != null && Number.isFinite(minutes) && minutes >= 0 ? fmtMin(minutes) || hours(0) : "-",
              })} /></View>
              <View class="max-w-full" testID={"leaving-to-finish-" + item.id}><Caption text={t("leaving.toFinish", {
                time: remaining == null ? "-" : hours(remaining),
              })} /></View>
            </View>
            <View class="w-full flex-row flex-wrap items-center gap-2">
              {left && <Text class="text-xs font-semibold" style={{ color: left.kind === "hours" ? token("warning") : token("secondary-foreground") }}>
                {remainingText(left)}
              </Text>}
              {item.base && <Caption text={t("leaving.baseMatch")} />}
            </View>
            {item.console && <View class="w-full" testID={"leaving-plan-xbox-" + item.id}>
              <Caption text={planText("Xbox", item.plans?.console)} />
            </View>}
            {item.pc && <View class="w-full" testID={"leaving-plan-pc-" + item.id}>
              <Caption text={planText("PC", item.plans?.pc)} />
            </View>}
          </Button>;
        }) : !data()!.partial && <Caption text={t(libraryOnly() || (p.platform && p.platform !== "all") ? "catalog.filteredEmpty" : "leaving.none")} />}
      </>}
  </View>;
}
