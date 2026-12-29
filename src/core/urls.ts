export const PLAY = "https://play.xbox.com";
export const SIGN_IN = "https://www.microsoft.com/link";

const MC = "https://www.metacritic.com";
const HLTB = "https://howlongtobeat.com";

export const XBOX_STORE = "https://www.microsoft.com/store/productId/";
export const TRUE_ACHIEVEMENTS = "https://www.trueachievements.com";
export const MC_GAME = `${MC}/game/`;
export const HLTB_SITE = `${HLTB}/`;

// Both hostnames are served by the same Microsoft image service (same certificate
// and content); store-images.microsoft.com is reachable where the s-microsoft host is not.
const STORE_IMAGE_HOSTS = ["store-images.microsoft.com", "store-images.s-microsoft.com"];
const storeImageHost = (url: string) => {
  const host = /^https:\/\/([^/]+)\//.exec(url)?.[1];
  return host && STORE_IMAGE_HOSTS.includes(host) ? host : "";
};
const withStoreHost = (url: string, host: string) => url.replace(/^https:\/\/[^/]+\//, `https://${host}/`);

export function storeImage(url: string, width?: number) {
  const host = storeImageHost(url);
  if (!host) return url;
  const sized = width != null && !url.includes("?") ? url + "?w=" + width : url;
  return withStoreHost(sized, STORE_IMAGE_HOSTS[0]);
}

export function alternateStoreImage(url: string) {
  const host = storeImageHost(url);
  if (!host) return "";
  return withStoreHost(url, STORE_IMAGE_HOSTS.find(other => other !== host)!);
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
