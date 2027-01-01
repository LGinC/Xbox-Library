import { computed, openUrl, Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Storefront } from "xbox-native";
import { dateS } from "../core/i18n.js";
import { hasGames, state } from "../core/state";
import { attempt, close, libraryTool, openPlay, settingsTool, show } from "../store";
import { catalogRequest } from "../services/products";
import { Action, Caption, Heading, pad } from "../ui/controls";
import { Hunter } from "../components/Hunter";
import { Series } from "../components/Series";
import { Installs } from "../components/Installs";
import { Community, PlayerCard } from "../components/Social";
import { HistoryAudit } from "../components/HistoryAudit";

export function LibraryTools() {
  return <View class="gap-2">
    <Action id="tool-play" icon="pad" label={t("stream.title")} tap={() => openPlay()} />
    <Action id="dice" icon="dice" label={t("pick.title")} disabled={!hasGames()} tap={() => show("pick")} />
    {([["hunter", "hunter.title"], ["series", "series.title"], ["installs", "installs.title"]] as const).map(([key, label]) =>
      <Action id={"tool-" + key} label={t(label)} tap={() => { close(); libraryTool.set(key); }} />)}
  </View>;
}

export function LibraryToolPage() {
  return <View class="flex-1 gap-3 pt-4" testID="library-tool-page" style={{ paddingHorizontal: pad() }}>
    <View class="items-start"><Action id="library-tool-back" label={"‹ " + t("library")} tap={() => libraryTool.set("")} /></View>
    <Scroll class="flex-1" contentStyle={{ gap: 16, paddingBottom: 32 }}>
      {libraryTool() === "hunter" && <Hunter />}
      {libraryTool() === "series" && <Series />}
      {libraryTool() === "installs" && <Installs />}
    </Scroll>
  </View>;
}

function Health() {
  const lang = computed(() => state().lang);
  const online = computed(() => state().settings.online !== false);
  const report = computed(async ({ signal }) => online() ? catalogRequest(signal, token => Storefront.health(token, lang())) : undefined);
  return <View testID="health" class="rounded-lg bg-card p-4 gap-3">
    <View class="flex-row flex-wrap items-center gap-2">
      <Heading text={t("discover.health")} />
      <View class="flex-1" />
      <Action icon="sync" id="health-refresh" label={t("leaving.refresh")} disabled={!online() || report.loading()} tap={() => report.refetch()} />
    </View>
    {!online() ? <Caption text={t("leaving.offline")} /> : report.loading() ? <Caption text={t("leaving.loading")} /> : report.error() ?
      <Text role="alert" class="text-sm text-destructive">{t("discover.healthFailed")}</Text> : report() && <>
      <Text role="status" class={report()!.healthy ? "text-primary font-semibold" : "text-warning font-semibold"}>
        {t(report()!.healthy ? "discover.healthy" : "discover.outage")}
      </Text>
      <Caption text={t("leaving.updated", { date: dateS(report()!.updated, { dateStyle: "medium", timeStyle: "short" }) })} />
      {report()!.services.map(service => <View class="flex-row items-center gap-2 border-t border-border pt-2">
        <Text class="flex-1 text-sm text-foreground">{service.name}</Text>
        <Text class={service.issue ? "flex-1 text-end text-sm text-warning" : "text-sm text-primary"}>{service.issue || t("discover.operational")}</Text>
      </View>)}
    </>}
    <View class="items-start"><Action label={t("discover.health") + " ↗"} tap={() => attempt(() => openUrl("https://support.xbox.com/xbox-live-status"))} /></View>
  </View>;
}

export function SettingsTool() {
  return <View class="gap-4" testID="settings-tool-page">
    <View class="items-start"><Action id="settings-tool-back" label={"‹ " + t("menu.settings")} tap={() => settingsTool.set("")} /></View>
    {settingsTool() === "community" && <><PlayerCard /><Community /></>}
    {settingsTool() === "history" && <HistoryAudit />}
    {settingsTool() === "health" && <Health />}
  </View>;
}
