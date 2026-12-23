import { expect, open, test } from "nsh/test";

for (const platform of ["ios", "android"] as const) {
  const width = platform === "ios" ? 390 : 360;
  const height = platform === "ios" ? 844 : 740;
  const safeArea = platform === "ios" ? { top: 47, bottom: 24 } : { top: 35, bottom: 48 };
  const device = { platform, width, height, safeArea };

  test(`${platform} keeps sign-in and library actions inside the safe area`, async () => {
    const app = await open("../App.tsx", device);
    function visible(id: string) {
      const box = app.layout("id:" + id)!;
      expect(box.width > 0 && box.height > 0 && !box.hidden).toBe(true);
      expect(box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
      expect(box.y >= safeArea.top - 1 && box.y + box.height <= height - safeArea.bottom + 1).toBe(true);
    }
    visible("settings");
    await app.press("连接 Xbox");
    visible("close");
    visible("microsoft-login");
    expect(app.layout("id:microsoft-login")!.width >= 310).toBe(true);
    await app.press("id:close");
    expect(app.storage()["xbox.oauth"]).toBe(undefined);
    await app.press("查询 Metacritic 评分和 HowLongToBeat 时长");
    await app.type("id:titles", "Hades");
    await app.press("id:submit");
    await app.waitFor("id:game-m:hades");
    for (const id of ["settings", "search", "filters", "grid", "game-m:hades"]) visible(id);
    await app.press("id:filters");
    await app.press("id:apply");
    await app.press("id:game-m:hades");
    visible("close");
    await app.press("id:close");
    await app.press("id:settings");
    await app.press("连接 Xbox");
    visible("microsoft-login");
    await app.press("id:close");
    expect(app.requests().length).toBe(0);
  });
}

test("mobile exports send the generated file to the system share sheet", async () => {
  const library = JSON.stringify({ games: [{ id: "m:hades", name: "Hades", source: "manual" }], settings: { online: false } });
  const written: string[] = [];
  const shared: string[] = [];
  const app = await open("../App.tsx", {
    platform: "android", width: 390, height: 844, storage: { library },
    modules: {
      process: { default: { dataDir: "/app" } },
      "fs/promises": { writeFile: (path: string) => written.push(path) },
      "nsh-extra": { "Share.show": ({ files }: { files: string[] }) => shared.push(...files) },
    },
  });
  for (const label of ["导出备份", "导出 CSV"]) {
    await app.press("id:settings");
    await app.press(label);
    await app.waitUntil(() => !app.shows("id:close"));
    expect(app.shows("已保存到 " + written[written.length - 1])).toBe(false);
  }
  expect(shared).toEqual(written);
  expect(shared.map(file => file.split(".").pop())).toEqual(["json", "csv"]);
});
