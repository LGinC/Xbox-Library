import { appInfo, locale, platform, signal, Storage } from "nsh";
import * as native from "nsh/updater";

type Stage = "idle" | "checking" | "current" | "available" | "manual" | "downloading" | "ready" | "installing" | "installFailed" | "permissionRequired" | "scheduled" | "failed";
type Updater = Pick<typeof native, "checkForUpdate" | "downloadUpdate" | "installAndRestart" | "installOnQuit">;
const defaults = { startup: true, auto: false, mirror: false };
const installed = native.shellInfo().version;
export const version = installed ?? appInfo().version;
export const releases = "https://github.com/LGinC/Xbox-Library/releases/latest";

export function createUpdater(api: Updater, android = platform.os === "android") {
  const prefs = signal(defaults);
  const stage = signal<Stage>("idle");
  const available = signal<native.AppUpdate | null>(null);
  const progress = signal(0);
  const dismissed = signal(false);
  let source: string | undefined;
  let request: AbortController | undefined;
  const channels = () => prefs().mirror ? ["proxy", "backup", undefined] : [undefined, "proxy", "backup"];
  const canCheck = () => ["idle", "current", "failed", "available", "manual", "installFailed", "permissionRequired"].includes(stage());
  const canInstall = () => ["ready", "installFailed", "permissionRequired"].includes(stage());

  async function start() {
    const [startup, auto, mirror] = await Promise.all(["startup", "auto", "mirror"].map(key => Storage.getItem("update." + key)));
    prefs.set({ startup: startup !== "false", auto: auto === "true", mirror: mirror === "true" });
    if (prefs().startup && installed && !appInfo().development) await check();
  }

  async function toggle(key: keyof typeof defaults) {
    const value = !prefs()[key];
    prefs.set({ ...prefs(), [key]: value });
    try { await Storage.setItem("update." + key, String(value)); }
    catch (e) {
      prefs.set({ ...prefs(), [key]: !value });
      throw e;
    }
  }

  async function check() {
    if (!canCheck()) return;
    stage.set("checking");
    available.set(null);
    let current = false;
    for (const channel of channels()) {
      let update;
      try { update = await api.checkForUpdate({ channel, locale: locale() }); }
      catch { continue; }
      if (!update) {
        current = true;
        if (!channel) break;
        continue;
      }
      source = channel;
      available.set(update);
      dismissed.set(false);
      stage.set(update.canInstall ? "available" : "manual");
      if (update.canInstall && prefs().auto) await download();
      return;
    }
    stage.set(current ? "current" : "failed");
  }

  async function download() {
    const update = available();
    if (!update?.canInstall || stage() !== "available") return;
    const controller = request = new AbortController();
    const { signal } = controller;
    stage.set("downloading");
    try {
      // NSH downloads the last successful check. Never switch versions during a retry.
      for (const channel of [source, ...channels().filter(c => c !== source)]) {
        progress.set(0);
        try {
          if (channel !== source) {
            const next = await api.checkForUpdate({ channel, locale: locale() });
            if (!next?.canInstall || next.version !== update.version) {
              stage.set("failed");
              return;
            }
            source = channel;
          }
          if (signal.aborted) break;
          await api.downloadUpdate(p => progress.set(p.total ? p.received / p.total : 0), { signal });
          stage.set("ready");
          dismissed.set(false);
          return;
        } catch { if (signal.aborted) break; }
      }
      stage.set(signal.aborted ? "available" : "failed");
    } finally { request = undefined; }
  }

  async function install(onQuit: boolean) {
    if (!canInstall() || (android && onQuit)) return;
    stage.set("installing");
    try {
      if (onQuit) {
        await api.installOnQuit();
        stage.set("scheduled");
      } else {
        await api.installAndRestart();
        if (android) stage.set("ready");
      }
    } catch (error) {
      const denied = error && typeof error === "object" && "code" in error && error.code === "ERR_NSH_UPDATE_PERMISSION_REQUIRED";
      stage.set(!android ? "failed" : denied ? "permissionRequired" : "installFailed");
    }
  }
  return { prefs, stage, available, progress, dismissed, start, toggle, canCheck, canInstall, check, download, cancel: () => request?.abort(), install };
}

export const updates = createUpdater(native);
