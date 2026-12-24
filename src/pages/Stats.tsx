import { token, computed, locale, signal, Scroll, Text, View } from "nsh";
import { Bars, Collection, Personal, Ratings } from "../components/Reports";
import { analyze, type Summary } from "../services/report";
import { t } from "nsh/i18n";
import { HU, fmtMin, genreName, nf } from "../core/i18n.js";
import { byId, index, state } from "../core/state";
import { Action, Caption, Choice, Heading, Meter, pad, wide } from "../ui/controls";
import { preference } from "../store";

function summary() {
  return index().summary(true) as Summary;
}

function Overview() {
  const stats = computed(summary);
  const top = computed(() => stats().top.map(({ id, minutes }) => ({
    label: byId().get(id)!.title, game: byId().get(id), value: minutes, text: fmtMin(minutes),
  })));
  const values = computed(() => stats().averages.map((avg, i) => ({
    label: t((["sort.user", "sort.meta", "app.rating"] as const)[i]), value: avg ?? 0, text: avg == null ? "—" : nf(avg, 1) + " / 10",
  })));
  const gaps = computed(() => stats().gaps.map(x => ({
    label: byId().get(x.id)!.title, game: byId().get(x.id), value: x.gap, text: nf(x.user, 1) + "  /  " + nf(x.meta, 1),
  })));
  const playtime = () => stats().time.map((value, i) => ({ label: ["< 2", "2–10", "10–40", "40+"][i] + " " + HU(), value }));
  const genres = () => stats().topGenres.map(({ label, value }) => ({ label: genreName(label), value }));
  const purchases = () => Object.entries<number>(stats().purchases).reverse().map(([label, value]) => ({ label, value }));
  const daily = () => state().settings.daily;
  return <View class="gap-4" style={{ flexDirection: wide() ? "row" : "column" }}>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <View class="rounded-lg bg-card gap-4 p-5">
        <Heading text={t("calc")} />
        <View class="flex-row justify-between items-center">
          <Caption text={t("daily")} />
          <Choice label={t("daily")} value={String(daily())} width={138} options={Object.fromEntries([.5, 1, 1.5, 2, 3, 4, 6, 8].map(v => [v, v.toLocaleString(locale()) + " " + HU()]))}
            change={v => preference("daily", Number(v))} />
        </View>
        <Caption text={stats().known ? t("calcResult", {
          backlog: stats().backlog, known: stats().known, hours: nf(stats().hours, 1), days: stats().days,
        }) : t("details.noLength")} />
        <Meter fraction={stats().known / Math.max(1, stats().backlog)} />
      </View>
      <Bars title={t("popular")} data={top()} />
      <Bars title={t("timeDist")} data={playtime()} color={token("info")} />
      <Bars title={t("byYear")} data={purchases()} />
    </View>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <Bars title={t("ratingCompare")} data={values()} color={token("info")} />
      <Bars title={t("gap")} data={gaps()} color={token("warning")} />
      <Bars title={t("genre")} data={genres()} />
    </View>
  </View>;
}

export function Stats() {
  const tab = signal("overview");
  const stats = computed(summary);
  const data = computed(() => analyze(stats()));
  return <Scroll class="flex-1" testID="stats-page" contentStyle={{ paddingHorizontal: pad(), paddingVertical: 26, gap: 18 }}>
    <View class="flex-row items-center justify-between">
      <Text role="header" class="text-2xl font-bold text-foreground">{t("views.stats")}</Text>
      <Choice label={t("ownership")} value={state().statsScope} options={{ all: t("views.all"), owned: t("filters.owned") }}
        change={value => preference("statsScope", value)} />
    </View>
    <View class="flex-row flex-wrap justify-between gap-4 border-y border-border py-5">
      {(["overview.games", "overview.played", "overview.unplayed", "overview.playtime", "app.achievements"] as const).map((label, i) =>
        <View class="gap-1">
          <Caption text={t(label)} />
          <Text class="text-xl text-foreground font-semibold">
            {[stats().count, stats().played, stats().count - stats().played, fmtMin(stats().minutes) || "—", stats().unlocked + " / " + stats().achievements][i]}
          </Text>
        </View>)}
    </View>
    <View class="flex-row flex-wrap gap-2">
      {(["overview", "personal", "collection", "ratings"] as const).map(name => <Action label={t(`report.${name}`)} id={"report-" + name}
        active={tab() === name} flat tap={() => tab.set(name)} />)}
    </View>
    {tab() === "personal" ? <Personal data={data()} /> : tab() === "collection" ? <Collection data={data()} /> :
      tab() === "ratings" ? <Ratings data={data()} /> : <Overview />}
  </Scroll>;
}
