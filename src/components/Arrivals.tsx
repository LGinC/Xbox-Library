import { computed, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { dateS } from "../core/i18n.js";
import { games, state } from "../core/state";
import { arrivalDays, arrivalsCatalog, cachedArrivals } from "../services/arrivals";
import { catalogResource } from "../services/catalog-cache";
import { previewProduct } from "../store";
import { Action, Caption, Heading } from "../ui/controls";

export function Arrivals(p: { platform?: string; active?: boolean } = {}) {
  const online = computed(() => state().settings.online !== false);
  const enabled = computed(() => online() && p.active !== false);
  const { catalog, data, incomplete, now, refresh } = catalogResource(enabled, arrivalsCatalog, cachedArrivals);
  const expired = () => !!data() && (data()!.checkedAt > now() || data()!.expiresAt <= now());
  const library = computed(() => new Set(games().flatMap(game => game.productId ? [game.productId.toUpperCase()] : [])));
  const visible = computed(() => (data()?.games ?? []).map(game => ({ ...game, entries: game.entries.filter(entry =>
    !p.platform || p.platform === "all" || (p.platform === "pc" ? entry.platforms.includes("PC") :
      entry.platforms.some(platform => platform === "Xbox One" || platform === "Xbox Series X|S")))
  })).filter(game => game.entries.length > 0));
  return <View class="rounded-lg bg-card p-5 gap-3" testID="arrivals">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("arrivals.title")} /></View>
      <Action id="arrivals-refresh" icon="sync" label={t("leaving.refresh")} disabled={!enabled() || catalog.loading()}
        tap={refresh} />
    </View>
    <Caption text={t("arrivals.scope")} />
    {catalog.loading() && <Caption text={t("arrivals.loading")} />}
    {!!catalog.error() && <Text role="alert" class="text-sm text-destructive">{t("arrivals.failed")}</Text>}
    {!online() && !catalog.loading() && <Caption text={t(data() ? "catalog.cached" : "arrivals.offline")} />}
    {data() && <>
        <Caption text={t("leaving.updated", { date: dateS(data()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />
        {expired() && <Caption text={t("catalog.expired")} />}
        {(data()!.partial || incomplete()) && <Caption text={t("arrivals.partial")} />}
        {visible().map(game => <View testID={"arrival-" + game.id} class="border-t border-border py-2 gap-2">
          <Button class="w-full py-1 focus-visible:ring-2 focus-visible:ring-ring" accessibilityLabel={game.title}
              testID={"arrival-open-" + game.id} onPress={() => previewProduct({
                id: game.id, title: game.title, platforms: game.entries.flatMap(entry => entry.platforms),
              })}>
            <Text class="text-sm font-semibold text-foreground">{game.title}</Text>
          </Button>
          {library().has(game.id.toUpperCase()) && <Caption text={t("catalog.inLibrary")} />}
          {game.entries.map(entry => <View class="gap-1">
            <Caption text={t("arrivals.platforms", { platforms: entry.platforms.join(" · ") || t("arrivals.unknown") })} />
            <View class="flex-row flex-wrap gap-2">
              <Text class="text-sm text-foreground">{t("arrivals.entry", { date: entry.date == null ? t("arrivals.pending") :
                dateS(entry.date, { dateStyle: "medium", timeStyle: "short" }) })}</Text>
              {!expired() && entry.date != null && <Text class="text-sm font-semibold text-primary">{arrivalDays(entry.date, now()) === 0 ? t("arrivals.available") :
                t(arrivalDays(entry.date, now()) === 1 ? "arrivals.dayLeft" : "arrivals.daysLeft", { days: arrivalDays(entry.date, now()) })}</Text>}
            </View>
            <Caption text={t("arrivals.minimum", { plans: entry.plans.join(" / ") || t("arrivals.unknown") })} />
          </View>)}
        </View>)}
        {!visible().length && !data()!.partial && <Caption text={t(p.platform && p.platform !== "all" ? "catalog.filteredEmpty" : "arrivals.none")} />}
      </>}
  </View>;
}
