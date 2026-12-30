import { t } from "nsh/i18n";
import type { ScoreProgress, ScoreResult, SyncResult } from "xbox-native";
import { genreName, nGames } from "../core/i18n.js";
import { state, type Game } from "../core/state";

const devices = () => ({ Xbox: "Xbox", XboxSeries: "Series X|S", XboxOne: "One", PC: "PC", Win32: "PC", Xbox360: "360", XboxOriginal: t("device.xboxOriginal"), Mobile: t("device.mobile") });
export const deviceName = (code: string) => devices()[code as keyof ReturnType<typeof devices>] || code;

export function matchTags(game: Game) {
  return [
    game.sus ? t("lists.suspect") : "",
    ...([["Metacritic", game.score?.status], ["HowLongToBeat", game.length?.status]] as const).flatMap(([name, status]) =>
      status === "error" || status === "notfound" ? [name + " · " + t(status === "error" ? "lists.error" : "lists.unmatched")] : []),
  ];
}

export function gameTags(game: Game) {
  const remaining = game.ach?.total ? game.ach.total - game.ach.cur : 0;
  return [
    (game.progress ?? 0) >= 90 && remaining > 0 ? t("play.left", { count: remaining }) : "",
    game.mark?.status ? t(`play.${game.mark.status}`) : "",
    ...(game.mark?.tags ?? []),
    game.mark?.played ? t("app.played") : game.mark?.unplayed ? t("app.notPlayed") :
      game.touched && !game.played ? t("tag.brief") : "",
    game.subscription === "GamesWithGold" ? "Games with Gold" : game.owned === false && game.source !== "manual" ? t("tag.history") : "",
    game.gamePass ? t("device.gamePass") : "",
    ...new Set(game.devices?.map(deviceName)),
  ];
}

export function csvLabels() {
  return {
    headers: [
      t("export.columns.name"), t("export.columns.match"), t("export.columns.user"), t("export.columns.votes"),
      t("export.columns.critic"), t("export.columns.year"), t("export.columns.genres"), t("export.columns.main"),
      t("export.columns.plus"), t("export.columns.full"), t("export.columns.playtime"), t("export.columns.rating"),
      t("export.columns.note"), t("export.columns.devices"), t("export.columns.gamePass"), t("export.columns.owned"),
      t("export.columns.purchased"), t("export.columns.lastPlayed"), t("export.columns.played"), t("export.columns.later"),
      t("export.columns.progress"), t("export.columns.link"),
    ],
    lang: state().lang, yes: t("common.yes"), no: t("common.no"), devices: devices(),
    genres: Object.fromEntries(state().genres.map(name => [name, genreName(name)])),
  };
}

export function progressLabel(p: ScoreProgress) {
  return [
    p.mcTotal ? `Metacritic ${p.mc}/${p.mcTotal}` : "",
    p.denied ? "HowLongToBeat · HTTP 403" : p.hlTotal ? `HowLongToBeat ${p.hl}/${p.hlTotal}` : "",
  ].filter(Boolean).join(" · ");
}
export function resultLabel(result: ScoreResult) {
  return result.stopped ? t("sync.paused") : result.denied ? t("hltb.denied")
    : result.errors ? t("sync.errors", { games: nGames(result.errors) }) : t("sync.saved");
}

export function syncLabel({ owned, gold, extras, added, hidden, history, timeUnavailable, extrasUnavailable }: SyncResult) {
  return [
    t("sync.refreshed", { owned, gold, extras }),
    history ? t("sync.historyOnly", { count: history }) : "",
    timeUnavailable ? t("sync.timeUnavailable") : "",
    extrasUnavailable ? t("sync.igdbFailed") : "",
    added ? t("sync.newGames", { count: added }) : "",
    hidden ? t("sync.hidden", { count: hidden }) : "",
  ].filter(Boolean).join(" ");
}
