import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { auth, owned, token } from "./fixtures/xbox";

test("canceling device sign-in during token exchange does not save a session", async () => {
  const app = await open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      "POST https://user.auth.xboxlive.com/user/authenticate": {
        delay: 1000, body: { Token: "user-token" },
      },
    },
  });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitUntil(() => app.requests().some(request => request.url.includes("user.auth.xboxlive.com")));
  await app.press("id:cancel");
  await app.waitFor("auth.cancelled");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

function openForRenewal(refresh: (request: StubRequest) => StubResponse) {
  return open("./fixtures/AuthRace.tsx", {
    network: {
      ...auth, ...owned,
      [token]: (request: StubRequest) => request.body?.includes("grant_type=refresh_token")
        ? refresh(request)
        : { body: { access_token: "msa-access", refresh_token: "msa-refresh" } },
    },
  });
}

test("logout during renewal cannot restore the old session", async () => {
  const app = await openForRenewal(() => ({
    delay: 1000, body: { access_token: "next-access", refresh_token: "next-refresh" },
  }));
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  expect(!!app.storage()["xbox.xbl"]).toBe(true);
  await app.press("id:connect");
  await app.waitUntil(() => app.requests().some(request => request.body?.includes("grant_type=refresh_token")));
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

test("each sync rotates the grant and an invalid grant ends the connection", async () => {
  let round = 0;
  const app = await openForRenewal(() => ++round === 1
    ? { body: { access_token: "next-access", refresh_token: "next-refresh" } }
    : { status: 400, body: { error: "invalid_grant" } });
  await app.waitFor("ready");
  await app.press("id:connect");
  await app.waitFor("connected");
  await app.press("id:connect");
  await app.waitFor("connected");
  await app.press("id:connect");
  await app.waitFor("auth.expired");
  const renewals = app.requests().filter(request => request.body?.includes("grant_type=refresh_token"));
  expect(renewals.length).toBe(2);
  expect(renewals[0].body).toContain("refresh_token=msa-refresh");
  expect(renewals[1].body).toContain("refresh_token=next-refresh");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});
