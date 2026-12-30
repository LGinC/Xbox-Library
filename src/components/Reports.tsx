import { Canvas, computed, Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { nf, fmtH, fmtRatio, HU } from "../core/i18n.js";
import { sameData, type Game } from "../core/state";
import { deviceName } from "../services/labels";
import type { Report } from "../services/report";
import { details } from "../store";
import { toggle } from "../core/edits";
import { Action, Caption, Heading, Meter, wide } from "../ui/controls";
import { Cover, hours, Score } from "./Game";

type Bar = { label: string; value: number; game?: Game; text?: string };
export function Bars(p: { title: string; data: Bar[]; color?: string; max?: number }) {
  const bars = computed(() => p.data, { equals: sameData });
  const max = computed(() => p.max ?? Math.max(1, ...bars().map(b => b.value)));
  return <View class="p-5 gap-4 rounded-lg bg-card">
    <Heading text={p.title} />
    {bars().length ? bars().map(bar =>
      <Button disabled={!bar.game} onPress={() => details(bar.game!)} class="gap-2 rounded focus-visible:ring-2 focus-visible:ring-ring">
        <View class="flex-row items-center gap-4">
          <Text class="flex-1 text-sm text-secondary-foreground line-clamp-1">{bar.label}</Text>
          <Text class="text-sm font-semibold text-foreground">{bar.text ?? nf(bar.value)}</Text>
        </View>
        <Meter fraction={bar.value / max()} color={p.color} />
      </Button>) : <Caption text={t("noData")} />}
  </View>;
}

export function Ratings(p: { data: Report }) {
  const scores = () => p.data.ratings;
  const hasScores = computed(() => scores().length > 0);
  const avg = (played: boolean) => {
    const value = played ? p.data.playedAvg : p.data.unplayedAvg;
    return { label: t(played ? "stats.playedAvg" : "stats.unplayedAvg"), value: value ?? 0, text: value == null ? "—" : nf(value, 1) };
  };
  const personal = computed(() => p.data.personalRatings, { equals: sameData });
  const difference = (items: typeof p.data.personalRatings.higher) => items.map(item => ({
    label: p.data.byId.get(item.id)?.title ?? item.id, game: p.data.byId.get(item.id), value: Math.abs(item.gap),
    text: t("stats.personalVsCrowd", { mine: nf(item.mine), crowd: nf(item.user, 1) }),
  }));
  return <View class="gap-4">
    <View class="rounded-lg bg-card p-5 gap-3">
      <Heading text={t("stats.personalRatings")} />
      {personal().count ? <View class="gap-1">
        <Caption text={t("stats.ratedCount", { count: personal().count })} />
        <Caption text={t("stats.personalAverages", {
          mine: nf(personal().average, 1), crowd: personal().crowdAverage == null ? "—" : nf(personal().crowdAverage, 1),
        })} />
        {personal().correlation != null && <Caption text={t("stats.personalCorrelation", { value: nf(personal().correlation, 2) })} />}
      </View> : <Caption text={t("stats.noPersonalRatings")} />}
    </View>
    {personal().count > 0 && <Bars title={t("stats.personalDistribution")} data={personal().distribution.map((value, index) => ({ label: String(index + 1), value }))} />}
    {personal().higher.length > 0 && <Bars title={t("stats.personalHigher")} data={difference(personal().higher)} />}
    {personal().lower.length > 0 && <Bars title={t("stats.personalLower")} color={token("info")} data={difference(personal().lower)} />}
    <View class="rounded-lg bg-card p-5 gap-3">
      <Heading text={t("stats.playersVsCritics")} />
      {hasScores() ? <View class="gap-2">
        <Caption text={t("sort.user") + "  ↑  10"} />
        <Canvas class="w-full h-[220px]" draw={(ctx, { width, height }) => {
          ctx.strokeStyle = token("border");
          ctx.beginPath();
          for (let i = 0; i <= 5; i++) {
            ctx.moveTo(width * i / 5, 0); ctx.lineTo(width * i / 5, height);
            ctx.moveTo(0, height * i / 5); ctx.lineTo(width, height * i / 5);
          }
          ctx.moveTo(0, height); ctx.lineTo(width, 0); ctx.stroke();
          for (const r of scores()) {
            ctx.fillStyle = token(r.user >= r.meta ? "primary" : "info");
            ctx.beginPath();
            ctx.arc(width * r.meta / 10, height * (1 - r.user / 10), 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }} />
        <View class="flex-row justify-between" style={{ direction: "ltr" }}><Caption text="0" /><Caption text={t("sort.meta") + "  →  100"} /></View>
      </View> : <Caption text={t("noData")} />}
    </View>
    <Bars title={t("stats.scoreDistribution")} data={p.data.scores.map((value, i) => ({
      value, label: i === 0 ? "< 6" : i === 4 ? "9–10" : (i + 5) + "–" + nf(i + 5.9, 1),
    }))} />
    <Bars title={t("stats.playedVsWaiting")} data={[avg(true), avg(false)]} max={10} />
    <Bars title={t("stats.relationships") + "  ·  Spearman ρ"} max={1} color={token("info")} data={p.data.relations.map(item => ({
      label: t(item.key) + "  ·  n=" + item.count, value: Math.abs(item.r), text: nf(item.r, 2),
    }))} />
  </View>;
}

export function Collection(p: { data: Report }) {
  const months = () => p.data.months.filter(item => item.value > 0).reverse();
  return <View class="gap-4" style={{ flexDirection: wide() ? "row" : "column" }}>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <Bars title={t("stats.libraryFunnel")} data={[
        { label: t("overview.games"), value: p.data.count },
        { label: t("stats.launchedLeastOnce"), value: p.data.touched },
        { label: t("stats.halfAchievements"), value: p.data.half },
        { label: t("stats.allAchievements"), value: p.data.completed },
      ]} />
      <Bars title={t("stats.devices")} color={token("info")} data={Object.entries(p.data.devices).map(([code, value]) => ({ label: deviceName(code), value })).sort((a,b) => b.value - a.value)} />
      <Bars title={t("stats.eras")} data={Object.entries(p.data.eras).map(([decade, value]) => ({ label: decade + "–" + (Number(decade)+9), value })).sort((a,b) => a.label.localeCompare(b.label))} />
      <Bars title={t("stats.series")} data={p.data.series.map(({ name, count, hours }) => ({ label: name, value: count, text: count + "  ·  " + fmtH(hours) + " " + HU() }))} />
    </View>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <Bars title={t("ownership")} data={[{ label: t("filters.owned"), value: p.data.owned }, { label: t("stats.gamePassFree"), value: p.data.count - p.data.owned }]} />
      <Bars title={t("lengthRatio")} color={token("info")} data={p.data.lengths.map((value,i) => ({ label: ["< " + nf(.5, 1) + "×", nf(.5, 1) + "–1×", "1–2×", "≥ 2×"][i], value }))} />
      <Bars title={t("stats.recentActivity")} data={months()} />
      <Caption text={t("stats.last24MonthsByMonthLast")} />
    </View>
  </View>;
}

function GameLink(p: { game: Game; title?: string; later?: boolean }) {
  const saved = () => !!p.game.mark?.later;
  return <View class="flex-row items-center gap-3">
    <Button onPress={() => details(p.game)} class="flex-1 flex-row items-center gap-3 rounded hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
      <Cover game={p.game} width={56} height={44} />
      <View class="flex-1 gap-1">
        {!!p.title && <Caption text={p.title} />}
        <Text class="text-sm text-foreground font-semibold line-clamp-1">{p.game.title}</Text>
      </View>
      {p.later && <Caption text={hours(p.game.hours)} />}
      <Score n={p.game.score?.user} />
    </Button>
    {p.later && <Action label={t(saved() ? "later.remove" : "later.add")} tap={() => toggle(p.game, "later")} icon="heart" iconOnly flat active={saved()} />}
  </View>;
}

function LaterReport(p: { data: Report }) {
  const later = computed(() => p.data.laterInfo, { equals: sameData });
  const suggestion = computed(() => later().suggestion && p.data.byId.get(later().suggestion!.id), { equals: sameData });
  const oldest = computed(() => later().oldest && p.data.byId.get(later().oldest!.id), { equals: sameData });
  const waiting = () => Math.max(0, Math.floor((Date.now() - (later().oldest?.at ?? Date.now())) / 86400000));
  return <View class="bg-card rounded-lg p-5 gap-3">
    <Heading text={t("stats.laterReport")} />
    <Caption text={t("stats.laterCounts", { count: later().count, played: later().count - later().open })} />
    <Caption text={t("stats.laterHours", { hours: fmtH(later().hours) + " " + HU(), known: later().known, count: later().open })} />
    <Caption text={t("stats.laterScores", {
      later: later().average == null ? "—" : nf(later().average, 1),
      library: later().libraryAverage == null ? "—" : nf(later().libraryAverage, 1),
    })} />
    <Caption text={t("stats.laterLengths", { short: later().short, long: later().long })} />
    {suggestion() && <GameLink game={suggestion()!} title={t("stats.laterSuggestion")} later />}
    {oldest() && <GameLink game={oldest()!} title={t("stats.laterOldest", { days: waiting() })} later />}
  </View>;
}

export function Personal(p: { data: Report }) {
  const profile = () => p.data.profile;
  const hasLater = computed(() => p.data.laterInfo.count > 0);
  const picks = computed(() => p.data.picks, { equals: sameData });
  const awards = computed(() => p.data.awards, { equals: sameData });
  return <View class="gap-4" style={{ flexDirection: wide() ? "row" : "column" }}>
    <View class="gap-4" style={{ flex: wide() ? 1 : undefined }}>
      <View class="bg-card rounded-lg p-5 gap-3">
        <Caption text={t("stats.playerType")} />
        <Text class="text-2xl font-bold text-primary">{t(profile().kind)}</Text>
        {profile().traits.length > 0 && <Caption text={profile().traits.map(key => t(key)).join("  ·  ")} />}
        <Text class="text-sm text-foreground">{t("stats.level") + " " + profile().level + "  ·  " + nf(profile().xp) + " XP"}</Text>
        <Meter fraction={profile().progress} />
        <Caption text={t("stats.gamerscore") + "  " + fmtRatio(nf(p.data.gs), nf(p.data.possible))} />
      </View>
      <Bars title={t("stats.reportCard")} max={5} data={profile().grades.map(item => ({ label: t(item.key), value: item.grade, text: fmtRatio(item.grade, 5) }))} />
      {hasLater() && <LaterReport data={p.data} />}
      {picks().map(group => <View class="bg-card rounded-lg p-5 gap-3">
        <Heading text={t(group.key)} />
        {group.ids.map(id => <GameLink game={p.data.byId.get(id)!} later />)}
      </View>)}
    </View>
    <View class="gap-4 rounded-lg bg-card p-5 self-start" style={{ width: wide() ? "49%" : "100%" }}>
      <Heading text={t("stats.libraryAwards")} />
      {awards().length ? awards().map(item => <GameLink game={p.data.byId.get(item.id)!} title={t(item.key)} />) : <Caption text={t("noData")} />}
    </View>
  </View>;
}
