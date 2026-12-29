import { availableLocales, t, type TranslationKey } from "nsh/i18n";
import { Picker, platform, signal } from "nsh";
import { Share } from "nsh-extra";
import { AlertDialog } from "nsh/base";
import { revealPath } from "nsh/desktop";
import { writeFile } from "fs/promises";
import process from "process";
import { join } from "path";
import { Library, Xbox, Scores, type SyncProgress } from "xbox-native";
import { index, positions, query, state, subscribe, type Game } from "./core/state";
import { dateS } from "./core/i18n.js";
import { csvLabels, progressLabel, resultLabel, syncLabel } from "./services/labels";
import { watchOrderPrices } from "./services/exchange";
import { clearCatalogCache } from "./services/catalog-cache";

export type PreviewGame = { id: string; title: string; platforms: string[] };
export const languages = Object.fromEntries(availableLocales().map(tag => [tag, t("language.name", { locale: tag })]));
export const dialog = signal("");
export const selected = signal("");
export const preview = signal<PreviewGame | null>(null);
export const fixing = signal(false);
export const lengthDraft = signal<Record<string, string> | null>(null);
export const busy = signal("");
export const status = signal("");
export const progress = signal<number | null>(null);
export const syncFailure = signal("");
export const error = signal("");
export const undo = signal<{ id: string; title: string } | null>(null);
export const deviceCode = signal("");

function fail(e: unknown) {
  const reason = e instanceof Error ? e.message : String(e);
  if (reason === "auth.cancelled") return;
  const key = /^(auth\.[a-zA-Z]+|backup\.invalid|account\.mismatch|devices\.mismatch|sync\.(empty|stopped|incomplete|igdbFailed)|storage\.failed|invalidLength|duplicate|match\.invalidUrl)$/.test(reason);
  error.set(key ? t(reason as TranslationKey) : reason);
}
export async function attempt(fn: () => Promise<unknown>) {
  error.set("");
  syncFailure.set("");
  try { await fn(); } catch (e) { fail(e); }
}
export function close() {
  if (dialog() === "xbox") {
    deviceCode.set("");
    Xbox.cancel().catch(fail);
  }
  dialog.set("");
  selected.set("");
  preview.set(null);
  lengthDraft.set(null);
}
export function show(name: string) {
  error.set("");
  dialog.set(name);
}
export function details(g: Game) {
  fixing.set(false);
  lengthDraft.set(null);
  selected.set(g.id);
  show("details");
}

export function previewProduct(game: PreviewGame) {
  preview.set(game);
  show("preview");
}

// The native write lock does not guarantee that rapid edits acquire it in input order.
let pendingEdit = Promise.resolve();
function enqueueEdit(write: () => Promise<void>) {
  pendingEdit = pendingEdit.then(() => attempt(write));
  return pendingEdit;
}

export function preference(key: string, value: unknown, done?: () => void) {
  return enqueueEdit(async () => {
    await Library.preference(key, value);
    done?.();
  });
}
export const switchPage = (view: string) => preference("view", view);
export const resetFilters = () => preference("filters", {}, () => query.set(""));
export const setLanguage = (lang: string) => preference("lang", lang, () => translateGames());

const stages = ["collections", "history", "orders", "verify", "catalog", "bundles", "extras", "playtime", "saving", "localizing"];
function syncProgress({ stage, current, total }: SyncProgress) {
  if (busy() !== "xbox") return;
  const step = stages.indexOf(stage);
  if (step < 0) return;
  const fraction = (step + 1 + (total ? current / total : 0)) / (stages.length + 1);
  progress.set(Math.max(progress() ?? 0, fraction));
  switch (stage) {
    case "collections": case "history": case "orders":
      status.set(t(`sync.${stage}`, { page: current }));
      break;
    case "verify": case "catalog": case "bundles": case "localizing": case "playtime":
      status.set(t(`sync.${stage}`, { current, total }));
      break;
    case "extras": case "saving":
      status.set(t(`sync.${stage}`));
  }
}

async function translateGames(force = false, notice = "") {
  try {
    const warning = await Xbox.localize(force, force ? syncProgress : () => {});
    if (notice || warning) status.set(notice + (warning ? t(warning as TranslationKey) : ""));
  } catch (e) { fail(e); }
}
export async function start() {
  try {
    await subscribe();
    watchOrderPrices(fail);
    if (await Library.initialSync()) return connect();
    translateGames();
    updateScores(false);
  } catch (e) { fail(e); }
}

let activeTask: Promise<void> | undefined;
let restarting = false;

export function updateScores(all = true, game?: Game, notice = "") {
  if (busy() || restarting) return;
  busy.set("scores");
  return activeTask = attempt(async () => {
    try {
      const result = await Scores.refresh(all, game?.id ?? null, p => {
        const total = p.mcTotal + (p.denied ? p.hl : p.hlTotal);
        if (total) progress.set((p.mc + p.hl) / total);
        status.set(notice + progressLabel(p));
      });
      if (result) {
        status.set(notice + resultLabel(result));
      }
    } finally { progress.set(null); busy.set(""); }
  });
}
export const stopScores = () => Scores.stop().catch(fail);

export async function connect() {
  if (restarting || busy() === "profile" || busy() === "devices") return;
  close();
  if (busy()) {
    restarting = true;
    try {
      // Wait for the old task to save completed results and clear its progress.
      await Promise.all([activeTask, busy() === "scores" ? Scores.stop() : Xbox.cancel()]);
    } catch (e) { fail(e); return; }
    finally { restarting = false; }
  }
  busy.set("xbox");
  status.set(t("authorizing"));
  return activeTask = attempt(async () => {
    let notice = "";
    try {
      const result = await Xbox.connect(code => {
        deviceCode.set(code);
        if (code) show("xbox");
        else if (dialog() === "xbox") dialog.set("");
      }, syncProgress);
      if (restarting) return;
      const label = syncLabel(result);
      notice = label + " ";
      status.set(label);
      await translateGames(true, notice);
    } catch (e) {
      if (!restarting && (e instanceof Error ? e.message : e) !== "auth.cancelled") {
        const at = state().libAt;
        syncFailure.set([t("retry.stage", { stage: status() }), at
          ? t("retry.previous", { date: dateS(at, { dateStyle: "medium", timeStyle: "short" }) })
          : t("retry.first")].join(" · "));
      }
      status.set("");
      throw e;
    } finally {
      if (dialog() === "xbox") dialog.set("");
      deviceCode.set("");
      progress.set(null);
      busy.set("");
    }
    updateScores(false, undefined, notice);
  });
}

export function signOut() {
  return attempt(async () => {
    await Xbox.logout();
    close();
    status.set(t("auth.signedOut"));
  });
}

async function confirmAction(title: string, description: string, label: string) {
  const result = await AlertDialog.show({ title, description, closeOnEscape: true, actions: [
    { id: "cancel", label: t("common.cancel"), role: "cancel" },
    { id: "ok", label, role: "destructive" },
  ] });
  return result.action === "ok";
}
export function edit(action: string, args: Record<string, unknown>, done?: () => void) {
  return enqueueEdit(async () => {
    await Library.edit(action, args);
    done?.();
  });
}
export function add(text: string, append: boolean, online: boolean) {
  if (busy()) return;
  attempt(async () => {
    if (!append && !(await confirmAction(t("overwrite"), t("clearList"), t("setup.load")))) return;
    await edit("add", { text, append, online }, () => {
      close();
      query.set("");
      undo.set(null);
      updateScores(false);
    });
  });
}
export const toggle = (g: Game, key: string) => edit("toggle", { id: g.id, key });
export function hide({ id, title }: Game) {
  edit("hide", { id }, () => {
    close();
    undo.set({ id, title });
  });
}
export const unhide = (one?: { id: string }) => edit("unhide", one ? { id: one.id } : {}, () => undo.set(null));

function reopen() {
  close();
  status.set("");
  undo.set(null);
  query.set("");
}

export function manageProfile(id: string, remove = false) {
  if (busy()) return;
  return attempt(async () => {
    if (!await confirmAction(t(remove ? "profiles.delete" : "profiles.title"),
      remove ? id : t("profiles.help"), t(remove ? "lists.delete" : id ? "profiles.switch" : "profiles.new")) || busy()) return;
    busy.set("profile");
    try {
      await pendingEdit;
      if (remove) await Library.deleteProfile(id);
      else {
        await Library.switchProfile(id);
        reopen();
      }
    } finally { busy.set(""); }
  });
}

export function syncDevices(send: boolean) {
  if (busy()) return;
  busy.set("devices");
  return attempt(async () => {
    await pendingEdit;
    if (send) return saveFile("Xbox-Personal", "json", await Library.personalData());
    const [picked] = await Picker.pickFiles({ filters: [{ name: "JSON", extensions: ["json"] }], maxSize: 16 * 1024 * 1024 });
    if (!picked) return;
    if (!picked.file) throw new Error(t("backup.readError"));
    const text = await picked.file.text();
    const { count, conflicts } = await Library.mergePersonal(text, "preview") as { count: number; conflicts: number };
    const result = await AlertDialog.show({
      title: t("devices.merge", { count }),
      description: conflicts ? t("devices.conflicts", { count: conflicts }) : t("devices.help"),
      actions: [
        { id: "cancel", label: t("common.cancel"), role: "cancel" },
        ...(conflicts ? [{ id: "local", label: t("devices.local") }] : []),
        { id: "remote", label: t(conflicts ? "devices.remote" : "devices.receive") },
      ],
    });
    if (result.action !== "local" && result.action !== "remote") return;
    await pendingEdit;
    await Library.mergePersonal(text, result.action);
    close();
    status.set(t("devices.done"));
  }).finally(() => busy.set(""));
}
export function clearCache() {
  return attempt(async () => {
    if (!await confirmAction(t("cache.confirm"), t("cache.help"), t("cache.clear"))) return;
    try { await Promise.all([Library.clearCache(), clearCatalogCache()]); }
    catch { error.set(t("cache.failed")); }
  });
}
export function clearData(reset: boolean) {
  attempt(async () => {
    const help = reset ? t("resetHelp") + " " + t("profiles.reset") : t("clearList");
    if (!await confirmAction(t(reset ? "reset.confirm" : "clear.confirm"), help, t(reset ? "reset.accept" : "clear.accept"))) return;
    await pendingEdit;
    await Library.clear(reset);
    reopen();
  });
}
export function restore() {
  attempt(async () => {
    const [picked] = await Picker.pickFiles({ filters: [{ name: "JSON", extensions: ["json"] }], maxSize: 16 * 1024 * 1024 });
    if (!picked) return;
    if (!picked.file) throw new Error(t("backup.readError"));
    const text = await picked.file.text();
    const count = Library.inspectBackup(text);
    if (!await confirmAction(t("backup.confirmRestore"), t("restoreWarn", { count }), t("backup.restore"))) return;
    await pendingEdit;
    await Library.restore(text);
    reopen();
  });
}
export function download(csv: boolean) {
  attempt(async () => {
    await pendingEdit;
    const text = csv ? index().csv(positions(), csvLabels()) : await Library.backup();
    await saveFile("Xbox-Library", csv ? "csv" : "json", text);
  });
}

export async function saveFile(name: string, ext: string, contents: string | Uint8Array) {
  if (!process.dataDir) throw new Error(t("backup.readError"));
  const path = join(process.dataDir, name + "-" + Date.now() + "." + ext);
  await writeFile(path, contents);
  close();
  if (platform.desktop) {
    status.set(t("saved", { path }));
    await revealPath(path);
  } else {
    await Share.show({ files: [path] });
  }
}
