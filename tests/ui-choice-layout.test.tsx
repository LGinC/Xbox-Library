import { expect, test } from "nsh/test";
import { open } from "./openApp";

test("statistics scope selector stays inside its card on a narrow screen", async () => {
  const app = await open("../App.tsx", {
    platform: "android", width: 320, height: 720,
    storage: { testLibrary: JSON.stringify({
      lang: "zh-CN", games: [{ id: "example", name: "Example", source: "manual", owned: true }], settings: { online: false },
    }) },
  });
  await app.waitFor("id:stats");
  await app.press("id:stats");
  const page = app.layout("id:stats-page")!;
  const heading = app.layout("text:清库存计算器")!;
  const selector = app.layout("label:计算范围")!;
  const inset = heading.x - page.x;
  expect(selector.width > 0 && selector.x >= heading.x - 1 &&
    selector.x + selector.width <= page.x + page.width - inset + 1).toBe(true);
  await app.press("label:计算范围");
  await app.press("所有未玩游戏");
  expect(app.shows("所有未玩游戏")).toBe(true);
}, 60000);
