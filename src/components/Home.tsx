import { computed, effect, Image, lifecycle, linkedSignal, locale, Scroll, signal, Text, View, wakeCount, windowSize } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { dateS, fmtH, fmtRatio, HU, nGames, nf } from "../core/i18n.js";
import { allAchievements, games, sameData, state, type Game } from "../core/state";
import { details, preference, status, toggle } from "../store";
import { Action, Caption, Meter, wide } from "../ui/controls";
import { Cover, Score } from "./Game";
import lookout from "../../assets/lookout.webp";

const DAY = 86400000;
type Challenge = { month: string; goal?: number; base: string[]; celebrated?: boolean };
const dateValue = (value: string | number | null | undefined) => value == null ? NaN : new Date(value).getTime();
const isOwned = (game: Game) => game.owned !== false;
const good = (game: Game) => game.score?.status === "ok" && game.score.user != null && game.score.user >= 7.5;
export const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
const dayKey = (date: Date) => date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
const monthName = (date: Date) => dateS(date, { month: "long" });

function pickFrom(pool: Game[], now: Date, offset: number) {
  if (!pool.length) return null;
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY);
  const period = Math.min(pool.length, 7);
  const order = (epoch: number) => pool.map(game => {
    let hash = epoch;
    for (let i = 0; i < game.id.length; i++) hash = Math.imul(hash ^ game.id.charCodeAt(i), 16777619);
    hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
    hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
    hash ^= hash >>> 16;
    const weight = Math.pow(Math.max(.5, (game.mark?.rating || game.score?.user || 7) - 6.5), 2) *
      (isOwned(game) ? 1.6 : 1) * (game.mark?.later ? 1.5 : 1) * (game.sus ? .3 : 1);
    return { game, rank: -Math.log(((hash >>> 0) + 1) / 4294967297) / weight };
  }).sort((a, b) => a.rank - b.rank || a.game.id.localeCompare(b.game.id));
  if (period === 2) {
    const sorted = [...pool].sort((a, b) => a.id.localeCompare(b.id));
    return sorted[((day + offset) % 2 + 2) % 2];
  }
  const epoch = Math.floor(day / period);
  const position = ((day % period) + period) % period;
  const choices = order(epoch);
  if (period > 2 && choices[0].game.id === order(epoch - 1)[period - 1].game.id)
    [choices[0], choices[1]] = [choices[1], choices[0]];
  return choices[((position + offset) % choices.length + choices.length) % choices.length].game;
}

/** Pick the same weighted suggestion throughout the day, with a deterministic sequence of alternatives. */
export function dailyPick(all: readonly Game[], now = new Date(), offset = 0) {
  let pool = all.filter(g => !g.played && good(g));
  let replay = false;
  if (!pool.length) {
    replay = true;
    pool = all.filter(g => g.played && ((g.mark?.rating ?? 0) >= 8 || (good(g) && (g.score?.user ?? 0) >= 8.3)) &&
      (!g.lastPlayed || now.getTime() - dateValue(g.lastPlayed) > 120 * DAY));
  }
  const game = pickFrom(pool, now, offset);
  return game ? { game, replay } : null;
}

export function anniversaries(all: readonly Game[], now = new Date()) {
  return all.flatMap(game => {
    const date = new Date(dateValue(game.acquired));
    const years = now.getFullYear() - date.getFullYear();
    return years > 0 && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
      ? [{ game, years }] : [];
  }).sort((a, b) => b.years - a.years).slice(0, 3);
}

export function challengeDone(all: readonly Game[], challenge: Challenge) {
  const base = new Set(challenge.base);
  return all.filter(g => g.played && !base.has(g.id));
}

export function pickReason(game: Game, replay: boolean, now = new Date()) {
  if (replay) {
    const months = game.lastPlayed ? Math.round((now.getTime() - dateValue(game.lastPlayed)) / DAY / 30) : 0;
    const rating = game.mark?.rating;
    return t("home.replayReason", {
      last: months ? t("home.monthsSinceLastPlay", { months }) : "",
      rating: rating ? t("home.pastRating", { rating }) : "",
    });
  }
  const user = nf(game.score?.user, 1);
  const years = game.acquired ? (now.getTime() - dateValue(game.acquired)) / DAY / 365 : 0;
  if (game.mark?.later) return t("home.laterReason");
  if (years >= 2) return t("home.waitingYears", { years: nf(years) });
  if (game.hours != null && game.hours <= 8) return t("home.weekendReason", { score: user, hours: fmtH(game.hours), unit: HU() });
  if (game.hours != null && game.hours >= 40) return t("home.adventureReason", { hours: fmtH(game.hours), score: user });
  if (game.score?.userCount != null && game.score.userCount < 300) return t("home.gemReason", { votes: nf(game.score.userCount), score: user });
  if (game.year && game.year <= 2012) return t("home.classicReason", { year: game.year, score: user });
  return t("home.unplayedReason", { score: user });
}

function greeting(all: readonly Game[], now: Date, name?: string) {
  const hour = now.getHours();
  const key = hour >= 5 && hour < 12 ? "home.morning" : hour >= 12 && hour < 17 ? "home.afternoon" :
    hour >= 17 && hour < 22 ? "home.evening" : "home.night";
  const emoji = hour >= 5 && hour < 12 ? "☀️" : hour >= 12 && hour < 17 ? "👋" : hour >= 17 && hour < 22 ? "🌆" : "🦉";
  const backlog = all.filter(g => isOwned(g) && !g.played).length;
  const last = Math.max(0, ...all.map(g => dateValue(g.lastPlayed)).filter(Number.isFinite));
  const days = last ? Math.floor((now.getTime() - last) / DAY) : null;
  const lines: string[] = [];
  if (days != null && days >= 7) lines.push(t("home.daysAway", { days }));
  if (days != null && days <= 1) lines.push(t("home.streak"));
  if (backlog) lines.push(t(backlog === 1 ? "home.backlogOne" : "home.backlogMany", { count: backlog }));
  if (hour >= 22 || hour < 5) lines.push(t("home.lateNight"));
  const separator = locale().startsWith("zh-") ? "，" : locale() === "ja" ? "、" : locale() === "ar" ? "، " : ", ";
  return {
    title: t(key) + (name ? separator + name : "") + " " + emoji,
    line: lines.length ? lines[dayKey(now) % lines.length] : "",
  };
}

/** The first fact keeps the existing played/achievement summary visible for small libraries. */
export function quickFacts(all: readonly Game[], now = new Date(), daily = 2) {
  if (!all.length) return [];
  const played = all.filter(g => g.played).length;
  const achievements = all.reduce((n, g) => n + (g.ach?.cur || 0), 0);
  const facts = [t("fact", { played, achievements })];
  const hours = all.reduce((n, g) => n + (g.minutes || 0), 0) / 60;
  if (hours >= 5) {
    facts.push(t("home.factHours", { hours: `${fmtH(hours)} ${HU()}`, times: nf(hours / 11.4) }));
    facts.push(t("home.factDays", { days: nf(hours / 24), work: nf(hours / 8) }));
  }
  const full = all.filter(g => g.length?.status === "ok" && g.length.full != null && g.length.full > 0);
  if (full.length >= 5) {
    const total = full.reduce((n, g) => n + (g.length?.full ?? 0), 0);
    facts.push(t("home.factCompleteTime", { hours: `${fmtH(total)} ${HU()}`, years: nf(total / 8 / 365, 1) }));
  }
  const sequels = all.filter(g => /(^|\s)(2|3|4|5|6|7|8|ii|iii|iv|v|vi)(\s|:|$)/i.test(g.name));
  if (all.length >= 10 && sequels.length) {
    const percent = nf(sequels.length / all.length * 100);
    facts.push(t("home.factSequels", { percent: locale() === "tr" ? `%${percent}` : percent }));
  }
  const letters = new Map<string, number>();
  for (const g of all) {
    const first = g.name.replace(/^the\s+/i, "").trim().charAt(0).toUpperCase();
    if (/^[A-Z]$/.test(first)) letters.set(first, (letters.get(first) ?? 0) + 1);
  }
  const leading = [...letters].sort((a, b) => b[1] - a[1])[0];
  if (all.length >= 15 && leading) facts.push(t("home.factLetter", { letter: leading[0], games: nGames(leading[1]) }));
  const longest = [...all].sort((a, b) => b.name.length - a.name.length)[0];
  if (longest.name.length > 30) facts.push(t("home.factLongest", { title: longest.title, count: longest.name.length }));
  const votes = all.reduce((n, g) => n + (g.score?.status === "ok" ? g.score.userCount || 0 : 0), 0);
  if (votes) facts.push(t("home.factVotes", { votes: nf(votes) }));
  const shortest = all.filter(g => g.hours != null && g.hours > 0).sort((a, b) => (a.hours ?? 0) - (b.hours ?? 0))[0];
  if (shortest) facts.push(t("home.factShortest", { title: shortest.title, hours: `${fmtH(shortest.hours)} ${HU()}` }));
  const most = [...all].sort((a, b) => (b.minutes || 0) - (a.minutes || 0))[0];
  if (most.minutes) facts.push(t("home.factMostPlayed", { title: most.title, hours: `${fmtH(most.minutes / 60)} ${HU()}` }));
  const gem = all.filter(g => isOwned(g) && !g.played && good(g) && (g.score?.userCount || 0) >= 30)
    .sort((a, b) => (b.score?.user ?? 0) - (a.score?.user ?? 0))[0];
  if (gem) facts.push(t("home.factGem", { title: gem.title, score: nf(gem.score?.user, 1) }));
  const backlog = all.filter(g => isOwned(g) && !g.played && g.hours != null && g.hours > 0);
  if (backlog.length >= 5) {
    const total = backlog.reduce((n, g) => n + (g.hours ?? 0), 0);
    const finish = dateS(now.getTime() + total / Math.max(.5, daily) * DAY, { month: "long", year: "numeric" });
    facts.push(t("home.factBacklog", { date: finish, daily: nf(daily, daily % 1 ? 1 : 0) }));
  }
  const complete = all.filter(game => allAchievements(game)).length;
  if (complete) facts.push(t("home.factCompleted", { games: nGames(complete) }));
  return facts;
}

type Pick = { game: Game; replay: boolean; fallback?: boolean };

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
  const pick = computed<Pick | null>(() => {
    const all = games();
    const daily = dailyPick(all, clock(), pickOffset());
    if (daily) return daily;
    const unplayed = all.filter(game => !game.played);
    const game = pickFrom(unplayed.length ? unplayed : all, clock(), pickOffset());
    return game ? { game, replay: false, fallback: true } : null;
  }, { equals: sameData });
  const hasPick = computed(() => !!pick());
  const collapsed = computed(() => !smallScreen() && !!state().home.collapsed);
  const facts = computed(() => quickFacts(games(), clock(), state().settings.daily), { equals: sameData });
  const canCycleFacts = computed(() => facts().length > 1);
  let starting = false;
  let celebrating = false;
  effect(() => {
    const all = games();
    if (!all.length) return;
    const now = clock();
    const home = state().home;
    const challenge = home.challenge;
    if (!challenge || challenge.month !== monthKey(now)) {
      if (!starting) {
        starting = true;
        queueMicrotask(() => {
          const latest = state().home;
          const current = games();
          const date = new Date();
          if (!current.length || latest.challenge?.month === monthKey(date)) { starting = false; return; }
          void preference("home", { ...latest, challenge: { month: monthKey(date), base: current.filter(g => g.played).map(g => g.id), celebrated: false } })
            .finally(() => { starting = false; });
        });
      }
      return;
    }
    if (challengeDone(all, challenge).length >= state().settings.goal && !challenge.celebrated && !celebrating) {
      celebrating = true;
      queueMicrotask(() => {
        const latest = state().home;
        const current = latest.challenge;
        const date = new Date();
        if (!current || current.month !== monthKey(date) || current.celebrated || challengeDone(games(), current).length < state().settings.goal) {
          celebrating = false;
          return;
        }
        status.set(t("goal.congratulations", { month: monthName(date) }));
        void preference("home", { ...latest, challenge: { ...current, celebrated: true } }).finally(() => { celebrating = false; });
      });
    }
  });
  const goal = () => state().settings.goal;
  const done = computed(() => {
    const challenge = state().home.challenge;
    return challenge ? challengeDone(games(), challenge) : [];
  });
  const recent = computed(() => done().slice(0, 4), { equals: sameData });
  function adjustGoal(change: number) {
    const next = Math.max(1, Math.min(30, goal() + change));
    if (next === goal()) return;
    const home = state().home;
    if (home.challenge && done().length < next && home.challenge.celebrated)
      void preference("home", { ...home, challenge: { ...home.challenge, celebrated: false } });
    void preference("goal", next);
  }
  const hello = computed(() => greeting(games(), clock(), state().gamertag), { equals: sameData });
  const onThisDay = computed(() => anniversaries(games(), clock()), { equals: sameData });
  const daysLeft = () => {
    const now = clock();
    return Math.max(0, Math.ceil((new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() - now.getTime()) / DAY));
  };
  const goalMessage = () => done().length >= goal() ? t("goal.reached") : done().length === 0
    ? t("goal.notStarted", { days: daysLeft() }) : t("goal.remaining", { count: goal() - done().length, days: daysLeft() });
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
            <Text class="text-xl font-semibold text-foreground">{fmtRatio(done().length, goal())}</Text>
            <View class="flex-1"><Meter fraction={done().length / goal()} /></View>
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
          {done().length > 4 && <Caption text={`+${done().length - 4}`} />}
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
