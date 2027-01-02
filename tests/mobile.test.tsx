import { expect, test } from "nsh/test";
import { open } from "./openApp";
import chinese from "../locales/zh-CN.json";

import { auth, deviceCode } from "./fixtures/xbox";

for (const platform of ["ios", "android"] as const) {
  const width = platform === "ios" ? 390 : 360;
  const height = platform === "ios" ? 844 : 740;
  const safeArea = platform === "ios" ? { top: 47, bottom: 24 } : { top: 35, bottom: 48 };
  const device = { platform, width, height, safeArea, network: { [deviceCode]: auth[deviceCode] } };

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
    await app.waitFor("id:device-code");
    visible("device-code");
    visible("open-microsoft");
    await app.press("id:close");
    expect(app.storage()["xbox.xbl"]).toBe(undefined);
    await app.press(chinese.source);
    await app.type("id:titles", "Hades");
    await app.press("id:submit");
    await app.waitFor("id:game-m:hades");
    for (const id of ["settings", "search", "filters", "grid", "game-m:hades"]) visible(id);
    await app.press("id:filters");
    visible("apply");
    await app.press("id:apply");
    await app.press("id:game-m:hades");
    visible("close");
    await app.press("id:close");
    await app.press("id:settings");
    await app.press("连接 Xbox");
    await app.waitFor("id:device-code");
    visible("device-code");
    visible("open-microsoft");
    await app.press("id:close");
    expect(app.requests().map(r => r.url)).toEqual([deviceCode.slice(5), deviceCode.slice(5)]);
  });

  test(`${platform} scrolls the library table horizontally and vertically`, async () => {
    const games = Array.from({ length: 20 }, (_, i) => ({
      id: "g" + String(i).padStart(2, "0"), name: "Game " + String(i).padStart(2, "0"), source: "manual",
    }));
    const testLibrary = JSON.stringify({
      games, settings: { online: false }, sort: { key: "name", dir: "asc" },
      mc: { g00: { status: "ok", user: 8.3, meta: 95, userCount: 857 } },
    });
    const app = await open("../App.tsx", { ...device, clock: {}, storage: { testLibrary } });
    await app.waitFor("id:game-g00");
    expect(app.layout("id:tab-all")!.y).toBe(app.layout("id:tab-later")!.y);
    const header = app.layout("id:sort-meta")!;
    expect(header.clipped).toBe(false);
    expect(app.layout("text:95")!.x).toBe(header.x);
    expect(app.layout("id:game-g05")!.clipped).toBe(false);
    const rowY = app.layout("id:game-g02")!.y;
    await app.drag("id:game-g01", { x: -96 });
    const moved = app.layout("id:sort-meta")!.x;
    expect(moved < header.x).toBe(true);
    expect(app.layout("text:95")!.x).toBe(moved);
    expect(app.shows("id:close")).toBe(false);
    expect(app.layout("id:more-g00")!.clipped).toBe(false);
    await app.press("id:more-g00");
    expect(app.shows("id:menu-details")).toBe(true);
    await app.press("id:close");
    await app.scroll("id:games", 72);
    expect(app.layout("id:game-g02")!.y < rowY).toBe(true);
    await app.scroll("id:games-horizontal", 2000);
    expect(app.layout("id:sort-mine")!.clipped).toBe(false);
    await app.press("id:sort-mine");
    expect(JSON.parse(app.storage().testLibrary).sort).toEqual({ key: "mine", dir: "desc" });
    await app.press("id:grid");
    await app.waitFor("id:game-g00");
    await app.press("id:list");
    expect(app.layout("id:sort-meta")!.x).toBe(header.x);
  });
}

test("mobile exports send the generated file to the system share sheet", async () => {
  const library = JSON.stringify({ games: [{ id: "m:hades", name: "Hades", source: "manual" }], settings: { online: false } });
  const written: string[] = [];
  const shared: string[] = [];
  const app = await open("../App.tsx", {
    platform: "android", width: 390, height: 844, storage: { testLibrary: library },
    modules: {
      process: { default: { dataDir: "/app" } },
      "fs/promises": { writeFile: (path: string) => written.push(path) },
      "nsh-extra": { "Share.show": ({ files }: { files: string[] }) => shared.push(...files) },
    },
  });
  await app.waitFor("id:settings");
  for (const label of ["导出备份", "导出 CSV"]) {
    await app.press("id:settings");
    await app.press(label);
    await app.waitUntil(() => !app.shows("id:close"));
    expect(app.shows("已保存到 " + written[written.length - 1])).toBe(false);
  }
  expect(shared).toEqual(written);
  expect(shared.map(file => file.split(".").pop())).toEqual(["json", "csv"]);
});
