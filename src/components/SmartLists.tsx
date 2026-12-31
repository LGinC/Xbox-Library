import { computed, List, Scroll, signal, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { genreName } from "../core/i18n.js";
import { activeFilters, filters, index, query, state } from "../core/state";
import { deviceName } from "../services/labels";
import { close } from "../store";
import { preference, unhide } from "../core/edits";
import { Action, Caption, Choice, compact, Field } from "../ui/controls";

export const statusOptions = () => ({
  "": t("play.auto"), playing: t("play.playing"), finished: t("play.finished"),
  paused: t("play.paused"), dropped: t("play.dropped"),
});

const options = () => ({
  collection: { picks: t("discoverFeed.picks"), weekend: t("lists.weekend"), gems: t("lists.gems"), almost: t("lists.almost"),
    dust: t("lists.dust"), replay: t("lists.replay"), recent: t("lists.recent") },
  status: { ...statusOptions(), new: t("play.new"), perfect: t("details.achievementComplete") },
  language: { zh: t("lists.zh"), hans: "简体中文", hant: "繁體中文", unknown: t("lists.unknown") },
  issues: { all: t("lists.all"), unmatched: t("lists.unmatched"), suspect: t("lists.suspect"), error: t("lists.error") },
});
const labels = { collection: "lists.title", status: "play.status", language: "lists.language", issues: "lists.issues", tag: "play.tags" } as const;
const toggles: Record<string, TranslationKey> = { min100: "filters.minVotes", hideNoScore: "filters.hasScore", gpOnly: "device.gamePass", hideApps: "filters.hideApps" };
const limits: Record<string, TranslationKey> = { minHours: "minTime", maxHours: "maxTime", minUser: "filters.score" };

function chip(key: string, value: string) {
  if (key === "device") return deviceName(value);
  if (key === "genre") return genreName(value);
  if (key === "ownership") return t(value === "owned" ? "filters.owned" : "filters.notOwned");
  if (toggles[key]) return t(toggles[key]);
  if (limits[key]) return t(limits[key]) + " " + value;
  const choices: Record<string, Record<string,string>> = options();
  return choices[key]?.[value] ?? value;
}

export function FilterChips() {
  function remove(key: string) {
    const rest = { ...filters() };
    delete rest[key];
    preference("filters", rest);
  }
  return <>{activeFilters().length > 0 && <Scroll horizontal class="h-11" scrollsToTop={false} contentClass="gap-2 flex-row">
    {activeFilters().map(([key, value]) => <Action id={"remove-" + key} label={chip(key, String(value))}
      hint={t("lists.delete") + " " + chip(key, String(value))} icon="close" active tap={() => remove(key)} />)}
  </Scroll>}</>;
}

type Filters = Record<string, string | boolean>;
export function SmartLists(p: { draft: Filters; change: (f: Filters) => void; invalid: boolean }) {
  const name = signal("");
  const tags = computed(() => index().tags());
  const saved = () => state().lists;
  const keys = () => Object.keys(saved());
  const choices = (key: keyof typeof labels) => ({
    ...(key === "tag" ? Object.fromEntries(tags().map(s => [s, s])) : options()[key]), "": t("lists.any"),
  });
  const save = () => {
    const list = { filters: p.draft, view: state().libraryView, query: query(), sort: state().sort };
    preference("lists", { ...saved(), [name().trim()]: list }, () => name.set(""));
  };
  function remove(key: string) {
    const next = { ...saved() };
    delete next[key];
    preference("lists", next);
  }
  function apply(key: string) {
    const lookup = saved()[key].query;
    preference("applyList", key, () => { query.set(lookup); close(); });
  }
  return <View class="gap-3">
    {p.draft.collection === "picks" && <Caption text={t("discover.libraryPicks")} />}
    {(Object.keys(labels) as (keyof typeof labels)[]).filter(k => k !== "tag" || tags().length || p.draft.tag).map(key =>
      <View class={compact() ? "gap-1" : "flex-row items-center justify-between gap-2"}>
        <Caption text={t(labels[key])} />
        <Choice id={"list-" + key} label={t(labels[key])} width={230} options={choices(key)} value={String(p.draft[key] ?? "")}
          change={v => p.change({ ...p.draft, [key]: v })} />
      </View>)}
    <Caption text={t("details.languageNote")} />
    <View class="flex-row gap-2">
      <View class="flex-1"><Field id="list-name" label={t("lists.name")} max={64} value={name()} edit={name.set} /></View>
      <Action id="list-save" icon="save" iconOnly={compact()} label={t("lists.save")} disabled={p.invalid || !name().trim() || name().trim() in saved() || keys().length >= 100}
        tap={save} />
    </View>
    {keys().map(key => <View class="flex-row items-center justify-between gap-1">
      <View class="flex-1"><Action label={key} id={"list-apply-" + key} tap={() => apply(key)} /></View>
      <Action iconOnly icon="close" flat label={t("lists.delete") + " " + key} id={"list-delete-" + key} tap={() => remove(key)} />
    </View>)}
  </View>;
}

export function HiddenGames() {
  const open = signal(false);
  const hidden = computed(() => open() ? index().hiddenGames() : []);
  return <View class="gap-2">
    <Action id="hidden-list" label={t("lists.hidden") + " · " + state().hiddenCount} active={open()} tap={() => open.set(!open())} />
    {open() && <List viewport="parent" each={hidden()} estimatedItemSize={48}>
      {item => <View class="flex-row items-center gap-2 py-1">
        <Text class="flex-1 text-sm text-foreground line-clamp-2">{item().name}</Text>
        <Action id={"unhide-" + item().id} label={t("lists.restore")} tap={() => unhide(item())} />
      </View>}
    </List>}
    <Action label={t("settings.unhide") + "  ·  " + state().hiddenCount} flat tap={() => unhide()} />
  </View>;
}
