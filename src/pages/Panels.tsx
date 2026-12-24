import { locale, signal, View } from "nsh";
import { byId, filters, games, index, query, state } from "../core/state";
import { t } from "nsh/i18n";
import { Xbox } from "xbox-native";
import { genreName, HU } from "../core/i18n.js";
import { Action, Caption, Choice, compact, Heading, Toggle } from "../ui/controls";
import { Cover, hours, Score } from "../components/Game";
import { busy, clearData, close, connect, details, download, languages, preference, resetFilters, restore, setLanguage, signOut, toggle, unhide, updateScores } from "../store";

const numeric = (values: readonly number[], unit = "") => Object.fromEntries(values.map(n => [String(n), n.toLocaleString(locale()) + unit]));
type Prefs = ReturnType<typeof state>["settings"];

function Thresholds(p: { value: (key: keyof Prefs) => Prefs[keyof Prefs]; change: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void }) {
  return <View class="gap-2">
    {([["minHours", "settings.minHours", [0, .5, 1, 2, 3, 5, 10, 20]], ["minPct", "settings.minProgress", [0, 1, 5, 10, 20, 25, 50, 75, 100]],
      ["goal", "monthlyGoal", [1, 2, 3, 4, 5, 8, 10, 15, 20]]] as const).map(([k, title, values]) => {
        const key = k;
        return <View class={compact() ? "gap-1" : "flex-row items-center gap-3"}>
          <View class={compact() ? "" : "flex-1"}><Caption text={t(title)} /></View>
          <Choice label={t(title)} width={110} value={String(p.value(key))} options={numeric(values, key === "minPct" ? "%" : "")} change={v => p.change(key, Number(v))} />
        </View>;
      })}
  </View>;
}

export function Filters() {
  const f = signal({ ...filters() });
  const options = () => ({
    device: { "": t("filters.allDevices"), XboxSeries: "Xbox Series", XboxOne: "Xbox One", Xbox360: "Xbox 360", PC: "PC", Mobile: t("device.mobile") },
    ownership: { "": t("filters.anyOwnership"), owned: t("filters.owned"), notowned: t("filters.notOwned") },
    genre: { "": t("filters.allGenres"), ...Object.fromEntries(
      state().genres.map(name => [name, genreName(name)])) },
    minUser: { "0": t("filters.anyScore"), ...numeric([5, 6, 7, 7.5, 8, 8.5, 9], " +") },
    minHours: { "0": t("zero"), ...numeric([2, 5, 10, 20, 40, 60, 100], " " + HU()) },
    maxHours: { "0": t("zero"), ...numeric([2, 5, 10, 20, 40, 60, 100], " " + HU()) },
  });
  const labels = ["filters.device", "filters.ownership", "filters.genre", "filters.score", "minTime", "maxTime"] as const;
  const apply = () => preference("filters", f(), close);
  return <View class="gap-3">
    {Object.entries(options()).map(([key, opts], i) => <View class={compact() ? "gap-1" : "flex-row items-center justify-between gap-2"}>
      <View class={compact() ? "" : "flex-1"}><Caption text={t(labels[i])} /></View>
      <Choice label={t(labels[i])} options={opts} width={230} value={String(f()[key] ?? (i < 3 ? "" : "0"))}
        change={v => f.set({ ...f(), [key]: v })} />
    </View>)}
    {([["min100", "filters.minVotes"], ["hideNoScore", "filters.hasScore"], ["gpOnly", "device.gamePass"], ["hideApps", "filters.hideApps"]] as const).map(([key, label]) =>
      <Toggle label={t(label)} checked={!!f()[key]} tap={() => f.set({ ...f(), [key]: !f()[key] })} />)}
    <View class={compact() ? "flex-row flex-wrap justify-between gap-2 pt-3 border-t border-border" : "flex-row justify-between pt-3 border-t border-border"}>
      <Action label={t("filters.clear")} flat tap={() => { resetFilters(); close(); }} />
      <Action id="apply" label={t("result") + "  " + index().count(f(), query())} primary tap={apply} />
    </View>
  </View>;
}

export function Settings() {
  const signedIn = signal(false);
  Xbox.signedIn().then(signedIn.set);
  const current = signal({ ...state().settings });
  const hidden = signal(state().hiddenCount);
  const hasGames = games().length > 0;
  const gamertag = state().gamertag;
  const setting = (key: keyof Prefs) => current()[key];
  const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) => {
    current.set({ ...current(), [key]: value });
    preference(key, value);
  };
  return <View class="gap-4" testID="settings-panel">
    <View class={compact() ? "gap-1" : "flex-row justify-between items-center"}>
      <Caption text={t("settings.language")} />
      <Choice label={t("settings.language")} value={locale()} options={languages}
        change={setLanguage} />
    </View>
    <View class={compact() ? "gap-2" : "flex-row items-center gap-3"}>
      <View class={compact() ? "" : "flex-1"}><Caption text={gamertag || t("noSync")} /></View>
      <View class={compact() ? "flex-row items-center flex-wrap gap-2" : "flex-row items-center gap-3"}>
        <Action label={t(signedIn() ? "library.refreshXbox" : "setup.connect")} icon="pad" disabled={!!busy()} tap={connect} />
        <Action label={t("library.refreshScores")} icon="sync" disabled={!!busy() || !hasGames} tap={() => { close(); updateScores(); }} />
      </View>
    </View>
    {signedIn() && <View class="items-start"><Action flat label={t("auth.signOut")} tap={signOut} /></View>}
    <Toggle label={t("net")} checked={setting("online") !== false} tap={() => setPref("online", setting("online") === false)} />
    <View class="gap-2 pt-4 border-t border-border">
      <Toggle label={t("settings.ignoreBriefSessions")} checked={!!setting("rule")} tap={() => setPref("rule", !setting("rule"))} />
      <Caption text={t("threshold")} />
      <Thresholds value={setting} change={setPref} />
    </View>
    <View class="gap-3 pt-4 border-t border-border">
      <Heading text={t("data")} />
      <View class="flex-row gap-2 flex-wrap">
        <Action label={t("export")} icon="save" tap={() => download(false)} />
        <Action label={t("restore")} disabled={!!busy()} icon="restore" tap={restore} />
        <Action label={t("exportCsv")} disabled={!hasGames} tap={() => download(true)} />
      </View>
      <View class={hidden() > 0 ? "" : "hidden"}>
        <Action label={t("settings.unhide") + "  ·  " + hidden()} tap={() => { unhide(); hidden.set(0); }} />
      </View>
      <View class="flex-row flex-wrap gap-3">
        <Action danger flat disabled={!!busy()} label={t("menu.clear")} tap={() => clearData(false)} />
        <Action danger flat disabled={!!busy()} label={t("menu.reset")} tap={() => clearData(true)} />
      </View>
    </View>
  </View>;
}

export function Pick() {
  const result = signal("");
  function next(restart = false) {
    const i = index().pick(query(), Math.random(), restart);
    result.set(i == null ? "" : games()[i].id);
  }
  function choose(key: string, v: string) {
    preference(key, v, () => next(true));
  }
  next(true);
  return <View class="gap-4">
    <View class="flex-row gap-2 flex-wrap">
      <Choice label={t("pick.title")} value={state().pickScope} options={{ all: t("pick.unplayed"), later: t("views.later") }} width={224} change={v => choose("pickScope", v)} />
      <Choice label={t("pick.title")} value={state().pickMood} options={Object.fromEntries((["any", "short", "long", "gem", "classic"] as const).map(m => [m, t(`pick.${m}`)]))}
        width={210} change={v => choose("pickMood", v)} />
    </View>
    {result() ? <PickCard id={result()} again={next} /> : <Caption text={t("noPick")} />}
  </View>;
}

function PickCard(p: { id: string; again: () => void }) {
  const game = () => byId().get(p.id)!;
  const later = () => !!game().mark?.later;
  return <View class="gap-3">
    <Cover game={game()} height={200} />
    <Heading text={game().title} />
    <View class="flex-row items-center gap-4">
      <Score n={game().score?.user} />
      <Caption text={[game().year, hours(game().hours), ...(game().score?.genres || []).map(genreName)].filter(Boolean).join("  ·  ")} />
    </View>
    <View class="flex-row gap-2 flex-wrap">
      <Action label={t("pick.again")} primary icon="sync" tap={p.again} id="next" />
      <Action label={t("see")} tap={() => details(game())} />
      <Action label={t("views.later")} active={later()} icon="heart" tap={() => toggle(game(), "later")} />
    </View>
  </View>;
}
