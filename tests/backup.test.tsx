import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, collections, deviceCode, owned, token } from "./fixtures/xbox";

// NSH supplies onPick fixtures in its headless runner.
test("source extension backup needs confirmation and never restores an Xbox session", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800 });
  const data = new TextEncoder().encode(JSON.stringify({ app: "xbox-metacritic", format: 1, data: { games: [{ id: "m:hades", name: "Hades", source: "manual" }], xbl: "private" } }));
  app.onPick(() => [{ name: "old.json", data }]);
  await app.press("恢复备份");
  expect(app.shows("id:titles")).toBe(true);
  expect(app.dialogs().length).toBe(1);
  expect(app.storage().testLibrary).toBe(undefined);
  app.onDialog(d => d.buttons[1]);
  await app.press("恢复备份");
  await app.waitFor("id:game-m:hades");
  expect(app.storage().testLibrary.includes("private")).toBe(false);
});

test("a malformed backup cannot reach the overwrite prompt", async () => {
  const library = JSON.stringify({ games: [{ id: "a", name: "Ori" }], settings: { online: false } });
  const app = await open("../App.tsx", { width: 640, height: 530, storage: { testLibrary: library } });
  app.onPick(() => [{ name: "bad.json", data: new TextEncoder().encode('{"app":"xbox-metacritic","data":{"games":[{}]}}') }]);
  await app.press("id:settings");
  await app.press("恢复备份");
  await app.waitFor("这不是 Xbox 游戏库的备份文件。");
  expect(app.dialogs().length).toBe(0);
  expect(app.storage().testLibrary).toBe(library);
});

test("a failed startup supports retry and confirmed recovery without discarding an invalid file", async () => {
  const app = await open("../App.tsx", { width: 360, height: 740, storage: { testLibrary: "broken", "xbox.xbl": "stale" } });
  await app.waitFor("id:retry-open");
  await app.press("id:retry-open");
  await app.waitFor("id:recover-backup");
  app.onPick(() => [{ name: "invalid.json", data: new TextEncoder().encode("{}") }]);
  await app.press("id:recover-backup");
  await app.waitUntil(() => app.enabled("id:rebuild"));
  expect(app.dialogs().length).toBe(0);
  expect(app.storage().testLibrary).toBe("broken");
  app.onDialog(d => d.buttons[0]);
  await app.press("id:rebuild");
  await app.waitUntil(() => app.dialogs().length === 1 && app.enabled("id:recover-backup"));
  expect(app.storage().testLibrary).toBe("broken");
  app.onPick(() => [{ name: "backup.json", data: new TextEncoder().encode(JSON.stringify({
    app: "xbox-metacritic", data: { settings: { online: false }, games: [{ id: "a", name: "Recovered" }] },
  })) }]);
  app.onDialog(d => d.buttons[1]);
  await app.press("id:recover-backup");
  await app.waitFor("id:game-a");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
  expect(JSON.parse(app.storage().testLibrary).games[0].name).toBe("Recovered");
});

test("confirmed recovery can start with an empty library", async () => {
  const app = await open("../App.tsx", { storage: { testLibrary: '{"games":false}' } });
  await app.waitFor("id:rebuild");
  app.onDialog(d => d.buttons[1]);
  await app.press("id:rebuild");
  await app.waitFor("id:titles");
  expect(JSON.parse(app.storage().testLibrary).games).toEqual([]);
});

test("reopening finishes an interrupted restore before exposing the new library", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: {
      testLibrary: JSON.stringify({
        _pendingLogout: true, settings: { online: false },
        games: [{ id: "m:hades", name: "Hades", source: "manual" }],
      }),
      "xbox.xbl": "interrupted-restore-fixture",
    },
  });
  await app.waitFor("id:game-m:hades");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
  expect(JSON.parse(app.storage().testLibrary)._pendingLogout).toBe(undefined);
});

test("restoring a library larger than NSH Storage's quota succeeds and signs out", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740, storage: { testLibrary: '{"settings":{"online":false}}' },
    network: { ...auth, ...owned },
  });
  await app.press("连接 Xbox");
  await app.waitFor("极限竞速");
  await app.press("id:settings");
  await app.waitFor("退出登录");
  expect(!!app.storage()["xbox.xbl"]).toBe(true);

  const note = "x".repeat(17 * 1024 * 1024);
  app.onPick(() => [{ name: "library.json", data: new TextEncoder().encode(JSON.stringify({
    app: "xbox-metacritic", data: {
      games: [{ id: "m:hades", name: "Hades", source: "manual" }],
      marks: { "m:hades": { note } }, settings: { online: false },
    },
  })) }]);
  app.onDialog(d => d.buttons[1]);
  await app.press("恢复备份");
  await app.waitFor("id:game-m:hades", { timeout: 15000 });
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});

test("a new database ignores the old library and syncs with the saved Xbox grant", async () => {
  const network = { ...auth, ...owned };
  const signedIn = await open("../App.tsx", { network });
  await signedIn.press("连接 Xbox");
  await signedIn.waitFor("极限竞速");
  const old = JSON.stringify({ games: [{ id: "m:old", name: "Legacy manual game", source: "manual" }] });
  const app = await open("../App.tsx", { network, storage: { library: old, "xbox.xbl": signedIn.storage()["xbox.xbl"] } });
  await app.waitFor("极限竞速");
  expect(app.shows("Legacy manual game")).toBe(false);
  expect(app.storage().library).toBe(old);
  expect(app.requests().some(r => r.url === token.slice(5))).toBe(true);
  expect(app.requests().some(r => r.url === deviceCode.slice(5))).toBe(false);
  const reopened = await open("../App.tsx", { storage: app.storage(), network });
  await reopened.waitFor("极限竞速");
  expect(reopened.requests().some(r => r.url === collections.slice(5))).toBe(false);
});
