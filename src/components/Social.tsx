import { computed, Image, linkedSignal, openUrl, signal, Text, View, type Resource } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Social, type CapturePage, type SocialPlayer } from "xbox-native";
import { dateS, nf } from "../core/i18n.js";
import { state, type Game } from "../core/state";
import { card, checking, forSession, online, profile, session, switching, watchCard } from "../services/social";
import { connect } from "../services/sync";
import { busy } from "../store";
import { Action, Caption, Heading, Icon } from "../ui/controls";

type Group = "friends" | "recent" | "played";
type Tab = Group | "screenshots" | "clips";

function Feedback(p: { request: Resource<unknown> }) {
  const error = () => {
    const e = p.request.error();
    return (e instanceof Error ? e.message : e) === "social.restricted" ? t("social.restricted") : t("social.failed");
  };
  return <View class="flex-row items-center gap-2">
    {p.request.loading() || !p.request.error() ? <Caption text={t("social.loading")} /> : <>
      <Text role="alert" class="flex-1 text-sm text-muted-foreground">{error()}</Text>
      <Action flat icon="sync" label={t("details.retry")} tap={() => p.request.refetch()} />
    </>}
  </View>;
}

function Player(p: { player: SocialPlayer }) {
  const pending = linkedSignal(() => p.player.avatar);
  const activity = () => p.player.activity ?? (p.player.online == null ? "" : t(p.player.online ? "social.online" : "social.offline"));
  return <View class="flex-1 flex-row items-center gap-3">
    <View class="size-10 rounded-full overflow-hidden items-center justify-center bg-secondary">
      {!!pending() || !p.player.avatar ? <Icon name="pad" /> : null}
      {p.player.avatar && <Image src={p.player.avatar} class="absolute inset-0 w-full h-full" style={{ objectFit: "cover" }}
        onLoad={() => pending.set(null)} />}
    </View>
    <View class="flex-1 gap-1">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm font-semibold text-foreground line-clamp-1">{p.player.gamertag ?? state().gamertag ?? "Xbox"}</Text>
        {p.player.score != null && <Text class="text-sm font-semibold text-foreground">{nf(p.player.score)} G</Text>}
      </View>
      {!!activity() && <Text class={p.player.online ? "text-sm text-primary line-clamp-2" : "text-sm text-muted-foreground line-clamp-2"}>{activity()}</Text>}
    </View>
  </View>;
}

export function PlayerCard() {
  watchCard();
  return <>{session() && <View testID="player-card" class="rounded-lg bg-card px-3 py-2">
    {profile() ? <View class="flex-row items-center gap-2">
      <Player player={profile()!.player} />
      <Action id="player-refresh" flat iconOnly icon="sync" label={t("leaving.refresh")} tap={() => card.refetch()} />
    </View> : <Feedback request={card} />}
  </View>}</>;
}

function Pager(p: { page: number; more: boolean; change: (n: number) => void; refresh: () => void }) {
  return <View class="flex-row flex-wrap items-center gap-2">
    {(p.page > 0 || p.more) && <>
      <Action label={t("details.previous")} disabled={!p.page} tap={() => p.change(p.page - 1)} />
      <Caption text={nf(p.page + 1)} />
      <Action label={t("details.next")} disabled={!p.more} tap={() => p.change(p.page + 1)} />
    </>}
    <Action flat icon="sync" label={t("leaving.refresh")} tap={p.refresh} />
  </View>;
}

function People(p: { group: Group; title?: string }) {
  const people = computed(async () => {
    const user = session();
    if (user) return forSession(user, Social.people(user.account, user.lang, p.group, p.title ?? null));
  });
  const page = linkedSignal(() => { people(); return 0; });
  const visible = computed(() => people()?.slice(page() * 8, page() * 8 + 8));
  return <>{people.state() !== "ready" ? <Feedback request={people} /> : <>
    {visible()?.length ? visible()!.map(player => <View class="flex-row border-t border-border py-2"><Player player={player} /></View>) :
      <Caption text={t("social.noPlayers")} />}
    <Pager page={page()} change={page.set} more={(page() + 1) * 8 < (people()?.length ?? 0)} refresh={() => people.refetch()} />
  </>}</>;
}

function Recording(p: { item: CapturePage["items"][number] }) {
  const user = session();
  const failed = signal(false);
  const summary = () => {
    const { date, duration, caption } = p.item;
    return [date && dateS(date, { dateStyle: "medium", timeStyle: "short" }),
      duration && `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}`, caption].filter(Boolean).join(" · ");
  };
  async function open() {
    const { url, expires } = p.item;
    if (!user || user !== session() || !url) return;
    if (expires && expires <= Date.now()) return failed.set(true);
    try { await openUrl(url); }
    catch { failed.set(true); } // Never include a signed URL in error or status text.
  }
  return <Button class="flex-row border-t border-border gap-3 py-3 items-center hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      disabled={!p.item.url || failed()} accessibilityLabel={p.item.title + " · " + summary()} onPress={open}>
    <Icon name={p.item.duration ? "play" : "fullscreen"} />
    <View class="flex-1 gap-1">
      <Text class="text-sm font-semibold text-foreground line-clamp-1">{p.item.title}</Text>
      {!!summary() && <Text class="text-sm text-muted-foreground line-clamp-2">{summary()}</Text>}
      {(!p.item.url || failed()) && <Caption text={t("social.unavailable")} />}
    </View>
    {!!p.item.url && !failed() && <Text class="text-primary">↗</Text>}
  </Button>;
}

function Captures(p: { clips: boolean; title?: string }) {
  const page = linkedSignal(() => { p.clips; p.title; session(); return 0; });
  const captures = computed(async () => {
    const user = session();
    if (user) return forSession(user, Social.captures(user.account, user.lang, p.clips, p.title ?? null, page()));
  });
  return <>{captures.state() !== "ready" ? <Feedback request={captures} /> : <>
    {captures()?.items.length ? captures()!.items.map(item => <Recording item={item} />) : <Caption text={t("social.noCaptures")} />}
    <Pager page={page()} change={page.set} more={!!captures()?.more} refresh={() => captures.refetch()} />
  </>}</>;
}

function Activity(p: { title?: string }) {
  const active = linkedSignal<Tab | undefined>(() => { session(); p.title; return undefined; });
  const tabs = computed<Tab[]>(() => p.title ? ["played", "screenshots", "clips"] : ["friends", "recent", "screenshots", "clips"]);
  return <View class="gap-2">
    <View class="flex-row flex-wrap gap-2">
      {tabs().map(tab => <Action id={"social-" + tab} label={t(`social.${tab}`)} active={active() === tab}
        tap={() => active.set(active() === tab ? undefined : tab)} />)}
    </View>
    {active() && (active() === "clips" || active() === "screenshots"
      ? <Captures clips={active() === "clips"} title={p.title} /> : <People group={active() as Group} title={p.title} />)}
  </View>;
}

export function Community() {
  const details = computed(() => {
    const info = profile();
    return info ? [info.location, info.tier, info.reputation].filter(Boolean).join(" · ") : "";
  });
  return <View class="rounded-lg bg-card p-4 gap-3" testID="community">
    <Heading text={t("social.title")} />
    <Caption text={t("social.scope")} />
    {!online() ? <Caption text={t("leaving.offline")} /> : switching() || checking() ? <Caption text={t("social.loading")} /> :
      !session() ? <View class="items-start"><Action icon="pad" label={t("setup.connect")} disabled={!!busy()} tap={connect} /></View> : <>
        {!!details() && <Caption text={details()} />}
        {!!profile()?.bio && <Text class="text-sm text-secondary-foreground">{profile()!.bio}</Text>}
        {profile()?.partial && <Caption text={t("social.partial")} />}
        <Activity />
      </>}
  </View>;
}

export function GameSocial(p: { game: Game }) {
  const title = computed(() => p.game.titleId);
  return <>{session() && title() && <Activity title={title()} />}</>;
}
