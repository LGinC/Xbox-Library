import { computed, effect, Image, lifecycle, linkedSignal, locale, Scroll, signal, Text, untracked, View, wakeCount, windowSize } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { dateS, fmtH, fmtRatio, HU, nGames, nf } from "../core/i18n.js";
import type { HomeData, HomeFacts } from "xbox-native";
import { games, hasGames, index, page, sameData, state, type Game } from "../core/state";
import { PlayerCard } from "./Social";
import { details, status } from "../store";
import { preference, toggle } from "../core/edits";
import { Action, Caption, Meter, wide } from "../ui/controls";
import { Cover, Score } from "./Game";
import lookout from "../../assets/lookout.webp";

const DAY = 86400000;
const dayKey = (date: Date) => date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
const monthName = (date: Date) => dateS(date, { month: "long" });

function pickReason(game: Game, replay: boolean) {
  const now = Date.now();
  if (replay) {
    const months = game.lastPlayed ? Math.round((now - new Date(game.lastPlayed).getTime()) / DAY / 30) : 0;
    const rating = game.mark?.rating;
    return t("home.replayReason", {
      last: months ? t("home.monthsSinceLastPlay", { months }) : "",
      rating: rating ? t("home.pastRating", { rating }) : "",
    });
  }
  const user = nf(game.score?.user, 1);
  const years = game.acquired ? (now - new Date(game.acquired).getTime()) / DAY / 365 : 0;
  if (game.mark?.later) return t("home.laterReason");
  if (years >= 2) return t("home.waitingYears", { years: nf(years) });
  if (game.hours != null && game.hours <= 8) return t("home.weekendReason", { score: user, hours: fmtH(game.hours), unit: HU() });
  if (game.hours != null && game.hours >= 40) return t("home.adventureReason", { hours: fmtH(game.hours), score: user });
  if (game.score?.userCount != null && game.score.userCount < 300) return t("home.gemReason", { votes: nf(game.score.userCount), score: user });
  if (game.year && game.year <= 2012) return t("home.classicReason", { year: game.year, score: user });
  return t("home.unplayedReason", { score: user });
}

function greeting({ period, message, count }: HomeData, name?: string) {
  const [title, emoji] = period === "morning" ? [t("home.morning"), "☀️"] : period === "afternoon" ? [t("home.afternoon"), "👋"] :
    period === "evening" ? [t("home.evening"), "🌆"] : [t("home.night"), "🦉"];
  const separator = locale().startsWith("zh-") ? "，" : locale() === "ja" ? "、" : locale() === "ar" ? "، " : ", ";
  const line = message === "away" ? t("home.daysAway", { days: count }) : message === "streak" ? t("home.streak") :
    message === "backlog" ? t(count === 1 ? "home.backlogOne" : "home.backlogMany", { count }) : message === "night" ? t("home.lateNight") : "";
  return { title: title + (name ? separator + name : "") + " " + emoji, line };
}

/** The first fact keeps the existing played/achievement summary visible for small libraries. */
function formatFacts(data: HomeFacts, all: readonly Game[], daily: number) {
  if (!all.length) return [];
  const { played, achievements, hours, fullHours, sequelPercent, letter, letterCount, longest, longestLength,
    votes, shortest, most, gem, finish, complete } = data;
  const facts = [t("fact", { played, achievements })];
  if (hours >= 5) {
    facts.push(t("home.factHours", { hours: `${fmtH(hours)} ${HU()}`, times: nf(hours / 11.4) }));
    facts.push(t("home.factDays", { days: nf(hours / 24), work: nf(hours / 8) }));
  }
  if (fullHours) facts.push(t("home.factCompleteTime", { hours: `${fmtH(fullHours)} ${HU()}`, years: nf(fullHours / 8 / 365, 1) }));
  if (sequelPercent) {
    const percent = nf(sequelPercent);
    facts.push(t("home.factSequels", { percent: locale() === "tr" ? `%${percent}` : percent }));
  }
  if (letter) facts.push(t("home.factLetter", { letter, games: nGames(letterCount) }));
  if (longest != null) facts.push(t("home.factLongest", { title: all[longest].title, count: longestLength }));
  if (votes) facts.push(t("home.factVotes", { votes: nf(votes) }));
  if (shortest != null) facts.push(t("home.factShortest", { title: all[shortest].title, hours: `${fmtH(all[shortest].hours)} ${HU()}` }));
  if (most != null) facts.push(t("home.factMostPlayed", { title: all[most].title, hours: `${fmtH(all[most].minutes! / 60)} ${HU()}` }));
  if (gem != null) facts.push(t("home.factGem", { title: all[gem].title, score: nf(all[gem].score?.user, 1) }));
  if (finish != null) {
    const date = dateS(finish, { month: "long", year: "numeric" });
    facts.push(t("home.factBacklog", { date, daily: nf(daily, daily % 1 ? 1 : 0) }));
  }
  if (complete) facts.push(t("home.factCompleted", { games: nGames(complete) }));
  return facts;
}

type Pick = { game: Game; replay: boolean; fallback: boolean };

function PickBody(p: { item: Pick | null; next: () => void }) {
  function open() {
    if (p.item) details(p.item.game);
  }
  function later() {
    if (p.item) toggle(p.item.game, "later");
  }
  const reason = () => {
    const item = p.item;
    return item ? (item.fallback ? t(item.game.played ? "app.played" : "app.notPlayed") : pickReason(item.game, item.replay)) : "";
  };
  return <>
    <View class="flex-row gap-2">
      <Button onPress={open} accessibilityLabel={p.item?.game.title ?? ""}>
        {p.item && <Cover game={p.item.game} width={60} height={72} />}
      </Button>
      <View class="flex-1 gap-1">
        <Button onPress={open} accessibilityLabel={p.item?.game.title ?? ""}>
          <Text class="font-semibold text-foreground line-clamp-1">{p.item?.game.title ?? ""}</Text>
        </Button>
        <View class="flex-row gap-2 items-center"><Score n={p.item?.game.score?.user} />
          {p.item?.game.hours != null && <Caption text={`${fmtH(p.item.game.hours)} ${HU()}`} />}
          {!!p.item?.game.year && <Caption text={String(p.item.game.year)} />}
        </View>
        <Text class="text-sm text-muted-foreground line-clamp-2">{reason()}</Text>
      </View>
    </View>
    <View class="flex-row gap-1 items-center">
      <Action label={t("app.details")} flat tap={open} />
      <Action id="home-later" icon="heart" iconOnly flat active={!!p.item?.game.mark?.later}
        label={p.item?.game.mark?.later ? t("home.inList") : t("views.later")} tap={later} />
      <Action id="home-next" label={t("home.next")} icon="sync" flat tap={p.next} />
    </View>
  </>;
}

export const smallScreen = () => !wide() || windowSize().height < 680;

export function Home(p: { closeMobile: () => void }) {
  const clock = linkedSignal(() => {
    lifecycle();
    wakeCount();
    return new Date();
  }, { equals: (a, b) => dayKey(a) === dayKey(b) && a.getHours() === b.getHours() });
  effect(() => {
    if (lifecycle() === "background") return;
    wakeCount();
    const next = new Date(clock().getTime());
    const timer = setTimeout(() => clock.set(new Date()), next.setMinutes(60, 0, 0) - Date.now());
    return () => clearTimeout(timer);
  });
  const nextPick = signal({ day: dayKey(clock()), offset: 0 });
  const nextFact = signal(0);
  const card = signal<"pick" | "goal" | "facts">("pick");
  const pickOffset = () => nextPick().day === dayKey(clock()) ? nextPick().offset : 0;
  const baseline = computed(() => state().home.challenge, {
    equals: (a, b) => a === b || !!a && !!b && a.month === b.month && a.base.length === b.base.length && a.base.every((id, i) => id === b.base[i]),
  });
  const daily = computed(() => state().settings.daily);
  const dashboard = computed(() => {
    // Filter, layout and unrelated preference edits don't change the dashboard.
    games();
    baseline();
    daily();
    const now = clock();
    const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY;
    return untracked(() => index().home(now.getTime(), day, now.getHours(),
      text => new Date(text).getTime(), ms => dayKey(new Date(ms)), (a, b) => a.localeCompare(b)));
  });
  const pick = computed<Pick | null>(() => {
    const { picks, replay, fallback } = dashboard();
    return picks.length ? { game: games()[picks[pickOffset() % picks.length]], replay, fallback } : null;
  }, { equals: sameData });
  const hasPick = computed(() => !!pick());
  const collapsed = computed(() => !smallScreen() && !!state().home.collapsed);
  const facts = computed(() => formatFacts(dashboard().facts, games(), daily()), { equals: sameData });
  const canCycleFacts = computed(() => facts().length > 1);
  let starting = false;
  let celebrating = false;
  effect(() => {
    if (!games().length) return;
    if (dashboard().newBase != null) {
      if (!starting) {
        starting = true;
        queueMicrotask(() => {
          const latest = state().home;
          const date = new Date();
          if (dayKey(date) !== dayKey(clock())) clock.set(date);
          const { month, newBase } = dashboard();
          if (!games().length || newBase == null) { starting = false; return; }
          void preference("home", { ...latest, challenge: { month, base: newBase, celebrated: false } })
            .finally(() => { starting = false; });
        });
      }
      return;
    }
    if (dashboard().done >= state().settings.goal && !state().home.challenge?.celebrated && !celebrating) {
      celebrating = true;
      queueMicrotask(() => {
        const latest = state().home;
        const current = latest.challenge;
        const date = new Date();
        if (!current || dayKey(date) !== dayKey(clock()) || current.month !== dashboard().month || current.celebrated || dashboard().done < state().settings.goal) {
          celebrating = false;
          return;
        }
        status.set(t("goal.congratulations", { month: monthName(date) }));
        void preference("home", { ...latest, challenge: { ...current, celebrated: true } }).finally(() => { celebrating = false; });
      });
    }
  });
  const goal = () => state().settings.goal;
  const done = () => dashboard().done;
  const recent = computed(() => dashboard().recent.map(i => games()[i]), { equals: sameData });
  function adjustGoal(change: number) {
    const next = Math.max(1, Math.min(30, goal() + change));
    if (next === goal()) return;
    const home = state().home;
    if (home.challenge && done() < next && home.challenge.celebrated)
      void preference("home", { ...home, challenge: { ...home.challenge, celebrated: false } });
    void preference("goal", next);
  }
  const hello = computed(() => greeting(dashboard(), state().gamertag), { equals: sameData });
  const onThisDay = computed(() => dashboard().anniversaries.map(({ index, years }) => ({ game: games()[index], years })), { equals: sameData });
  const daysLeft = () => {
    const now = clock();
    return Math.max(0, Math.ceil((new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() - now.getTime()) / DAY));
  };
  const goalMessage = () => done() >= goal() ? t("goal.reached") : done() === 0
    ? t("goal.notStarted", { days: daysLeft() }) : t("goal.remaining", { count: goal() - done(), days: daysLeft() });
  const cardHeight = () => smallScreen() || windowSize().height < 730 ? 160 : 184;
  return <View class="gap-2" testID="home">
    <View class="flex-row items-center gap-2">
      <View class="flex-1 gap-1">
        <Text class="text-lg font-semibold text-foreground line-clamp-1">{hello().title}</Text>
        {!!hello().line && <Text class="text-sm text-muted-foreground line-clamp-1">{hello().line}</Text>}
      </View>
      <Action id="home-toggle" icon={collapsed() ? "down" : "close"} iconOnly flat
        label={collapsed() ? t("home.show") : t("home.collapse")}
        tap={() => smallScreen() ? p.closeMobile() : void preference("home", { ...state().home, collapsed: !collapsed() })} />
    </View>
    {!collapsed() && <>
      {hasGames() && page() === state().libraryView && state().accountId && <PlayerCard />}
      {smallScreen() && <View class="flex-row gap-1">
        <Action id="home-tab-pick" icon="dice" iconOnly flat active={card() === "pick"} label={t("home.dailyPick")} tap={() => card.set("pick")} />
        <Action id="home-tab-goal" icon="flag" iconOnly flat active={card() === "goal"} label={t("goal.month", { month: monthName(clock()) })} tap={() => card.set("goal")} />
        <Action id="home-tab-facts" icon="stats" iconOnly flat active={card() === "facts"} label={t("home.facts")} tap={() => card.set("facts")} />
      </View>}
      <View class={smallScreen() ? "gap-3" : "flex-row gap-3"}>
      {(!smallScreen() || card() === "pick") && <View class="rounded-lg overflow-hidden bg-card" style={{ height: cardHeight(), flex: smallScreen() ? undefined : 1.2 }} testID="home-pick">
        <Image class="absolute inset-0 w-full h-full opacity-20" src={lookout} style={{ objectFit: "cover", objectPosition: "50% 52%" }} />
        <Scroll class="flex-1" contentClass="p-2 gap-1">
          <Text class="text-sm font-semibold text-primary">{pick()?.replay ? t("home.replay") : t("home.dailyPick")}</Text>
          {hasPick() ? <PickBody item={pick()} next={() => nextPick.set({ day: dayKey(clock()), offset: pickOffset() + 1 })} />
            : <Caption text={t("home.waitingForScores")} />}
        </Scroll>
      </View>}
      {(!smallScreen() || card() === "goal") && <View class="rounded-lg overflow-hidden bg-card" style={{ height: cardHeight(), flex: smallScreen() ? undefined : 1 }} testID="home-goal">
        <Scroll class="flex-1" contentClass="p-2 gap-1">
          <Text class="text-sm font-semibold text-primary">{t("goal.month", { month: monthName(clock()) })}</Text>
          <View class="flex-row items-center gap-2">
            <Text class="text-xl font-semibold text-foreground">{fmtRatio(done(), goal())}</Text>
            <View class="flex-1"><Meter fraction={done() / goal()} /></View>
          </View>
          <Caption text={t("goal.explanation")} />
          <View class="flex-row items-center gap-1">
            <Action id="home-goal-minus" label="−" hint={t("goal.lower")} tap={() => adjustGoal(-1)} disabled={goal() <= 1} />
            <Text class="flex-1 text-center text-sm text-foreground">{t("goal.count", { count: goal() })}</Text>
            <Action id="home-goal-plus" label="+" hint={t("goal.raise")} tap={() => adjustGoal(1)} disabled={goal() >= 30} />
          </View>
          <Caption text={goalMessage()} />
          {recent().map(g => <Button onPress={() => details(g)} accessibilityLabel={g.title}>
            <Text class="text-sm text-primary line-clamp-1">✓ {g.title}</Text>
          </Button>)}
          {done() > 4 && <Caption text={`+${done() - 4}`} />}
        </Scroll>
      </View>}
      {(!smallScreen() || card() === "facts") && <View class="rounded-lg overflow-hidden bg-card" style={{ height: cardHeight(), flex: smallScreen() ? undefined : 1 }} testID="home-facts">
        <Scroll class="flex-1" contentClass="p-2 gap-1">
          <View class="flex-row items-center">
            <Text class="flex-1 text-sm font-semibold text-primary">💡 {t("home.facts")}</Text>
            {canCycleFacts() && <Action id="home-fact-next" icon="sync" iconOnly flat
              label={t("home.anotherFact")} tap={() => nextFact.set(nextFact() + 1)} />}
          </View>
          <Caption text={facts().length ? facts()[nextFact() % facts().length] : t("home.noFacts")} />
          {!!onThisDay().length && <Text class="text-sm font-semibold text-primary">📜 {t("home.onThisDay")}</Text>}
          {onThisDay().map(({ game, years }) => <Button onPress={() => details(game)} accessibilityLabel={game.title}>
            <Text class="text-sm text-muted-foreground">{t(years === 1 ? "home.boughtOne" : "home.boughtMany", { years })} {game.title}{game.played ? "" : t("home.unplayed")}</Text>
          </Button>)}
        </Scroll>
      </View>}
      </View>
    </>}
  </View>;
}
