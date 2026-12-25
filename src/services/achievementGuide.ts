import { Xbox, type Achievement } from "xbox-native";
import { TRUE_ACHIEVEMENTS } from "../core/urls";

function key(name: string) {
  return name.toLowerCase().replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
}

function linkText(html: string) {
  return key(html.replace(/<[^>]*>/g, "").replace(/&#(x[\da-f]+|\d+);/gi, (_, n) =>
    String.fromCodePoint(Number(n[0].toLowerCase() === "x" ? "0" + n : n)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&"));
}

// Xbox and TrueAchievements assign different IDs. Match both links within the same result row.
export function guideLink(html: string, game: string, name: string) {
  const matches = new Set<string>();
  const title = key(game);
  const target = key(name);
  for (const row of html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? []) {
    const links = [...row.matchAll(/<a\b[^>]*\shref\s*=\s*["']?([^\s"'>]+)[^>]*>([\s\S]*?)<\/a>/gi)]
      .map(([, href, text]) => ({ path: href.replace(/^https:\/\/www\.trueachievements\.com/i, "").split(/[?#]/)[0], text: linkText(text) }));
    if (!links.some(link => link.path.startsWith("/game/") && link.text === title)) continue;
    for (const { path, text } of links) {
      if (/^\/a\d+\/[\w-]+$/.test(path) && text === target) matches.add(path);
    }
  }
  return matches.size === 1 ? TRUE_ACHIEVEMENTS + [...matches][0] : undefined;
}

export async function achievementGuide(game: string, item: Achievement, lang: string, signal: AbortSignal) {
  let name = item.name;
  if ((!name || lang !== "en") && item.serviceConfigId && item.id) {
    name = await Xbox.achievementGuideName(item.serviceConfigId, item.id).catch(() => item.name);
  }
  if (!name) {
    const slug = game.replace(/[™®©'’]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
    return TRUE_ACHIEVEMENTS + "/game/" + encodeURIComponent(slug) + "/achievements";
  }
  const search = TRUE_ACHIEVEMENTS + "/xbox-achievements.aspx?startswith=" + encodeURIComponent(name)
    + (item.points != null ? "&gamerscore=" + item.points : "");
  const fallback = search + "#:~:text=" + encodeURIComponent(game);
  if (signal.aborted) return fallback;
  try {
    const response = await fetch(search, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: "error" });
    if (!response.ok) return fallback;
    const html = await response.text();
    if (html.length > 2_000_000) return fallback;
    return guideLink(html, game, name) ?? fallback;
  } catch {
    return fallback;
  }
}
