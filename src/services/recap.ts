import { monthStart } from "./calendar";
import { t } from "nsh/i18n";
import { nf } from "../core/i18n.js";
import type { RecapReport } from "xbox-native";

export function recapBounds(year: number, month: number) {
  const first = month ? month - 1 : 0;
  return Array.from({ length: month ? 2 : 13 }, (_, i) => monthStart(year, first + i + 1));
}

export function recapRows(r: RecapReport): [string,string][] {
  const rows: [string,string][] = [
    [t("overview.played"), r.observed || r.played ? nf(r.played) : "—"],
    [t("activity.added"), r.observed || r.library ? nf(r.added) : "—"],
    [t("play.finished"), nf(r.finished)],
    [t(r.library ? "activity.totalEarned" : "activity.earned"),
      r.observed || r.library?.hasAchievements ? nf(r.achievements) + "  ·  " + nf(r.points) + " G" : "—"],
  ];
  if (r.favorite) rows.push([t("activity.favorite"), r.favorite]);
  return rows;
}
