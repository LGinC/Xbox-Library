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
