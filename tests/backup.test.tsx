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
