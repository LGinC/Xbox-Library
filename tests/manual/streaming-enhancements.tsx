import { expect, open, test } from "nsh/test";

test("local enhancement settings scroll and persist", async () => {
  const app = await open("../fixtures/streaming-enhancements.tsx", { width: 800, height: 800, reducedMotion: true,
    storage: { "test.redb": "memory" } });
  await app.waitUntil(() => app.texts("id:fixture-status").includes("ready"), { timeout: 30000 });
  let sequence = 0;
  async function inspect() {
    await app.press("id:fixture-inspect");
    sequence++;
    await app.waitUntil(() => {
      try { return JSON.parse(app.texts("id:fixture-report").join("")).sequence >= sequence; } catch { return false; }
    });
    return JSON.parse(app.texts("id:fixture-report").join("")).data;
  }
  await app.press("id:fixture-settings");
  let view = await inspect();
  expect(view.host).toBe("www.xbox.com");
  expect(view.path).toBe("/en-US/play");
  expect(view.dialog.width > 0 && view.dialog.height > 0).toBe(true);
  expect(view.tabs).toEqual(["global", "stream", "controller", "mkb", "stats"]);
  expect(view.serverRows).toBe(0);
  expect(view.visibleRows > 0).toBe(true);
  expect(view.scroll.height > view.scroll.client).toBe(true);
  expect(view.ancestry.some((item: { className: string }) => item.className.split(" ").includes("bx-settings-tab-contents"))).toBe(true);
  const firstRow = view.firstRow;
  for (let step = 0; step < 5; step++) await app.wheel("id:fixture-webview", { y: 240 });
  view = await inspect();
  expect(view.scroll.top > 0).toBe(true);
  expect(view.visibleRows > 0 && view.firstRow !== firstRow).toBe(true);
  for (let step = 0; step < 5; step++) await app.wheel("id:fixture-webview", { y: -240 });
  view = await inspect();
  expect(view.scroll.top).toBe(0);
  expect(view.firstRow).toBe(firstRow);
  const initial = view.ipv6;
  expect(typeof initial).toBe("boolean");
  await app.press("id:fixture-toggle");
  view = await inspect();
  expect(view.ipv6).toBe(!initial);
  expect(view.stored).toBe(view.ipv6);
  const chosen = view.ipv6;
  await app.press("id:fixture-tab-stream");
  view = await inspect();
  expect(view.active).toBe("stream");
  expect(view.visibleRows > 0).toBe(true);
  await app.press("id:fixture-presets");
  await app.waitUntil(() => app.texts("id:fixture-preset-status").some(status => ["ready", "failed"].includes(status)));
  view = await inspect();
  expect(view.presets).toEqual({status:"ready",phase:"save",added:true,edited:true});
  await app.press("id:fixture-reload");
  await app.waitUntil(() => app.texts("id:fixture-status").includes("ready"), { timeout: 30000 });
  await app.press("id:fixture-settings");
  view = await inspect();
  expect(view.ipv6).toBe(chosen);
  expect(view.stored).toBe(chosen);
  await app.press("id:fixture-presets");
  await app.waitUntil(() => app.texts("id:fixture-preset-status").some(status => ["ready", "failed"].includes(status)));
  view = await inspect();
  expect(view.presets).toEqual({status:"ready",phase:"reload",persisted:true,deleted:true});
  await app.press("id:fixture-toggle");
  view = await inspect();
  expect(view.ipv6).toBe(initial);
  await app.press("id:fixture-login");
  await app.waitUntil(() => app.texts("id:fixture-login-status").includes("ready"), { timeout: 10000 });
  view = await inspect();
  expect(view.login.tokenKept).toBe(true);
  expect(view.login.regions).toEqual([{ name: "KOREACENTRAL", isDefault: true }]);
  expect(app.texts("id:fixture-leak")).toEqual(["clean"]);
  await app.press("id:fixture-controller");
  await app.waitUntil(() => app.texts("id:fixture-controller-status").some(status => ["ready", "failed"].includes(status)), { timeout: 10000 });
  const nativeCounts = JSON.parse(app.texts("id:fixture-native-counts").join(""));
  expect(nativeCounts.reset >= 2 && nativeCounts.apply >= 10).toBe(true);
  view = await inspect();
  expect(view.controller).toEqual({
    status: "ready", connected: true, disconnected: true, repeatIgnored: true, stoppedIgnored: true,
    frames: [
      { a: 1, x: 0 }, { a: 0, x: 0 },
      { a: 0, x: -1 }, { a: 0, x: 1 }, { a: 0, x: -1 }, { a: 0, x: 0 },
      { a: 1, x: 0 }, { a: 1, x: -1 }, { a: 0, x: 0 },
      { a: 0, x: 1 }, { a: 0, x: 0 }, { a: 0, x: 0 },
    ],
  });
  await app.press("id:fixture-screenshot");
  await app.waitUntil(() => {
    try { return JSON.parse(app.texts("id:fixture-download").join("")).state === "finished"; } catch { return false; }
  }, { timeout: 10000 });
  const download = JSON.parse(app.texts("id:fixture-download").join(""));
  expect(download.png && download.bytes > 8).toBe(true);
  await app.press("id:fixture-pointer");
  await app.waitUntil(() => app.texts("id:fixture-pointer-status").join("").includes("prepared"));
  await app.press("id:fixture-webview-click");
  await app.waitUntil(() => /ready|failed/.test(app.texts("id:fixture-pointer-status").join("")), {timeout:10000});
  expect(JSON.parse(app.texts("id:fixture-pointer-status").join(""))).toEqual({
    channel: "fixture-pointer", status: "ready", trusted: true, focused: true, captured: true, released: true,
  });
}, 90000);
