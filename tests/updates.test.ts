import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { createUpdater } from "../src/services/updates";

const release = { version: "1.3.0", canInstall: true, url: "https://github.com/", shell: false };
const api = {
  async checkForUpdate() { return release; },
  async downloadUpdate() {},
  async installOnQuit() {},
  async installAndRestart() {},
};

test("manual download changes routes after failure, verifies the version again and waits for an install choice", async () => {
  const calls: string[] = [];
  const app = createUpdater({
    ...api,
    async checkForUpdate(options) { calls.push(options?.channel ?? "github"); return release; },
    async downloadUpdate(progress) {
      if (calls.length === 1) throw new Error("offline");
      progress?.({ received: 7, total: 10 });
    },
    async installOnQuit() { calls.push("quit"); },
  });
  await app.check();
  expect(app.stage()).toBe("available");
  await app.download();
  expect(app.progress()).toBe(0.7);
  expect(app.stage()).toBe("ready");
  await app.check();
  expect(calls).toEqual(["github", "proxy"]);
  await app.install(true);
  expect(app.stage()).toBe("scheduled");
  expect(calls).toEqual(["github", "proxy", "quit"]);
});

test("automatic download uses the first verified channel, never auto-installs and reports install failure", async () => {
  const calls: string[] = [];
  const app = createUpdater({
    ...api,
    async checkForUpdate(options) {
      calls.push(options?.channel ?? "github");
      if (options?.channel === "proxy") throw new Error("invalid signature");
      return release;
    },
    async downloadUpdate() { calls.push("download"); },
    async installAndRestart() { calls.push("restart"); throw new Error("read-only"); },
  });
  app.prefs.set({ startup: true, auto: true, mirror: true });
  await app.check();
  expect(calls).toEqual(["proxy", "backup", "download"]);
  await app.install(false);
  expect(calls.at(-1)).toBe("restart");
  expect(app.stage()).toBe("failed");
});

test("cancel stops failover, and a different signed version cannot replace the selected update", async () => {
  let attempts = 0;
  const app = createUpdater({
    ...api,
    async checkForUpdate(options) { return options?.channel ? { ...release, version: "1.2.9" } : release; },
    async downloadUpdate(_, options) {
      attempts++;
      if (attempts === 1) app.cancel();
      throw new Error(options?.signal?.aborted ? "cancelled" : "offline");
    },
  });
  await app.check();
  await app.download();
  expect(app.stage()).toBe("available");
  await app.download();
  await app.install(false);
  expect(attempts).toBe(2);
  expect(app.stage()).toBe("failed");
});

test("an installation without updater support never downloads or replaces files", async () => {
  let downloads = 0;
  const app = createUpdater({
    ...api,
    async checkForUpdate() { return { ...release, canInstall: false }; },
    async downloadUpdate() { downloads++; },
  });
  app.prefs.set({ startup: true, auto: true, mirror: false });
  await app.check();
  await app.download();
  expect(app.stage()).toBe("manual");
  expect(downloads).toBe(0);
});

test("Android can retry after denied install permission or returning from the installer", async () => {
  let downloads = 0;
  let installs = 0;
  const app = createUpdater({
    ...api,
    async downloadUpdate() { downloads++; },
    async installAndRestart() {
      installs++;
      if (installs === 1) throw Object.assign(new Error("Permission required"), { code: "ERR_NSH_UPDATE_PERMISSION_REQUIRED" });
      if (installs === 2) throw new Error("Installation failed");
    },
  }, true);
  await app.check();
  await app.download();
  await app.install(true);
  expect(app.stage()).toBe("ready");
  await app.install(false);
  expect(app.stage()).toBe("permissionRequired");
  expect(app.canCheck()).toBe(true);
  await app.install(false);
  expect(app.stage()).toBe("installFailed");
  expect(app.canCheck()).toBe(true);
  await app.install(false);
  expect(app.stage()).toBe("ready");
  await app.install(false);
  expect(downloads).toBe(1);
  expect(installs).toBe(4);
});

test("a stale mirror does not hide a newer signed release, and unavailable feeds do not report success", async () => {
  let offline = false;
  const app = createUpdater({
    ...api,
    async checkForUpdate(options) {
      if (offline) throw new Error("offline");
      return options?.channel ? null : release;
    },
  });
  app.prefs.set({ startup: false, auto: false, mirror: true });
  await app.check();
  expect(app.stage()).toBe("available");
  offline = true;
  await app.check();
  expect(app.stage()).toBe("failed");
  expect(app.available()).toBe(null);
});

test("update settings are accessible offline and saved on this device", async () => {
  const app = await open("../App.tsx", { width: 420, height: 740, storage: { testLibrary: '{"lang":"en","settings":{"online":false}}' } });
  await app.press("id:settings");
  await app.press("id:updates");
  await app.press("Check for updates on startup");
  await app.press("Prefer a mirror in mainland China");
  await app.waitUntil(() => app.storage()["update.startup"] === "false" && app.storage()["update.mirror"] === "true");
  expect(app.shows("id:update-check")).toBe(true);
  await app.press("id:update-releases");
  expect(app.openedUrls()).toEqual(["https://github.com/LGinC/Xbox-Library/releases/latest"]);
  expect(app.requests().length).toBe(0);
});
