import type { StubRequest } from "nsh/test";

export const deviceCode = "POST https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
export const token = "POST https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
export const collections = "POST https://collections.mp.microsoft.com/v7.0/collections/query";
export const orders = "GET https://purchase.mp.microsoft.com/v7.0/users/me/orders*";
export const titleHistory = "GET https://titlehub.xboxlive.com/*";
export const userStats = "POST https://userstats.xboxlive.com/batch";
export const catalog = "GET https://displaycatalog.mp.microsoft.com/*";
export const productActions = "GET https://emerald.xboxservices.com/*";
export const productId = "9NBLGGH4R315";

export const game = {
  ProductId: productId,
  ProductKind: "Game",
  LocalizedProperties: [
    { Language: "en-US", ProductTitle: "Forza" },
    { Language: "zh-Hans", ProductTitle: "极限竞速" },
  ],
  DisplaySkuAvailabilities: [{ Sku: { Properties: { Packages: [
    { PlatformDependencies: [{ PlatformName: "Windows.Desktop" }] },
  ] } } }],
};

export const auth = {
  [deviceCode]: { body: {
    device_code: "device-code", user_code: "ABCD-EFGH",
    verification_uri: "https://www.microsoft.com/link", interval: 1, expires_in: 900,
  } },
  [token]: { body: { access_token: "msa-access", refresh_token: "msa-refresh" } },
  "POST https://user.auth.xboxlive.com/user/authenticate": { body: { Token: "user-token" } },
  "POST https://xsts.auth.xboxlive.com/xsts/authorize": (request: StubRequest) => {
    const live = JSON.parse(request.body || "{}").RelyingParty === "http://xboxlive.com";
    return { body: {
      Token: live ? "live-token" : "store-token",
      NotAfter: "2099-01-01T00:00:00Z",
      DisplayClaims: { xui: [live ? { uhs: "live", xid: "456", gtg: "Player" } : { uhs: "store" }] },
    } };
  },
};

export const owned = {
  [collections]: { body: { items: [
    { productKind: "Game", productId, status: "Active" },
  ] } },
  [orders]: { body: { items: [] } },
  [titleHistory]: { body: { titles: [] } },
  [userStats]: { body: { statlistscollection: [] } },
  [catalog]: { body: { Products: [game] } },
};
