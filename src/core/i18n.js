import { locale } from "nsh";
import { t } from "nsh/i18n";

export const HU = () => t("time.hourShort");
export const nGames = count => t(count === 1 ? "count.game" : "count.games", { count });

// Keep the original Metacritic genre as the filter and statistics key.
export function genreName(raw) {
  if (locale() === "en") return raw;
  const key = raw.toLowerCase().replace(/[-/\s]+/g, " ").replace(/&/g, "and").replace(/’/g, "'").trim();
  const id = "genres." + key.replaceAll("'", "").replaceAll(" ", "-");
  const label = t(id);
  return label.endsWith("." + id) ? raw : label;
}

export const nf = (n, d = 0) => (n == null || !isFinite(n) ? "–" : Number(n).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }));
export const dateS = (t, o = { day: "numeric", month: "short", year: "numeric" }) => new Date(t).toLocaleDateString(locale(), o);

export const fmtH = (v) => (v == null ? "–" : v >= 10 ? String(Math.round(v)) : (Math.round(v * 2) / 2).toLocaleString(locale()));
export function fmtMin(min) {
  if (!min) return "";
  if (min < 60) return `${min} ${t("time.minutes")}`;
  const h = min / 60;
  return (h < 10 ? (Math.round(h * 10) / 10).toLocaleString(locale()) : Math.round(h).toLocaleString(locale())) + " " + HU();
}
