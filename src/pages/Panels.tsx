import { cleanup, computed, locale, reduceMotion, Scroll, signal, View } from "nsh";
import { activeFilters, byId, filters, games, hasGames, index, query, sameData, state, stats, type View as LibraryView } from "../core/state";
import { t } from "nsh/i18n";
import { Library, Xbox } from "xbox-native";
import { dateS, fmtMin, genreName, HU, nf } from "../core/i18n.js";
import { names as currencyNames } from "../core/recapCurrencies.generated";
import { Action, Caption, Choice, compact, Field, Heading, Toggle } from "../ui/controls";
import { currencyForLanguage, currencyInfo } from "../ui/currency";
import { Cover, Extras, hours, Score } from "../components/Game";
import { HiddenGames, SmartLists } from "../components/SmartLists";
import { MarketPicker } from "../components/Markets";
import { busy, close, details, languages, openSettingsTool, settingsTool, show } from "../store";
import { SettingsTool } from "./Tools";
import { clearCache, clearData, download, manageProfile, restore, syncDevices } from "../services/backup";
import { connect, setLanguage, signOut, updateScores } from "../services/sync";
import { preference, resetFilters, toggle, type Preferences } from "../core/edits";
import { version } from "../services/updates";

const numeric = (values: readonly number[], unit = "") => Object.fromEntries(values.map(n => [String(n), n.toLocaleString(locale()) + unit]));
type Prefs = LibraryView["settings"];
type SetPref = <K extends keyof Prefs>(key: K, value: Preferences[K]) => Promise<void>;

function Limit(p: { id: string; label: string; value: string; options: Record<string, string>; change: (value: string) => void; invalid?: (value: boolean) => void }) {
  const custom = signal(!(p.value in p.options));
  const draft = signal(p.value);
  const invalid = signal(false);
  function edit(value: string) {
    draft.set(value);
    const n = Number(value.replace(",", "."));
    const bad = !/^\d+(?:[.,]\d+)?$/.test(value) || !Number.isFinite(n) || (p.id === "minPct" && n > 100);
    invalid.set(bad);
    p.invalid?.(bad);
    if (!bad) p.change(String(n));
  }
  return <View class="gap-1">
    <View class="flex-row gap-2 items-center">
      {custom() && <View class="w-[96px]">
        <Field id={"custom-" + p.id} label={p.label} value={draft()} edit={edit} />
      </View>}
      <Choice id={"limit-" + p.id} label={p.label} width={126} value={custom() ? "custom" : p.value}
        options={{ ...p.options, custom: t("filters.custom") }} change={value => {
          custom.set(value === "custom");
          if (value !== "custom") edit(value);
        }} />
    </View>
    {invalid() && <Caption text={t(p.id === "maxHours" ? "filters.invalidMax" : "settings.invalidThreshold")} />}
  </View>;
}

function Thresholds(p: { value: (key: keyof Prefs) => Prefs[keyof Prefs]; change: SetPref }) {
  return <View class="gap-2">
    {([["minHours", "settings.minHours", [0, .5, 1, 2, 3, 5, 10, 20]], ["minPct", "settings.minProgress", [0, 1, 5, 10, 20, 25, 50, 75, 100]],
      ["goal", "monthlyGoal", Array.from({ length: 30 }, (_, i) => i + 1)]] as const).map(([k, title, values]) => {
        const key = k;
        return <View class={compact() ? "gap-1" : "flex-row items-center gap-3"}>
          <View class={compact() ? "" : "flex-1"}><Caption text={t(title)} /></View>
          {key === "goal" ? <Choice label={t(title)} width={126} value={String(p.value(key))}
            options={numeric(values)} change={v => p.change(key, Number(v))} /> :
            <Limit id={key} label={t(title)} value={String(p.value(key))}
              options={numeric(values, key === "minPct" ? "%" : "")} change={v => p.change(key, Number(v))} />}
        </View>;
      })}
  </View>;
}

export function Filters() {
  const f = signal({ ...filters() });
  const invalid = signal(false);
  const showGamePass = computed(() => !!f().gpOnly || games().some(game => game.gamePass));
  const genres = computed(() => state().genres, { equals: sameData });
  const hourOptions = () => ({ "0": t("zero"), ...numeric([2, 5, 10, 20, 40, 60, 100], " " + HU()) });
  const options = {
    device: () => ({ "": t("filters.allDevices"), Xbox: "Xbox", XboxSeries: "Xbox Series", XboxOne: "Xbox One", Xbox360: "Xbox 360", XboxOriginal: t("device.xboxOriginal"), PC: "PC", Mobile: t("device.mobile") }),
    ownership: () => ({ "": t("filters.anyOwnership"), owned: t("filters.owned"), notowned: t("filters.notOwned") }),
    genre: () => ({ "": t("filters.allGenres"), ...Object.fromEntries(genres().map(name => [name, genreName(name)])) }),
    minUser: () => ({ "0": t("filters.anyScore"), ...numeric([5, 6, 7, 7.5, 8, 8.5, 9], " +") }),
    minHours: hourOptions,
    maxHours: hourOptions,
  };
  const labels = ["filters.device", "filters.ownership", "filters.genre", "filters.score", "minTime", "maxTime"] as const;
  const apply = () => preference("filters", f(), close);
  return <>
    <Scroll class="shrink" contentClass={compact() ? "p-3 gap-3" : "p-6 gap-3"}>
      <SmartLists draft={f()} change={f.set} invalid={invalid()} />
      {Object.entries(options).map(([key, opts], i) => <View class={compact() ? "gap-1" : "flex-row items-center justify-between gap-2"}>
        <View class={compact() ? "" : "flex-1"}><Caption text={t(labels[i])} /></View>
        {key === "maxHours" ? <Limit id={key} label={t(labels[i])} options={opts()} value={String(f()[key] ?? "0")}
          change={v => f.set({ ...f(), [key]: v })} invalid={invalid.set} /> :
          <Choice label={t(labels[i])} options={opts()} width={230} value={String(f()[key] ?? (i < 3 ? "" : "0"))}
            change={v => f.set({ ...f(), [key]: v })} />}
      </View>)}
      {([["min100", "filters.minVotes"], ["hideNoScore", "filters.hasScore"], ["gpOnly", "device.gamePass"], ["hideApps", "filters.hideApps"]] as const).map(([key, label]) =>
        (key !== "gpOnly" || showGamePass()) && <Toggle label={t(label)} checked={!!f()[key]} tap={() => f.set({ ...f(), [key]: !f()[key] })} />)}
    </Scroll>
    <View class={compact() ? "flex-row flex-wrap justify-between gap-2 p-3 border-t border-border" : "flex-row justify-between py-3 px-6 border-t border-border"}>
      <Action label={t("filters.clear")} flat tap={() => { resetFilters(); close(); }} />
      <Action id="apply" disabled={invalid()} label={t("result") + "  " + index().count(f(), query())} primary tap={apply} />
    </View>
  </>;
}

export function settingsDraft() {
  const pending = signal<Prefs | null>(null);
  const current = computed(() => pending() ?? state().settings, { equals: sameData });
  const setting = (key: keyof Prefs) => current()[key];
  const setPref: SetPref = (key, value) => {
    const next = { ...current(), [key]: value };
    pending.set(next);
    return preference(key, value).finally(() => {
      if (pending() === next) pending.set(null);
    });
  };
  return { setting, setPref };
}

function CacheSettings() {
  const clearing = signal(false);
  const bytes = computed(async () => busy() ? undefined : Library.cacheSize());
  const size = () => {
    const n = bytes();
    if (n == null || clearing()) return "…";
    if (n < 1024) return nf(n) + " B";
    return n < 1024 * 1024 ? nf(n / 1024, 1) + " KiB" : nf(n / (1024 * 1024), 1) + " MiB";
  };
  return <View class="flex-row flex-wrap items-center justify-between gap-2">
    <Caption text={bytes.error() ? t("cache.failed") : t("cache.size", { size: size() })} />
    <Action id="clear-cache" label={t("cache.clear")} disabled={!!busy() || clearing() || bytes.loading() || bytes() === 0}
      tap={async () => {
        clearing.set(true);
        await clearCache();
        clearing.set(false);
        bytes.refetch();
      }} />
  </View>;
}

function Profiles() {
  const open = signal(false);
  const saved = computed(() => open() ? index().profiles() : []);
  const devices = signal(false);
  return <View class="gap-2">
    <View class="flex-row flex-wrap gap-2">
      <Action id="profiles" active={open()} label={t("profiles.title")} tap={() => open.set(!open())} />
      <Action id="devices" active={devices()} label={t("devices.title")} tap={() => devices.set(!devices())} />
    </View>
    {open() && <View class="p-3 gap-2 bg-secondary rounded-md">
      <Heading text={t("profiles.current") + " · " + (state().gamertag || t("profiles.local"))} />
      <Caption text={t("profiles.help")} />
      {saved().map(profile => <View class="flex-row flex-wrap items-center gap-1">
        <View class="flex-1"><Caption text={(profile.gamertag || (profile.id.startsWith("local-") ? t("profiles.local") : profile.id)) + " · " + profile.count} /></View>
        <Action id={"switch-" + profile.id} disabled={!!busy()} label={t("profiles.switch")} tap={() => manageProfile(profile.id)} />
        <Action id={"delete-" + profile.id} disabled={!!busy()} danger flat label={t("lists.delete")} tap={() => manageProfile(profile.id, true)} />
      </View>)}
      <Action id="new-profile" disabled={!!busy()} icon="plus" label={t("profiles.new")} tap={() => manageProfile("")} />
    </View>}
    {devices() && <View class="gap-2">
      <Caption text={t("devices.help")} />
      <View class="flex-row flex-wrap gap-2">
        <Action id="send-marks" disabled={!!busy()} label={t("devices.send")} tap={() => syncDevices(true)} />
        <Action id="receive-marks" disabled={!!busy()} label={t("devices.receive")} tap={() => syncDevices(false)} />
      </View>
    </View>}
  </View>;
}

export function Settings() {
  return <>{settingsTool() ? <SettingsTool /> : <SettingsHome />}</>;
}

function SettingsHome() {
  const signedIn = signal(false);
  Xbox.signedIn().then(signedIn.set);
  const { setting, setPref } = settingsDraft();
  const hidden = computed(() => state().hiddenCount);
  const libAt = computed(() => state().libAt);
  const fetchAt = computed(() => state().fetchAt);
  const minutes = computed(() => stats().minutes);
  const stamp = (ms: number) => dateS(ms, { dateStyle: "medium", timeStyle: "short" });
  const currencyOptions = computed(() => {
    const preferred = ["CNY", "USD", "HKD", "TWD", "JPY", "EUR", "GBP", "SAR", "KRW", "BRL", "RUB", "THB", "TRY", "VND"];
    const current = String(setting("localCurrency"));
    const codes = [...new Set([...preferred, ...(current === "auto" ? [] : [current]), ...Object.keys(currencyNames.en)])];
    return {
      auto: t("settings.followLanguage") + " · " + currencyForLanguage(state().lang),
      ...Object.fromEntries(codes.map(code => {
        const unit = currencyInfo(code).unit;
        return [code, unit ? code + " · " + unit : code];
      })),
    };
  });
  return <View class="gap-4" testID="settings-panel">
    <View class={compact() ? "gap-1" : "flex-row justify-between items-center"}>
      <Caption text={t("settings.language")} />
      <Choice label={t("settings.language")} value={locale()} options={languages}
        change={setLanguage} />
    </View>
    <View class={compact() ? "gap-1" : "flex-row justify-between items-center"}>
      <Caption text={t("settings.localCurrency")} />
      <Choice id="local-currency" label={t("settings.localCurrency")} width={230} value={String(setting("localCurrency"))}
        options={currencyOptions()} change={value => setPref("localCurrency", value)} />
    </View>
    <MarketPicker />
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Caption text={"Xbox Library  ·  v" + version} />
      <Action id="updates" label={t("update.title")} icon="sync" tap={() => show("updates")} />
    </View>
    <View class={compact() ? "gap-2" : "flex-row items-center gap-3"}>
      <View class={compact() ? "" : "flex-1"}><Caption text={state().gamertag || t("noSync")} /></View>
      <View class={compact() ? "flex-row items-center flex-wrap gap-2" : "flex-row items-center gap-3"}>
        <Action label={t(signedIn() ? "library.refreshXbox" : "setup.connect")} icon="pad" tap={connect} />
        <Action label={t("library.refreshScores")} icon="sync" disabled={!!busy() || !hasGames()} tap={() => { close(); updateScores(); }} />
      </View>
    </View>
    {signedIn() && <View class="items-start"><Action flat label={t("auth.signOut")} tap={signOut} /></View>}
    <Profiles />
    <View class="gap-2 items-start">
      <Action id="settings-community" label={t("discover.community")} tap={() => openSettingsTool("community")} />
      <Heading text={t("settings.diagnostics")} />
      <View class="flex-row flex-wrap gap-2">
        <Action id="settings-history" label={t("historyAudit.title")} tap={() => openSettingsTool("history")} />
        <Action id="settings-health" label={t("discover.health")} tap={() => openSettingsTool("health")} />
      </View>
    </View>
    {hasGames() && <View class="gap-1">
      {!!libAt() && <Caption text={t("sync.lastXbox", { date: stamp(libAt()!) })} />}
      {!!fetchAt() && <Caption text={t("sync.lastScores", { date: stamp(fetchAt()!) })} />}
      {!!minutes() && <Caption text={t("overview.playtime") + "  " + fmtMin(minutes())} />}
      {setting("online") !== false && <Caption text={t("sync.schedule")} />}
    </View>}
    <Toggle label={t("net")} checked={setting("online") !== false} tap={() => setPref("online", setting("online") === false)} />
    <View class="gap-2 pt-4 border-t border-border">
      <Toggle label={t("settings.ignoreBriefSessions")} checked={!!setting("rule")} tap={() => setPref("rule", !setting("rule"))} />
      <Caption text={t("threshold")} />
      <Thresholds value={setting} change={setPref} />
    </View>
    <View class="gap-3 pt-4 border-t border-border">
      <Heading text={t("data")} />
      <Extras />
      <View class="flex-row gap-2 flex-wrap">
        <Action label={t("export")} icon="save" tap={() => download(false)} />
        <Action label={t("restore")} disabled={!!busy()} icon="restore" tap={restore} />
        <Action label={t("exportCsv")} disabled={!hasGames()} tap={() => download(true)} />
      </View>
      {hidden() > 0 && <HiddenGames />}
      <CacheSettings />
      <View class="flex-row flex-wrap gap-3">
        <Action danger flat disabled={!!busy()} label={t("menu.clear")} tap={() => clearData(false)} />
        <Action danger flat disabled={!!busy()} label={t("menu.reset")} tap={() => clearData(true)} />
      </View>
    </View>
  </View>;
}

export function Pick() {
  const result = signal("");
  const hasResult = computed(() => !!result() && byId().has(result()));
  const pool = computed(() => index().pickCandidates(query()));
  const spinning = signal(false);
  const filtered = () => query().trim() || activeFilters().length > 0;
  let timer: number | undefined;
  cleanup(() => clearTimeout(timer));
  function next(restart = false) {
    clearTimeout(timer);
    const i = index().pick(query(), Math.random(), restart);
    const final = i == null ? "" : games()[i].id;
    const items = pool().map(n => games()[n].id);
    let frame = 0;
    function spin() {
      if (frame >= 9 || !final || items.length < 3 || reduceMotion()) {
        result.set(final);
        spinning.set(false);
        return;
      }
      spinning.set(true);
      result.set(items[Math.floor(Math.random() * items.length)]);
      timer = setTimeout(spin, 36 + frame * frame * 2);
      frame++;
    }
    spin();
  }
  function choose(key: "pickScope" | "pickMood", v: string) {
    preference(key, v, () => next(true));
  }
  next(true);
  return <View class="gap-4">
    <View class="flex-row gap-2 flex-wrap">
      <Choice label={t("pick.title")} value={state().pickScope} options={{ all: t("pick.unplayed"), later: t("views.later") }} width={224} change={v => choose("pickScope", v)} />
      <Choice label={t("pick.title")} value={state().pickMood} options={Object.fromEntries((["any", "short", "long", "gem", "classic"] as const).map(m => [m, t(`pick.${m}`)]))}
        width={210} change={v => choose("pickMood", v)} />
    </View>
    <Caption text={t("pick.pool", { count: pool().length }) + (filtered() ? "  ·  " + t("pick.filtered") : "")} />
    {hasResult() ? <PickCard id={result()} spinning={spinning()} again={next} /> :
      <Caption text={t(state().pickScope === "later" && !games().some(g => g.mark?.later) ? "later.empty" : state().pickMood === "any" ? "noPick" : "pick.noMood")} />}
  </View>;
}

function PickCard(p: { id: string; spinning: boolean; again: () => void }) {
  const game = computed(() => byId().get(p.id)!, { equals: sameData });
  const later = () => !!game().mark?.later;
  return <View class="gap-3">
    <Cover game={game()} height={200} />
    <Heading text={game().title} />
    <View class="flex-row items-center flex-wrap gap-2">
      <Caption text={t("sort.user")} />
      <Score n={game().score?.user} />
      {!!game().score?.userCount && <Caption text={"(" + nf(game().score?.userCount) + ")"} />}
      <Caption text={t("sort.meta")} />
      <Score n={game().score?.meta} critic />
    </View>
    <Caption text={[game().year, ...(game().score?.genres || []).map(genreName), fmtMin(game().minutes)].filter(Boolean).join("  ·  ")} />
    {game().length?.status === "ok" && <Caption text={[
      t("hltb.main") + " " + hours(game().length?.main), t("hltb.extras") + " " + hours(game().length?.plus),
      t("hltb.complete") + " " + hours(game().length?.full)
    ].join("  ·  ")} />}
    {game().sus && <Caption text={t("details.matchWarning", { year: game().score!.year! })} />}
    {p.spinning ? <Caption text={t("pick.spinning")} /> : <View class="flex-row gap-2 flex-wrap">
      <Action label={t("pick.again")} primary icon="sync" tap={p.again} id="next" />
      <Action label={t("see")} tap={() => details(game())} />
      <Action label={t("views.later")} active={later()} icon="heart" tap={() => toggle(game(), "later")} />
    </View>}
  </View>;
}
