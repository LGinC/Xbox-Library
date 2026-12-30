import { computed, effect, Image, linkedSignal, List, locale, openUrl, signal, Text, View, type Resource } from "nsh";
import { Button, Progress } from "nsh/base";
import { t } from "nsh/i18n";
import { Xbox, type Achievement } from "xbox-native";
import { entry, guideUrl, hunter, load, locked as writing, records, saveMark, scope, type Entry } from "../services/hunter";
import { dateS, fmtPct, nf } from "../core/i18n.js";
import { index, type Game } from "../core/state";
import { storeImage } from "../core/urls";
import { attempt, busy } from "../store";
import { connect } from "../services/sync";
import { Action, Caption, compact, Field, Icon, primary, Sheet, StoreImage } from "../ui/controls";
import mythic from "../../assets/icons/mythic.svg";

const mythicFrame = {
  backgroundColor: "#071c15",
  backgroundImage: "radial-gradient(ellipse at 63% 110%, #20d78042, transparent 68%), " +
    "linear-gradient(100deg, #06432e, #061a13 24%, #092a1d 54%, #0b422b 61%, #09281f 66%, #0c3726 73%, #061a14 91%)",
  borderWidth: 1.5, borderColor: "#44d491",
  boxShadow: "inset 0 0 12px #27db8544, 0 0 10px #13d87e44",
};

function AchievementIcon(p: { item: Achievement; index: number; revealed: boolean }) {
  const icon = computed(() => p.revealed ? p.item.secretIcon : p.item.icon);
  const pending = linkedSignal(() => icon());
  return <View class="items-center justify-center overflow-hidden rounded-md bg-secondary"
      style={{ width: compact() ? 48 : 56, height: compact() ? 48 : 56 }}>
    {(!icon() || pending()) &&
      <Icon name={p.item.name ? "medal" : "lock"} size={24} color={p.item.unlocked ? primary : undefined} />}
    {icon() && <StoreImage testID={"achievement-icon-" + p.index} src={storeImage(icon()!, 160)}
      class="absolute inset-0 w-full h-full" onLoad={() => pending.set(null)}
      style={{ objectFit: "cover", filter: p.item.unlocked ? undefined : "grayscale(1)" }} />}
  </View>;
}

function Note(p: { row: Entry; close: () => void }) {
  const key = p.row.key, current = hunter().marks[key];
  const note = signal(current?.note ?? ""), link = signal(current?.link ?? "");
  const url = computed(() => link().trim().replace(/^https:/i, "https:"));
  const invalid = computed(() => !!url() && !guideUrl(url()));
  function apply() {
    if (invalid()) return;
    const mark = { ...hunter().marks[key] };
    if (note().trim()) mark.note = note().trim(); else delete mark.note;
    if (url()) mark.link = url(); else delete mark.link;
    return saveMark(key, mark, p.close);
  }
  return <Sheet open title={t("app.myNote")} close={p.close} closeId="hunter-note-close">
    <Caption text={p.row.title + " · " + (p.row.item?.name ?? "#" + key.split(":")[2])} />
    <Field id="hunter-note" label={t("app.myNote")} value={note()} edit={note.set} lines={100} max={2000} />
    <Field id="hunter-link" label={t("hunter.link")} value={link()} edit={link.set} />
    {!!current?.link && guideUrl(current.link) && url() === current.link && <View class="items-start">
      <Action label={t("details.achievementGuide") + " ↗"} hint={current.link} tap={() => attempt(() => openUrl(current.link!))} />
    </View>}
    {invalid() && <Text role="alert" class="text-sm text-destructive">{t("hunter.invalid")}</Text>}
    <View class="flex-row flex-wrap gap-2">
      <Action id="hunter-note-save" primary label={t("common.save")} disabled={invalid() || writing()} tap={apply} />
      <Action label={t("common.cancel")} tap={p.close} />
    </View>
  </Sheet>;
}

function AchievementRow(p: { row: Entry; index: number; cross?: boolean; opening: number; guide: () => void; edit: () => void }) {
  const item = () => p.row.item;
  // List cells can be recycled. A reveal is never inherited by a different achievement.
  const revealed = linkedSignal(() => { item(); return false; });
  const hidden = computed(() => !item() || (!!item()?.secret && !revealed()));
  const name = computed(() => !item() ? "#" + p.row.key.split(":")[2] :
    (revealed() ? item()!.secretName : item()!.name) ?? t("details.achievementSecret"));
  const description = computed(() => revealed() ? item()?.secretDescription : item()?.description);
  const mark = () => hunter().marks[p.row.key];
  const link = () => mark()?.link;
  const hint = (label: string) => label + " · " + p.row.title + " · " + name();
  function toggle(field: "pinned" | "favorite") {
    const next = { ...mark() };
    if (next[field]) delete next[field]; else next[field] = true;
    return saveMark(p.row.key, next);
  }
  function open() {
    const url = link();
    if (url && guideUrl(url)) return attempt(() => openUrl(url));
  }
  return <View class="flex-row items-start gap-3 py-3 border-t border-border">
    {item() && <AchievementIcon item={item()!} index={p.index} revealed={revealed()} />}
    <View class="flex-1 gap-1">
      {p.cross && <Caption text={p.row.title} />}
      <View class="flex-row items-center gap-3">
        <Text class="flex-1 font-semibold text-base text-foreground">{name()}</Text>
        {item()?.points != null && <Text class="font-semibold text-sm text-foreground">{nf(item()!.points)} G</Text>}
      </View>
      {!!description() && <Text class="text-sm text-secondary-foreground">{description()}</Text>}
      {item() && <View class="flex-row items-center gap-1">
        {item()!.unlocked && <Icon name="check" size={15} color={primary} />}
        <Text class={item()!.unlocked ? "flex-1 text-xs text-primary" : "flex-1 text-xs text-muted-foreground"}>
          {t(item()!.unlocked ? "details.achievementUnlocked" : "details.achievementLocked")}
          {item()!.unlockedAt ? "  ·  " + dateS(item()!.unlockedAt, p.cross ? { dateStyle: "medium", timeStyle: "short" } : undefined) : ""}
        </Text>
        <Button testID={"achievement-guide-" + p.index} disabled={p.opening !== -1}
            accessibilityLabel={t("details.achievementGuideLabel", { name: name() })}
            class="h-8 px-2 rounded-md items-center justify-center bg-secondary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onPress={p.guide}>
          <Text class="text-xs font-semibold text-primary">{t("details.achievementGuide")}{p.opening === p.index ? " …" : " ↗"}</Text>
        </Button>
      </View>}
      {item()?.rarity != null && <Caption text={t("hunter.rarity") + " · " + fmtPct(item()!.rarity)} />}
      {item()?.unobtainable && <Text class="text-sm text-warning">{t("hunter.unobtainable")}</Text>}
      {!!item()?.secret && !!(item()?.secretName || item()?.secretDescription || item()?.secretIcon) && <View class="items-start">
        <Action id={"achievement-reveal-" + p.index} active={revealed()} label={t(revealed() ? "hunter.hide" : "hunter.reveal")}
          tap={() => revealed.set(!revealed())} />
      </View>}
      {!!p.row.key && !!hunter().xuid && <>
        {!hidden() && !!mark()?.note && <Text class="text-sm text-foreground">{mark()?.note}</Text>}
        <View class="flex-row flex-wrap gap-1">
          <Action iconOnly flat icon="heart" id={"achievement-favorite-" + p.index} active={!!mark()?.favorite}
            disabled={writing()} label={hint(t("hunter.favorite"))} tap={() => toggle("favorite")} />
          <Action iconOnly flat icon="flag" id={"achievement-pin-" + p.index} active={!!mark()?.pinned}
            disabled={writing()} label={hint(t("hunter.pin"))} tap={() => toggle("pinned")} />
          <Action flat id={"achievement-note-" + p.index} label={t("app.myNote")} hint={hint(t("app.myNote"))} tap={p.edit} />
        </View>
        {!hidden() && !!link() && guideUrl(link()!) && <Button testID={"achievement-link-" + p.index}
          accessibilityLabel={t("hunter.link") + " · " + link()} onPress={open}
          class="items-start py-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring">
          <Text class="text-sm text-primary" style={{ numberOfLines: 1, writingDirection: "ltr" }}>{link()} ↗</Text>
        </Button>}
      </>}
    </View>
  </View>;
}

export function AchievementRows(p: { rows: Entry[]; cross?: boolean }) {
  const editing = linkedSignal<Entry | null>(() => { scope(); return null; });
  const opening = linkedSignal(() => { scope(); return -1; });
  let request: AbortController | undefined;
  effect(() => { scope(); return () => request?.abort(); });
  async function guide(row: Entry, index: number) {
    if (opening() !== -1 || !row.item) return;
    const owner = scope(), controller = request = new AbortController();
    opening.set(index);
    await attempt(async () => {
      const url = await Xbox.achievementGuide(row.name, row.item!, locale(), controller.signal);
      if (!controller.signal.aborted && scope() === owner) await openUrl(url);
    });
    if (!controller.signal.aborted && scope() === owner) opening.set(-1);
  }
  return <>
    <List viewport="parent" each={p.rows} estimatedItemSize={152}>
      {(row, index) => <AchievementRow row={row()} index={index()} cross={p.cross} opening={opening()}
        guide={() => guide(row(), index())} edit={() => editing.set(row())} />}
    </List>
    {editing() && <Note row={editing()!} close={() => editing.set(null)} />}
  </>;
}

function AchievementList(p: { game: Game; items: Resource<Achievement[]> }) {
  const items = p.items;
  const locked = signal(false);
  const visible = computed(() => {
    const rows: Entry[] = [], onlyLocked = locked();
    let count = 0;
    for (const item of items() ?? []) {
      if (!item.unlocked) count++;
      if (!onlyLocked || !item.unlocked) rows.push(entry(p.game, item));
    }
    return { rows, count };
  });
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
          <Action id="locked-only" active={locked()} label={t("play.locked") + " · " + visible().count}
            tap={() => locked.set(!locked())} />
        </View>
        {!visible().rows.length && <Caption text={t("details.achievementComplete")} />}
        <AchievementRows rows={visible().rows} />
      </> : <Caption text={t("details.achievementsEmpty")} />}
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
  const items = computed(async ({ signal }) => {
    const id = requestId();
    return id ? scope().cache.get(id) ?? load(id, signal) : [];
  });
  const summary = computed(() => {
    const { ach, titleId } = p.game;
    const list = requestId() && items.state() === "ready" ? items() : titleId ? records().get(titleId) : undefined;
    const earned = ach?.cur ?? 0;
    const total = list?.length && list.length >= (syncedTotal() ?? earned) ? list.length : syncedTotal();
    const progress = total && ach ? 100 * earned / total : p.game.progress;
    const complete = (total && total !== syncedTotal() ? index().completedWithTotal(p.game.id, total) : p.game.completed)
      && !list?.some(item => !item.unlocked);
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
