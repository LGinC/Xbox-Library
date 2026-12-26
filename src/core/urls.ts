export const PLAY = "https://play.xbox.com";
export const SIGN_IN = "https://www.microsoft.com/link";

const MC = "https://www.metacritic.com";
const HLTB = "https://howlongtobeat.com";

export const XBOX_STORE = "https://www.microsoft.com/store/productId/";
export const TRUE_ACHIEVEMENTS = "https://www.trueachievements.com";
export const MC_GAME = `${MC}/game/`;
export const HLTB_SITE = `${HLTB}/`;

export function storeImage(url: string, width: number) {
  return url.startsWith("https://store-images.s-microsoft.com/") && !url.includes("?") ? url + "?w=" + width : url;
}

// Probe in priority order. A content check uses GET so the caller can reuse the response.
export async function firstAvailableUrl(urls: readonly string[], signal: AbortSignal,
    accept?: (response: Response) => boolean | Promise<boolean>): Promise<string | undefined> {
  for (const url of urls) {
    if (signal.aborted) return;
    try {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
      const response = await fetch(url, { method: accept ? "GET" : "HEAD", signal: timeout, redirect: "error" });
      if (response.ok && (!accept || await accept(response)) && !timeout.aborted) return url;
    } catch { /* A failed request or unreadable body leaves the next candidate available. */ }
  }
}
