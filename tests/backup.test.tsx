import { expect, open, test } from "nsh/test";

// NSH supplies onPick fixtures in its headless runner.
test("source extension backup needs confirmation and never restores an Xbox session", async () => {
  const app = await open("../App.tsx", { width: 1220, height: 800 });
  const data = new TextEncoder().encode(JSON.stringify({ app: "xbox-metacritic", format: 1, data: { games: [{ id: "m:hades", name: "Hades", source: "manual" }], xbl: "private" } }));
  app.onPick(() => [{ name: "old.json", data }]);
  await app.press("恢复备份");
  expect(app.shows("id:titles")).toBe(true);
  expect(app.dialogs().length).toBe(1);
  expect(app.storage().library).toBe(undefined);
  app.onDialog(d => d.buttons[1]);
  await app.press("恢复备份");
  await app.waitFor("id:game-m:hades");
  expect(app.storage().library.includes("private")).toBe(false);
});

test("a malformed backup cannot reach the overwrite prompt", async () => {
  const library = JSON.stringify({ games: [{ id: "a", name: "Ori" }], settings: { online: false } });
  const app = await open("../App.tsx", { width: 640, height: 530, storage: { library } });
  app.onPick(() => [{ name: "bad.json", data: new TextEncoder().encode('{"app":"xbox-metacritic","data":{"games":[{}]}}') }]);
  await app.press("id:settings");
  await app.press("恢复备份");
  await app.waitFor("这不是 Xbox 游戏库的备份文件。");
  expect(app.dialogs().length).toBe(0);
  expect(app.storage().library).toBe(library);
});

test("reopening finishes an interrupted restore before exposing the new library", async () => {
  const app = await open("../App.tsx", {
    width: 1000, height: 740,
    storage: {
      library: JSON.stringify({
        _pendingLogout: true, settings: { online: false },
        games: [{ id: "m:hades", name: "Hades", source: "manual" }],
      }),
      "xbox.xbl": "interrupted-restore-fixture",
    },
  });
  await app.waitFor("id:game-m:hades");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
  expect(JSON.parse(app.storage().library)._pendingLogout).toBe(undefined);
});

test("an over-quota restore keeps the signed-in library and a smaller retry signs out", async () => {
  const app = await open("./fixtures/Microsoft.tsx", {
    width: 1000, height: 740, storage: { library: '{"settings":{"online":false}}' },
    network: {
      "GET https://titlehub.xboxlive.com/*": { body: { titles: [{ titleId: "1", name: "Ori" }] } },
      "POST https://collections.mp.microsoft.com/*": { body: { items: [] } },
      "POST https://userstats.xboxlive.com/*": { body: { statlistscollection: [] } },
    },
  });
  await app.press("连接 Xbox");
  await app.waitFor("Ori");
  await app.press("id:settings");
  await app.waitFor("退出登录");
  const saved = app.storage();
  expect(!!saved["xbox.xbl"]).toBe(true);

  let note = "x".repeat(5 * 1024 * 1024);
  app.onPick(() => [{ name: "library.json", data: new TextEncoder().encode(JSON.stringify({
    app: "xbox-metacritic", data: {
      games: [{ id: "m:hades", name: "Hades", source: "manual" }],
      marks: { "m:hades": { note } }, settings: { online: false },
    },
  })) }]);
  app.onDialog(d => d.buttons[1]);
  await app.press("恢复备份");
  await app.waitFor("本地存储空间不足，请导出备份。");
  expect(app.storage().library).toBe(saved.library);
  expect(app.storage()["xbox.xbl"] === saved["xbox.xbl"]).toBe(true);

  note = "finished";
  await app.press("恢复备份");
  await app.waitFor("id:game-m:hades");
  expect(app.storage()["xbox.xbl"]).toBe(undefined);
});
