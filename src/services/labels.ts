import { t } from "nsh/i18n";
import type { ScoreProgress, ScoreResult, SyncResult } from "xbox-native";
import { fmtMin, genreName, nGames } from "../core/i18n.js";
import { state } from "../core/state";

const devices = () => ({ XboxSeries: "Series X|S", XboxOne: "One", PC: "PC", Win32: "PC", Xbox360: "360", Mobile: t("device.mobile") });
export const deviceName = (code: string) => devices()[code as keyof ReturnType<typeof devices>] || code;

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

export function syncLabel({ owned, played, purchases, purchaseError, added, hidden, total }: SyncResult) {
  if (purchaseError === "sync.purchasesEmpty") return t(purchaseError, { owned });
  const reason = purchaseError === "auth.access" || purchaseError === "auth.offline" || purchaseError === "account.mismatch"
    ? t(purchaseError) : purchaseError;
  if (!purchases) return t("sync.purchasesUnavailable", {
    error: reason ? t("library.purchaseError", { error: reason }) : "", owned, played,
  });
  return [
    t("sync.refreshed", { owned, played }),
    added ? t("sync.newGames", { count: added }) : t("sync.noNewGames"),
    hidden ? t("sync.hidden", { count: hidden }) : "",
    total ? t("sync.totalTime", { time: fmtMin(total) }) : "",
  ].join("");
}
