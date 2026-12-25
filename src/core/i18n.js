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
export const fmtRatio = (value, total) => locale() === "ar" ? `${value} من ${total}` : `${value} / ${total}`;

// NSH 0.10.1 has RTL layout but falls back to English for Arabic dates.
const arabicMonths = "يناير فبراير مارس أبريل مايو يونيو يوليو أغسطس سبتمبر أكتوبر نوفمبر ديسمبر".split(" ");
export function dateS(value, options) {
  const date = new Date(value);
  const fields = options ?? { day: "numeric", month: "short", year: "numeric" };
  if (locale() !== "ar") return date.toLocaleString(locale(), fields);
  if (!Number.isFinite(date.getTime())) return "—";
  const utc = fields.timeZone === "UTC";
  return [
    (fields.day || fields.dateStyle) && (utc ? date.getUTCDate() : date.getDate()),
    arabicMonths[utc ? date.getUTCMonth() : date.getMonth()],
    (fields.year || fields.dateStyle) && (utc ? date.getUTCFullYear() : date.getFullYear()),
    fields.timeStyle && date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  ].filter(Boolean).join(" ");
}

export const fmtH = (v) => (v == null ? "–" : v >= 10 ? String(Math.round(v)) : (Math.round(v * 2) / 2).toLocaleString(locale()));
export function fmtMin(min) {
  if (!min) return "";
  if (min < 60) return `${min} ${t("time.minutes")}`;
  const h = min / 60;
  return (h < 10 ? (Math.round(h * 10) / 10).toLocaleString(locale()) : Math.round(h).toLocaleString(locale())) + " " + HU();
}
