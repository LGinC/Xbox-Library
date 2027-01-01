import { monthStart } from "../services/calendar";
import { Clipboard, token, computed, locale, signal, Scroll, Text, View } from "nsh";
import { Bars, Collection, Personal, Ratings } from "../components/Reports";
import { PlayStats, Recap, SyncHistory } from "../components/Recap";
import { Spending } from "../components/Spending";
import { PassValue } from "../components/PassValue";
import { analyze, summaryText, type BacklogKey, type Summary } from "../services/report";
import { t } from "nsh/i18n";
import { HU, dateS, fmtMin, fmtRatio, genreName, nf } from "../core/i18n.js";
import { byId, index, state } from "../core/state";
import { Action, Caption, Choice, Heading, Meter, pad, wide } from "../ui/controls";
import { busy } from "../store";
import { openDiscovery, preference } from "../core/edits";

function Overview(p: { stats: () => Summary }) {
  const stats = p.stats;
  const top = computed(() => stats().top.map(({ id, minutes }) => ({
    label: byId().get(id)!.title, game: byId().get(id), value: minutes, text: fmtMin(minutes),
  })));
  const values = computed(() => stats().averages.map((avg, i) => ({
    label: t((["sort.user", "sort.meta", "app.rating"] as const)[i]), value: avg ?? 0, text: avg == null ? "—" : fmtRatio(nf(avg, 1), 10),
  })));
  const gaps = computed(() => stats().gaps.map(x => ({
    label: byId().get(x.id)!.title, game: byId().get(x.id), value: x.gap, text: nf(x.user, 1) + "  /  " + nf(x.meta, 1),
  })));
  const playtime = () => stats().time.map((value, i) => ({ label: ["< 2", "2–10", "10–40", "40+"][i] + " " + HU(), value }));
  const genres = () => stats().topGenres.map(({ label, value }) => ({ label: genreName(label), value }));
  const purchases = () => Object.entries<number>(stats().purchases).reverse().map(([label, value]) => ({ label, value }));
  const daily = () => state().settings.daily;
  const backlog = () => stats().backlogs[state().statsList as BacklogKey] ?? stats().backlogs.backlog;
  const days = () => Math.ceil(backlog().hours / Math.max(.5, daily()));
  const finish = () => dateS(Date.now() + days() * 86400000, { month: "short", year: "numeric" });
  return <View class="gap-4" style={{ flexDirection: wide() ? "row" : "column" }}>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <View class="rounded-lg bg-card gap-4 p-5">
        <Heading text={t("calc")} />
        <Choice label={t("stats.listScope")} value={state().statsList} width={wide() ? 300 : 260}
          options={{ backlog: t("stats.listBacklog"), later: t("stats.listLater"), good: t("stats.listGood"), all: t("stats.listAll") }}
          change={value => preference("backlogList", value)} />
        <View class="flex-row justify-between items-center">
          <Caption text={t("daily")} />
          <Choice label={t("daily")} value={String(daily())} width={138}
            options={Object.fromEntries(Array.from({ length: 16 }, (_, i) => (i + 1) / 2).map(v => [v, v.toLocaleString(locale()) + " " + HU()]))}
            change={v => preference("daily", Number(v))} />
        </View>
        <Caption text={backlog().known ? t("calcResult", {
          backlog: backlog().count, known: backlog().known, hours: nf(backlog().hours, 1), days: days(),
        }) : backlog().count ? t("details.noLength") : t("stats.noBacklogGames")} />
        {backlog().known > 0 && <Caption text={t("stats.finishEstimate", { date: finish() })} />}
        <Meter fraction={backlog().known / Math.max(1, backlog().count)} />
      </View>
      <Bars title={t("popular")} data={top()} />
      <PlayStats played={stats().played} counts={stats().playCounts} />
      <Bars title={t("timeDist")} data={playtime()} color={token("info")} />
      <Bars title={t("byYear")} data={purchases()} />
    </View>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <View class="rounded-lg bg-card p-5 gap-3" testID="stats-pass-navigation">
        <Heading text={t("device.gamePass")} />
        <View class="flex-row flex-wrap gap-2">
          {([["catalog", "discover.catalog"], ["arrivals", "arrivals.title"], ["leaving", "leaving.title"]] as const).map(([name, label]) =>
            <Action id={"stats-pass-" + name} label={t(label)} tap={() => openDiscovery("pass", name)} />)}
        </View>
      </View>
      <Bars title={t("ratingCompare")} data={values()} color={token("info")} />
      <Bars title={t("gap")} data={gaps()} color={token("warning")} />
      <Bars title={t("genre")} data={genres()} />
    </View>
  </View>;
}

const tab = signal("overview");

export function Stats() {
  const stats = computed(() => index().summary(true, monthStart) as Summary);
  const data = computed(() => analyze(stats()));
  const copied = signal<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try { copied.set(await Clipboard.writeText(summaryText(data(), state().gamertag)) === "failed" ? "failed" : "copied"); }
    catch { copied.set("failed"); }
  }
  const missing = () => [
    tab() !== "recap" && !stats().minutes ? t("stats.missingPlaytime") : "",
    stats().scores.reduce((total, value) => total + value, 0) < stats().count * .5 && !busy() ? t("stats.missingScores") : "",
  ].filter(Boolean);
  return <Scroll class="flex-1" testID="stats-page" contentStyle={{ paddingHorizontal: pad(), paddingVertical: 26, gap: 18 }}>
    <View class="flex-row flex-wrap items-center justify-between gap-3">
      <Text role="header" class="text-2xl font-bold text-foreground">{t("views.stats")}</Text>
      {tab() !== "pass" && <View class="flex-row flex-wrap items-center gap-2" style={{ maxWidth: "100%", flexShrink: 1 }}>
        <Action id="copy-summary" label={t(copied() === "copied" ? "stats.copiedSummary" : "stats.copySummary")} tap={copy} />
        <Choice label={t("ownership")} value={state().statsScope} options={{ all: t("views.all"), owned: t("filters.owned") }}
          change={value => preference("statsScope", value)} />
      </View>}
    </View>
    {tab() !== "pass" && copied() === "failed" && <Caption text={t("stats.copySummaryFailed")} />}
    {tab() !== "pass" && <View class="flex-row flex-wrap justify-between gap-4 border-y border-border py-5">
      {(["overview.games", "overview.played", "overview.unplayed", "overview.playtime", "app.achievements"] as const).map((label, i) =>
        (label !== "overview.playtime" || tab() !== "recap") && <View class="gap-1">
          <Caption text={t(label)} />
          <Text class="text-xl text-foreground font-semibold">
            {[stats().count, stats().played, stats().count - stats().played, fmtMin(stats().minutes) || "—",
              stats().achievements ? fmtRatio(stats().unlocked, stats().achievements) : stats().unlocked][i]}
          </Text>
        </View>)}
    </View>}
    <View class="flex-row flex-wrap gap-2">
      {(["overview", "personal", "collection", "ratings"] as const).map(name => <Action label={t(`report.${name}`)} id={"report-" + name}
        active={tab() === name} flat tap={() => tab.set(name)} />)}
      {([["recap", "activity.recap"], ["history", "activity.title"], ["spending", "spending.title"], ["pass", "pass.title"]] as const).map(([name,key]) =>
        <Action label={t(key)} id={"report-" + name} active={tab() === name} flat tap={() => tab.set(name)} />)}
    </View>
    {tab() === "pass" ? <PassValue /> : tab() === "recap" ? <Recap /> : tab() === "history" ? <SyncHistory /> : tab() === "spending" ? <Spending /> :
      tab() === "personal" ? <Personal data={data()} /> : tab() === "collection" ? <Collection data={data()} /> :
      tab() === "ratings" ? <Ratings data={data()} /> : <Overview stats={stats} />}
    {tab() !== "pass" && stats().count > 0 && missing().length > 0 && <Caption text={t("stats.missingData", { details: missing().join(" · ") })} />}
  </Scroll>;
}
