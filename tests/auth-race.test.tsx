import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

function tickets(request: StubRequest) {
  const live = JSON.parse(request.body || "{}").RelyingParty === "http://xboxlive.com";
  return { body: {
    Token: live ? "live-token" : "store-token",
    NotAfter: "2099-01-01T00:00:00Z",
    DisplayClaims: { xui: [live ? { uhs: "live", xid: "456" } : { uhs: "store" }] },
  } };
}

test("canceling sign-in during token exchange does not save a session", async () => {
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      "POST https://user.auth.xboxlive.com/user/authenticate": {
        delay: 1000, body: { Token: "user-token" },
      },
      "POST https://xsts.auth.xboxlive.com/xsts/authorize": tickets,
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitUntil(() => app.requests().some(request => request.url.includes("user.auth.xboxlive.com")));
  await app.press("id:cancel");
  await app.waitFor("auth.cancelled");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

function openForRenewal(refresh: () => StubResponse) {
  let history = 0;
  return open("./fixtures/AuthRace.tsx", {
    network: {
      "POST https://user.auth.xboxlive.com/user/authenticate": { body: { Token: "user-token" } },
      "POST https://xsts.auth.xboxlive.com/xsts/authorize": tickets,
      "GET https://titlehub.xboxlive.com/*": () => ++history === 1
        ? { body: { titles: [{ titleId: "1", name: "Ori" }] } }
        : { status: 401 },
      "POST https://collections.mp.microsoft.com/*": { body: { items: [] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
      "POST https://login.live.com/oauth20_token.srf": refresh,
    },
  });
}

test("logout during ticket renewal cannot restore the old session", async () => {
  const app = await openForRenewal(() => ({
    delay: 1000, body: { access_token: "next-access", refresh_token: "next-refresh" },
  }));
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  expect(!!app.storage()["xbox.xbl"]).toBe(true);
  await app.press("id:connect");
  await app.waitUntil(() => app.requests().some(request => request.url.includes("oauth20_token.srf")));
  await app.press("id:logout");
  await app.waitFor("signed out");
  await app.waitFor("auth.cancelled");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

test("temporary renewal failures retain the saved grant for another attempt", async () => {
  let status = 429;
  const app = await openForRenewal(() => ({ status }));
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  const grant = app.storage()["xbox.xbl"];
  expect(!!grant).toBe(true);
  for (const failure of [429, 503]) {
    status = failure;
    await app.press("id:connect");
    await app.waitFor("HTTP " + failure);
    expect(app.storage()["xbox.xbl"] === grant).toBe(true);
  }
});
