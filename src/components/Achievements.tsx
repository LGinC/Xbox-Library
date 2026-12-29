import { cleanup, computed, Image, linkedSignal, List, locale, openUrl, signal, Text, View, type Resource } from "nsh";
import { Button, Progress } from "nsh/base";
import { t } from "nsh/i18n";
import { Xbox, type Achievement } from "xbox-native";
import { dateS, fmtPct, nf } from "../core/i18n.js";
import { allAchievements, type Game } from "../core/state";
import { storeImage } from "../core/urls";
import { achievementGuide } from "../services/achievementGuide";
import { attempt, busy, connect } from "../store";
import { Action, Caption, compact, Icon, primary, Sheet, StoreImage } from "../ui/controls";
import mythic from "../../assets/icons/mythic.svg";

const mythicFrame = {
  backgroundColor: "#071c15",
  backgroundImage: "radial-gradient(ellipse at 63% 110%, #20d78042, transparent 68%), " +
    "linear-gradient(100deg, #06432e, #061a13 24%, #092a1d 54%, #0b422b 61%, #09281f 66%, #0c3726 73%, #061a14 91%)",
  borderWidth: 1.5, borderColor: "#44d491",
  boxShadow: "inset 0 0 12px #27db8544, 0 0 10px #13d87e44",
};

function AchievementIcon(p: { item: Achievement; index: number }) {
  const pending = linkedSignal(() => p.item.icon);
  return <View class="items-center justify-center overflow-hidden rounded-md bg-secondary"
      style={{ width: compact() ? 48 : 56, height: compact() ? 48 : 56 }}>
    {(!p.item.icon || pending()) &&
      <Icon name={p.item.name ? "medal" : "lock"} size={24} color={p.item.unlocked ? primary : undefined} />}
    {p.item.icon && <StoreImage testID={"achievement-icon-" + p.index} src={storeImage(p.item.icon, 160)}
      class="absolute inset-0 w-full h-full" onLoad={() => pending.set(null)}
      style={{ objectFit: "cover", filter: p.item.unlocked ? undefined : "grayscale(1)" }} />}
  </View>;
}

function AchievementList(p: { game: Game; items: Resource<Achievement[]> }) {
  const items = p.items;
  const opening = signal(-1);
  const locked = signal(false);
  const visible = computed(() => (items() ?? []).filter(item => !locked() || !item.unlocked));
  const request = new AbortController();
  cleanup(() => request.abort());
  async function guide(item: Achievement, index: number) {
    if (opening() !== -1) return;
    opening.set(index);
    await attempt(async () => {
      const url = await achievementGuide(p.game.name, item, locale(), request.signal);
      if (!request.signal.aborted) await openUrl(url);
    });
    opening.set(-1);
  }
  const signedOut = () => {
    const error = items.error();
    return (error instanceof Error ? error.message : error) === "auth.expired";
  };
  return <View class="gap-3">
    {!p.game.titleId || signedOut() ? <View class="items-start gap-3">
      <Caption text={t(p.game.titleId ? "details.achievementsSignIn" : "details.achievementsNoTitle")} />
      <Action id="achievements-connect" label={t(p.game.titleId ? "setup.connect" : "library.refreshXbox")}
        icon="sync" disabled={!!busy()} tap={connect} />
    </View> : items.loading() ? <Caption text={t("details.achievementsLoading")} /> :
      items.error() ? <View class="items-start gap-3">
        <Text role="alert" class="text-sm text-destructive">{t("details.achievementsFailed")}</Text>
        <Action id="achievements-retry" label={t("details.retry")} tap={() => items.refetch()} />
      </View> : items()?.length ? <>
        <View class="flex-row items-center">
          <Action id="locked-only" active={locked()} label={t("play.locked") + " · " + (items() ?? []).filter(i => !i.unlocked).length}
            tap={() => locked.set(!locked())} />
        </View>
        {!visible().length && <Caption text={t("details.achievementComplete")} />}
        <List viewport="parent" each={visible()} estimatedItemSize={108}>
        {(item, index) => <View class="flex-row items-center gap-3 py-3 border-t border-border">
          <AchievementIcon item={item()} index={index()} />
          <View class="flex-1 gap-1">
            <View class="flex-row items-center gap-3">
              <Text class="flex-1 font-semibold text-base text-foreground">{item().name ?? t("details.achievementSecret")}</Text>
              {item().points != null && <Text class="font-semibold text-sm text-foreground">{nf(item().points)} G</Text>}
            </View>
            {!!item().description && <Text class="text-sm text-secondary-foreground">{item().description}</Text>}
            <View class="flex-row items-center gap-1">
              {item().unlocked && <Icon name="check" size={15} color={primary} />}
              <Text class={item().unlocked ? "flex-1 text-xs text-primary" : "flex-1 text-xs text-muted-foreground"}>
                {t(item().unlocked ? "details.achievementUnlocked" : "details.achievementLocked")}
                {item().unlockedAt ? "  ·  " + dateS(item().unlockedAt) : ""}
              </Text>
              <Button testID={"achievement-guide-" + index()} disabled={opening() !== -1}
                  accessibilityLabel={t("details.achievementGuideLabel", { name: item().name ?? t("details.achievementSecret") })}
                  class="h-8 px-2 rounded-md items-center justify-center bg-secondary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() => guide(item(), index())}>
                <Text class="text-xs font-semibold text-primary">{t("details.achievementGuide")}{opening() === index() ? " …" : " ↗"}</Text>
              </Button>
            </View>
          </View>
        </View>}
      </List></> : <Caption text={t("details.achievementsEmpty")} />}
  </View>;
}

export function Achievements(p: { game: Game }) {
  const open = signal(false);
  const syncedTotal = computed(() => {
    const ach = p.game.ach;
    return ach?.total && ach.total >= ach.cur ? ach.total : undefined;
  });
  // TitleHub can omit the total even when it reports unlocks and Gamerscore.
  const requestId = computed(() => {
    const { ach, titleId } = p.game;
    return open() || (!syncedTotal() && (ach?.cur || ach?.gsTotal)) ? titleId : undefined;
  });
  const items = computed(async () => requestId() ? Xbox.achievements(requestId()!, locale()) : []);
  const summary = computed(() => {
    const { ach } = p.game;
    const list = !syncedTotal() && items.state() === "ready" ? items() : undefined;
    const earned = ach?.cur ?? 0;
    const total = syncedTotal() ?? (list?.length && list.length >= earned ? list.length : undefined);
    const progress = total && ach ? 100 * earned / total : p.game.progress;
    const complete = allAchievements(p.game, total);
    const title = t("app.achievements") + (progress != null ? "  " + fmtPct(progress) : "");
    const stats = ach ? t(total ? "details.achievementStats" : "details.achievementsEarned", {
      earned, total: total ?? "—", points: ach.gs ?? "—", possible: ach.gsTotal || "—",
    }) : "";
    return { progress, complete, title, stats };
  });
  return <>
    <Button testID="details-achievements" onPress={() => open.set(true)}
        accessibilityLabel={[summary().title, summary().complete && t("details.achievementComplete"), summary().stats].filter(Boolean).join(" · ")}
        class="flex-row items-center gap-3 rounded-md bg-secondary p-3 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        style={summary().complete ? mythicFrame : undefined}
        hoverStyle={summary().complete ? { borderColor: "#aeffda" } : undefined}>
      {summary().complete && <Image testID="mythic-emblem" src={mythic} class={compact() ? "size-12" : "size-[68px]"} />}
      <View class="flex-1 gap-2">
        {summary().complete ? <View testID="achievement-complete" class="flex-row items-center justify-between gap-2">
          <Text class="shrink text-lg font-bold text-foreground">{t("details.achievementComplete")}</Text>
          <Text class="text-xl font-bold" style={{ color: "#bcffdc" }}>{fmtPct(100)}</Text>
        </View> : <Text class="text-base font-semibold text-foreground">{summary().title}</Text>}
        {summary().progress != null && <Progress testID="achievement-progress" value={summary().progress}
          accessibilityLabel={t("app.achievements")} trackClass="h-1.5 rounded bg-track overflow-hidden"
          indicatorClass="h-full rounded" indicatorStyle={summary().complete
            ? { backgroundColor: "#59e89f", backgroundImage: "linear-gradient(90deg, #2eca81, #acffdd 60%, #54e8a4)" }
            : { backgroundColor: primary }} />}
        {!!summary().stats && <Text class="text-sm text-muted-foreground"
          style={summary().complete ? { color: "#c0e7d5" } : undefined}>{summary().stats}</Text>}
      </View>
      <Text class="text-lg text-muted-foreground rtl:-scale-x-100" style={{ writingDirection: "ltr" }}>›</Text>
    </Button>
    {open() && <Sheet open title={t("app.achievements")} close={() => open.set(false)} closeId="achievements-close">
      <View class="flex-row items-center gap-3">
        {summary().complete && <Image src={mythic} class="size-12" />}
        <View class="flex-1 gap-1">
          <Text role="header" class="text-xl font-bold text-foreground">{p.game.title}</Text>
          {!!summary().stats && <Caption text={summary().stats} />}
        </View>
      </View>
      <AchievementList game={p.game} items={items} />
    </Sheet>}
  </>;
}
