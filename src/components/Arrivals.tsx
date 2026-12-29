import { computed, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { dateS } from "../core/i18n.js";
import { state } from "../core/state";
import { arrivalDays, arrivalsCatalog, arrivalsExpiry } from "../services/arrivals";
import { catalogResource } from "../services/catalog-cache";
import { previewProduct } from "../store";
import { Action, Caption, Heading } from "../ui/controls";

export function Arrivals() {
  const enabled = computed(() => state().settings.online !== false);
  const { catalog, now, refresh } = catalogResource(enabled, arrivalsCatalog, arrivalsExpiry);
  return <View class="rounded-lg bg-card p-5 gap-3" testID="arrivals">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("arrivals.title")} /></View>
      <Action id="arrivals-refresh" icon="sync" label={t("leaving.refresh")} disabled={!enabled() || catalog.loading()}
        tap={refresh} />
    </View>
    <Caption text={t("arrivals.scope")} />
    {!enabled() ? <Caption text={t("arrivals.offline")} /> :
      catalog.loading() ? <Caption text={t("arrivals.loading")} /> :
      catalog.error() ? <Text role="alert" class="text-sm text-destructive">{t("arrivals.failed")}</Text> : catalog() && <>
        <Caption text={t("leaving.updated", { date: dateS(catalog()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />
        {catalog()!.partial && <Caption text={t("arrivals.partial")} />}
        {catalog()!.games.map(game => <View testID={"arrival-" + game.id} class="border-t border-border py-2 gap-2">
          <Button class="w-full py-1 focus-visible:ring-2 focus-visible:ring-ring" accessibilityLabel={game.title}
              testID={"arrival-open-" + game.id} onPress={() => previewProduct({
                id: game.id, title: game.title, platforms: game.entries.flatMap(entry => entry.platforms),
              })}>
            <Text class="text-sm font-semibold text-foreground">{game.title}</Text>
          </Button>
          {game.entries.map(entry => <View class="gap-1">
            <Caption text={t("arrivals.platforms", { platforms: entry.platforms.join(" · ") || t("arrivals.unknown") })} />
            <View class="flex-row flex-wrap gap-2">
              <Text class="text-sm text-foreground">{t("arrivals.entry", { date: entry.date == null ? t("arrivals.pending") :
                dateS(entry.date, { dateStyle: "medium", timeStyle: "short" }) })}</Text>
              {entry.date != null && <Text class="text-sm font-semibold text-primary">{arrivalDays(entry.date, now()) === 0 ? t("arrivals.available") :
                t(arrivalDays(entry.date, now()) === 1 ? "arrivals.dayLeft" : "arrivals.daysLeft", { days: arrivalDays(entry.date, now()) })}</Text>}
            </View>
            <Caption text={t("arrivals.minimum", { plans: entry.plans.join(" / ") || t("arrivals.unknown") })} />
          </View>)}
        </View>)}
        {!catalog()!.games.length && !catalog()!.partial && <Caption text={t("arrivals.none")} />}
      </>}
  </View>;
}
