import { expect, open, test, type StubRequest } from "nsh/test";
import { PLAY } from "../src/core/urls";

const library = {
  games: ["Hades", "Ori"].map(name => ({ id: name, name, source: "manual" })),
  mc: Object.fromEntries(["Hades", "Ori"].map(name => [name, { status: "ok", title: name, genres: [], ts: Date.now() }])),
  hltb: { Hades: { status: "ok", main: 22, ts: 1 } },
};
const init = "GET https://howlongtobeat.com/api/search/site/init*";

test("a denied length request preserves the cached time and stops the batch", async () => {
  const app = await open("../App.tsx", {
    storage: { library: JSON.stringify(library) },
    network: { [init]: { status: 403, body: "Forbidden" } },
  });
  await app.waitFor("HowLongToBeat 暂不可用（HTTP 403）。已保留原有时长，也可在详情中手动填写。");
  expect(app.requests().length).toBe(1);
  expect(JSON.parse(app.storage().library).hltb.Hades.main).toBe(22);
});

test("stop interrupts a HowLongToBeat rate limit wait", async () => {
  const app = await open("../App.tsx", {
    storage: { library: JSON.stringify(library) },
    network: { [init]: { status: 429, body: "Too Many Requests" } },
  });
  await app.waitUntil(() => app.requests().length === 1);
  await app.press("停止");
  await app.waitFor("已停止。下次打开应用时将自动完成剩余任务。");
  expect(app.requests().length).toBe(1);
});

test("sign out works while scores are refreshing", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: { library: JSON.stringify(library), "xbox.xbl": "session" },
    network: { [init]: { status: 429, body: "Too Many Requests" } },
  });
  await app.waitUntil(() => app.requests().length === 1);
  await app.press("id:settings");
  await app.press("退出登录");
  await app.waitUntil(() => app.storage()["xbox.xbl"] === undefined);
});

test("closing Microsoft sign-in cancels without requesting a device code or saving a grant", async () => {
  const app = await open("../App.tsx", { width: 960, height: 720 });
  await app.press("连接 Xbox");
  expect(app.shows("id:client")).toBe(false);
  expect(app.shows("id:microsoft-login")).toBe(true);
  await app.press("id:close");
  expect(app.requests().length).toBe(0);
  expect(app.shows("id:titles")).toBe(true);
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

test("a Store ticket can be retried independently of Game Pass history", async () => {
  let catalogAvailable = true;
  let emptyStore = false;
  const continuationToken = '{ "entitlementContinuationToken": "fictional token", "EntitlementsSharing": true }';
  const app = await open("./fixtures/Store.tsx", {
    width: 1000, height: 740, locale: "zh-CN", storage: { library: '{"settings":{"online":false}}' },
    network: {
      "GET https://titlehub.xboxlive.com/*": { body: { titles: [
        { titleId: "1", name: "Ori", gamePass: { isGamePass: true } },
      ] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
      "POST https://collections.mp.microsoft.com/v7.0/collections/query": req => {
        if (emptyStore) return { body: { items: [] } };
        if (!JSON.parse(req.body!).continuationToken) return { body: { items: [], continuationToken } };
        return { body: { items: [
          { productId: "P2", productTitleId: "2", productKind: "Game", status: "Active" },
        ] } };
      },
      "GET https://displaycatalog.mp.microsoft.com/*": () => ({ body: { Products: catalogAvailable ? [
        { ProductId: "P2", LocalizedProperties: [{ Language: "en-US", ProductTitle: "Hades" }] },
      ] : [] } }),
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("Ori");
  const requests = (host: string) => app.requests().filter(r => r.url.includes(host));
  expect(requests("collections.mp.microsoft.com").length).toBe(0);
  expect(app.texts().join(" ")).toContain("未获 Xbox 游戏库访问权限");
  expect(JSON.parse(app.storage().library).games[0].owned).toBe(false);

  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitFor("Hades");
  const [collection, next] = requests("collections.mp.microsoft.com");
  const body = {
    maxPageSize: 1000, excludeDuplicates: true, market: "US", validityType: "All",
    beneficiaries: [{ identityType: "xuid", identityValue: "42", localTicketReference: "xbox-metacritic" }],
  };
  expect(JSON.parse(collection.body!)).toEqual(body);
  expect(JSON.parse(next.body!)).toEqual({ ...body, continuationToken });
  expect(Object.values(collection.headers)).toContain("XBL3.0 x=store;store-ticket");
  expect(Object.values(collection.headers)).toContain(PLAY);
  expect(Object.values(requests("titlehub.xboxlive.com")[0].headers)).toContain("XBL3.0 x=live;live-ticket");
  expect(requests("displaycatalog.mp.microsoft.com")[0].url).toContain("market=US");
  const games = JSON.parse(app.storage().library).games;
  expect(games.map((game: { name: string; owned: boolean }) => [game.name, game.owned])).toEqual([
    ["Hades", true], ["Ori", false],
  ]);

  catalogAvailable = false;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("DisplayCatalog")));
  expect(JSON.parse(app.storage().library).games[0].owned).toBe(true);
  emptyStore = true;
  const before = requests("collections.mp.microsoft.com").length;
  await app.press("id:settings");
  await app.press("从 Xbox 刷新");
  await app.waitUntil(() => app.texts().some(text => text.includes("商店返回 0 条购买记录")));
  expect(requests("collections.mp.microsoft.com").length).toBe(before + 1);
  expect(JSON.parse(app.storage().library).games).toEqual(games);
  await app.press("id:filters");
  await app.press("已拥有 + Game Pass");
  await app.press("仅已拥有");
  await app.press("id:apply");
  expect(app.shows("id:game-t:2")).toBe(true);
  expect(app.shows("id:game-t:1")).toBe(false);
});

test("a rejected Xbox ticket recaptures once and expired tickets return to Xbox sign-in", async () => {
  let history = 0;
  const app = await open("./fixtures/Microsoft.tsx", {
    width: 1000, height: 740,
    storage: { library: JSON.stringify({ mc: { "t:1": { status: "ok", genres: [], ts: Date.now() } } }) },
    network: {
      [init]: { status: 403 },
      "GET https://titlehub.xboxlive.com/*": () => ++history === 1
        ? { status: 401 } : { body: { titles: [{ titleId: "1", name: "Ori" }] } },
      "POST https://collections.mp.microsoft.com/*": { body: { items: [] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("Ori");
  await app.waitUntil(() => app.texts().some(text => text.includes("HowLongToBeat 暂不可用")));
  expect(app.texts().join(" ")).toContain("商店返回 0 条购买记录");
  expect(app.requests().filter(r => r.url.includes("titlehub.xboxlive.com")).length >= 2).toBe(true);

  const reopened = await open("../App.tsx", {
    width: 1000, height: 740, storage: app.storage(),
    network: {
      [init]: { status: 403 },
      "GET https://titlehub.xboxlive.com/*": { status: 401 },
    },
  });
  await reopened.press("id:settings");
  await reopened.press("从 Xbox 刷新");
  await reopened.waitFor("id:microsoft-login");
  expect(reopened.storage()["xbox.xbl"]).toBe(undefined);
  await reopened.press("id:close");
  expect(reopened.shows("Ori")).toBe(true);
});

test("a stored Microsoft refresh grant renews Xbox tickets after 401", async () => {
  let history = 0;
  const xsts = (req: StubRequest) => {
    const rp = JSON.parse(req.body || "{}").RelyingParty;
    if (rp === "http://xboxlive.com") {
      return { body: { Token: "live-token", NotAfter: "2099-01-01T00:00:00Z", DisplayClaims: { xui: [{ uhs: "live", xid: "456", gtg: "Player" }] } } };
    }
    return { body: { Token: "store-token", NotAfter: "2099-01-01T00:00:00Z", DisplayClaims: { xui: [{ uhs: "store" }] } } };
  };
  const app = await open("./fixtures/Msa.tsx", {
    width: 1000, height: 740,
    storage: { library: JSON.stringify({ settings: { online: false } }) },
    network: {
      [init]: { status: 403 },
      "POST https://user.auth.xboxlive.com/user/authenticate": { body: { Token: "user-token" } },
      "POST https://xsts.auth.xboxlive.com/xsts/authorize": xsts,
      "POST https://login.live.com/oauth20_token.srf": { body: { access_token: "msa-access-2", refresh_token: "msa-refresh-2" } },
      "GET https://titlehub.xboxlive.com/*": () => ++history === 1
        ? { status: 401 } : { body: { titles: [{ titleId: "1", name: "Ori" }] } },
      "POST https://collections.mp.microsoft.com/*": { body: { items: [] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("Ori");
  expect(app.requests().some(r => r.url.includes("login.live.com/oauth20_token.srf"))).toBe(true);
  expect(app.requests().filter(r => r.url.includes("titlehub.xboxlive.com")).length >= 2).toBe(true);
  expect(app.shows("id:microsoft-login")).toBe(false);
  expect(!!app.storage()["xbox.xbl"]).toBe(true);
});
