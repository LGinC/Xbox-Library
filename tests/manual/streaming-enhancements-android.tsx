import { expect, open, test } from "nsh/test";

test("Android enhancement settings respond to touch and persist", async () => {
  const app = await open("../fixtures/streaming-enhancements.tsx", { reducedMotion: true });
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
  expect(view.visibleRows > 0 && view.firstRow !== null).toBe(true);
  expect(view.scroll.height > view.scroll.client).toBe(true);
  expect(view.ancestry.some((item: { className: string }) => item.className.split(" ").includes("bx-settings-tab-contents"))).toBe(true);

  const firstRow = view.firstRow;
  const webHeight = app.layout("id:fixture-webview")?.height ?? 0;
  const distance = Math.min(100, Math.floor(Math.min(webHeight, view.scroll.client) / 3));
  expect(distance >= 15).toBe(true);
  for (let step = 0; step < 8; step++) await app.drag("id:fixture-webview", { y: -distance });
  view = await inspect();
  expect(view.scroll.top > 0).toBe(true);
  expect(view.visibleRows > 0 && view.firstRow !== firstRow).toBe(true);
  for (let step = 0; step < 12; step++) await app.drag("id:fixture-webview", { y: distance });
  view = await inspect();
  expect(view.scroll.top).toBe(0);
  expect(view.visibleRows > 0).toBe(true);
  expect(view.firstRow).toBe(firstRow);

  const initial = view.ipv6;
  expect(typeof initial).toBe("boolean");
  await app.press("id:fixture-toggle");
  view = await inspect();
  expect(view.ipv6).toBe(!initial);
  expect(view.stored).toBe(view.ipv6);
  const chosen = view.ipv6;

  for (const tab of ["stream", "controller", "mkb", "stats"]) {
    await app.press("id:fixture-tab-" + tab);
    view = await inspect();
    expect(view.active).toBe(tab);
    expect(view.visibleRows > 0).toBe(true);
  }

  await app.press("id:fixture-reload");
  await app.waitUntil(() => app.texts("id:fixture-status").includes("ready"), { timeout: 30000 });
  await app.press("id:fixture-settings");
  view = await inspect();
  expect(view.ipv6).toBe(chosen);
  expect(view.stored).toBe(chosen);
  await app.press("id:fixture-toggle");
  view = await inspect();
  expect(view.ipv6).toBe(initial);

  await app.press("id:fixture-screenshot");
  await app.waitUntil(() => {
    try { return JSON.parse(app.texts("id:fixture-download").join("")).state === "finished"; } catch { return false; }
  }, { timeout: 10000 });
  const download = JSON.parse(app.texts("id:fixture-download").join(""));
  expect(download.png && download.bytes > 8).toBe(true);
}, 120000);
