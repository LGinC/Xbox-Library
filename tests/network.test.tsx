import { expect, open, test } from "nsh/test";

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

test("closing Microsoft sign-in cancels without requesting a device code or saving a grant", async () => {
  const app = await open("../App.tsx", { width: 960, height: 720 });
  await app.press("连接 Xbox");
  expect(app.shows("id:client")).toBe(false);
  expect(app.shows("id:microsoft-login")).toBe(true);
  await app.press("id:close");
  expect(app.requests().length).toBe(0);
  expect(app.shows("id:titles")).toBe(true);
  expect(app.storage()["xbox.oauth"]).toBe(undefined);
});

test("a rejected Xbox ticket renews once and a revoked grant returns to Microsoft sign-in", async () => {
  let history = 0;
  const tokenUrl = "POST https://login.microsoftonline.com/*/token";
  const app = await open("./fixtures/Microsoft.tsx", {
    width: 1000, height: 740, storage: { library: '{"settings":{"online":false}}' },
    network: {
      [tokenUrl]: { body: { access_token: "access", refresh_token: "first" } },
      "POST https://user.auth.xboxlive.com/*": { body: { Token: "user" } },
      "POST https://xsts.auth.xboxlive.com/*": { body: {
        Token: "ticket", NotAfter: "2099-01-01T00:00:00Z", DisplayClaims: { xui: [{ uhs: "1", xid: "42", gtg: "Player" }] },
      } },
      "GET https://titlehub.xboxlive.com/*": () => ++history === 1
        ? { status: 401 } : { body: { titles: [{ titleId: "1", name: "Ori" }] } },
      "POST https://collections.mp.microsoft.com/*": { body: { items: [] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("Ori");
  const grants = app.requests().filter(r => r.url.endsWith("/token"));
  expect(grants.length).toBe(2);
  expect(grants[1].body).toContain("grant_type=refresh_token");

  const reopened = await open("../App.tsx", {
    width: 1000, height: 740, storage: app.storage(),
    network: { [tokenUrl]: { status: 400, body: { error: "invalid_grant" } } },
  });
  await reopened.press("id:settings");
  await reopened.press("从 Xbox 刷新");
  await reopened.waitFor("id:microsoft-login");
  expect(reopened.storage()["xbox.oauth"]).toBe(undefined);
  await reopened.press("id:close");
  expect(reopened.shows("Ori")).toBe(true);
});
