import { locale } from "nsh";
import { t } from "nsh/i18n";
import english from "../../locales/en.json";

export const HU = () => t("time.hourShort");
export const nGames = count => t(count === 1 ? "count.game" : "count.games", { count });

// Store and Metacritic genres are also filter keys, so only translate for display.
export function genreName(raw) {
  if (locale() === "en") return raw;
  const key = raw.toLowerCase().replace(/[&+]/g, " and ").replace(/[-/\s]+/g, " ").replace(/’/g, "'").trim();
  const id = "genres." + key.replaceAll("'", "").replaceAll(" ", "-");
  return Object.hasOwn(english, id) ? t(id) : raw;
}

export const nf = (n, d = 0) => (n == null || !isFinite(n) ? "–" : Number(n).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }));
export const fmtPct = value => (value / 100).toLocaleString(locale(), { style: "percent", maximumFractionDigits: 2 });
export const dateS = (t, o = { day: "numeric", month: "short", year: "numeric" }) => new Date(t).toLocaleDateString(locale(), o);

export const fmtH = (v) => (v == null ? "–" : v >= 10 ? String(Math.round(v)) : (Math.round(v * 2) / 2).toLocaleString(locale()));
export function fmtMin(min) {
  if (!min) return "";
  if (min < 60) return `${min} ${t("time.minutes")}`;
  const h = min / 60;
  return (h < 10 ? (Math.round(h * 10) / 10).toLocaleString(locale()) : Math.round(h).toLocaleString(locale())) + " " + HU();
}
