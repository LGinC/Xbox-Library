import { computed, Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { games, state } from "../core/state";
import { dateS } from "../core/i18n.js";
import { departureDay, leavingCatalog, leavingExpiry, leavingMatches, leavingRemaining, needsLeavingCheck } from "../services/leaving";
import { catalogResource } from "../services/catalog-cache";
import { details } from "../store";
import { Action, Caption, Heading } from "../ui/controls";
import { Score } from "./Game";

function remainingText(left: ReturnType<typeof leavingRemaining>) {
  if (left.kind === "expired") return t("leaving.expired");
  if (left.kind === "days") return t(left.value === 1 ? "leaving.dayLeft" : "leaving.daysLeft", { days: left.value });
  return t(left.value === 1 ? "leaving.hourLeft" : "leaving.hoursLeft", { hours: left.value });
}

function planText(platform: string, plans?: string[]) {
  return platform + " · " + t("arrivals.minimum", { plans: plans?.join(" / ") || t("arrivals.unknown") });
}

export function Leaving() {
  const candidates = computed(() => games().filter(needsLeavingCheck));
  const enabled = computed(() => state().settings.online !== false && candidates().length > 0);
  const { catalog, now, refresh } = catalogResource(enabled, leavingCatalog, leavingExpiry);
  const matches = computed(() => catalog() ? leavingMatches(candidates(), catalog()!) : []);
  const missing = computed(() => candidates().some(game => !game.productId && game.baseProductIds?.length !== 1));
  return <View class={candidates().length ? "rounded-lg bg-card p-5 gap-3" : "hidden"} testID="leaving-soon">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("leaving.title")} /></View>
      <Action id="leaving-refresh" icon="sync" label={t("leaving.refresh")} disabled={!enabled() || catalog.loading()}
        tap={refresh} />
    </View>
    <Caption text={t("leaving.scope")} />
    {state().settings.online === false ? <Caption text={t("leaving.offline")} /> :
      catalog.loading() ? <Caption text={t("leaving.loading")} /> :
      catalog.error() ? <Text role="alert" class="text-sm text-destructive">{t("leaving.failed")}</Text> : <>
        {catalog() && <Caption text={t("leaving.updated", { date: dateS(catalog()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />}
        {catalog() && (!catalog()!.console || !catalog()!.pc || catalog()!.detailsFailed) && <Caption text={t("leaving.partial")} />}
        {matches().length ? matches().map(item => {
          const left = item.exitAt != null ? leavingRemaining(item.exitAt, now()) : undefined;
          return <Button onPress={() => details(item.game)} testID={"leaving-" + item.game.id}
              accessibilityLabel={item.game.title} class="w-full items-start gap-1 py-2 border-t border-border focus-visible:ring-2 focus-visible:ring-ring">
            <View class="w-full flex-row items-start gap-3">
              <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground">{item.game.title}</Text>
              <View class="flex-row items-center gap-1.5 shrink-0" testID={"leaving-mc-" + item.game.id}>
                <Caption text="MC" /><Score n={item.game.score?.meta} critic />
              </View>
            </View>
            {item.exitAt != null && <Caption text={t("leaving.departure", {
              date: dateS(departureDay(item.exitAt), { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }),
            })} />}
            <View class="w-full flex-row flex-wrap items-center gap-2">
              {left && <Text class="text-xs font-semibold" style={{ color: left.kind === "hours" ? token("warning") : token("secondary-foreground") }}>
                {remainingText(left)}
              </Text>}
              {item.base && <Caption text={t("leaving.baseMatch")} />}
            </View>
            {item.console && <View class="w-full" testID={"leaving-plan-xbox-" + item.game.id}>
              <Caption text={planText("Xbox", item.plans?.console)} />
            </View>}
            {item.pc && <View class="w-full" testID={"leaving-plan-pc-" + item.game.id}>
              <Caption text={planText("PC", item.plans?.pc)} />
            </View>}
          </Button>;
        }) : catalog() && <Caption text={t("leaving.none")} />}
        {missing() && <Caption text={t("leaving.missingIds")} />}
      </>}
  </View>;
}
