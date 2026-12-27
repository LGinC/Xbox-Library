import { computed, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { games, state } from "../core/state";
import { dateS } from "../core/i18n.js";
import { leavingCatalog, leavingMatches, needsLeavingCheck } from "../services/leaving";
import { details } from "../store";
import { Action, Caption, Heading } from "../ui/controls";

export function Leaving() {
  const candidates = computed(() => games().filter(needsLeavingCheck));
  const enabled = computed(() => state().settings.online !== false && candidates().length > 0);
  const catalog = computed(async () => enabled() ? leavingCatalog() : undefined);
  const matches = computed(() => catalog() ? leavingMatches(candidates(), catalog()!) : []);
  const missing = computed(() => candidates().some(game => !game.productId && game.baseProductIds?.length !== 1));
  return <View class={candidates().length ? "rounded-lg bg-card p-5 gap-3" : "hidden"} testID="leaving-soon">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("leaving.title")} /></View>
      <Action id="leaving-refresh" icon="sync" label={t("leaving.refresh")} disabled={!enabled() || catalog.loading()}
        tap={() => catalog.refetch()} />
    </View>
    <Caption text={t("leaving.scope")} />
    {state().settings.online === false ? <Caption text={t("leaving.offline")} /> :
      catalog.loading() ? <Caption text={t("leaving.loading")} /> :
      catalog.error() ? <Text role="alert" class="text-sm text-destructive">{t("leaving.failed")}</Text> : <>
        {catalog() && <Caption text={t("leaving.updated", { date: dateS(catalog()!.checkedAt, { dateStyle: "medium", timeStyle: "short" }) })} />}
        {catalog() && (!catalog()!.console || !catalog()!.pc) && <Caption text={t("leaving.partial")} />}
        {matches().length ? matches().map(item => <Button onPress={() => details(item.game)} testID={"leaving-" + item.game.id}
            accessibilityLabel={item.game.title} class="flex-row items-center gap-2 py-2 border-t border-border focus-visible:ring-2 focus-visible:ring-ring">
          <Text class="flex-1 text-sm font-semibold text-foreground">{item.game.title}</Text>
          <Caption text={[item.console && "Xbox", item.pc && "PC", item.base && t("leaving.baseMatch")].filter(Boolean).join(" · ")} />
        </Button>) : catalog() && <Caption text={t("leaving.none")} />}
        {missing() && <Caption text={t("leaving.missingIds")} />}
      </>}
  </View>;
}
