import { availableLocales, t, type TranslationKey } from "nsh/i18n";
import { Picker, platform, signal } from "nsh";
import { Share } from "nsh-extra";
import { AlertDialog } from "nsh/base";
import { revealPath } from "nsh/desktop";
import { writeFile } from "fs/promises";
import process from "process";
import { join } from "path";
import { Library, Xbox, Scores } from "xbox-native";
import { index, positions, query, subscribe, type Game } from "./core/state";
import { csvLabels, progressLabel, resultLabel, syncLabel } from "./services/labels";

export const languages = Object.fromEntries(availableLocales().map(tag => [tag, t("language.name", { locale: tag })]));
export const dialog = signal("");
export const selected = signal("");
export const lengthDraft = signal<Record<string, string> | null>(null);
export const busy = signal("");
export const status = signal("");
export const error = signal("");
export const undo = signal<{ id: string; title: string } | null>(null);
export const loginUrl = signal("");

function fail(e: unknown) {
  const reason = e instanceof Error ? e.message : String(e);
  if (reason === "auth.cancelled") return;
  const key = /^(auth\.[a-zA-Z]+|backup\.invalid|account\.mismatch|sync\.(empty|stopped)|quota|invalidLength|duplicate|match\.invalidUrl)$/.test(reason);
  error.set(key ? t(reason as TranslationKey) : reason);
}
export async function attempt(fn: () => Promise<unknown>) {
  error.set("");
  try { await fn(); } catch (e) { fail(e); }
}
export function close() {
  if (dialog() === "xbox") {
    loginUrl.set("");
    Xbox.cancel().catch(fail);
  }
  dialog.set("");
  selected.set("");
  lengthDraft.set(null);
}
export function show(name: string) {
  error.set("");
  dialog.set(name);
}
export function details(g: Game) {
  lengthDraft.set(null);
  selected.set(g.id);
  show("details");
}

export function preference(key: string, value: unknown, done?: () => void) {
  return attempt(async () => {
    await Library.preference(key, value);
    done?.();
  });
}
export const switchPage = (view: string) => preference("view", view);
export const resetFilters = () => preference("filters", {}, () => query.set(""));
export const setLanguage = (lang: string) => preference("lang", lang, () => translateGames());

async function translateGames(force = false, notice = "") {
  try {
    const warning = await Xbox.localize(force);
    if (warning) status.set(notice + t(warning as TranslationKey));
  } catch (e) { fail(e); }
}
export async function start() {
  try {
    await subscribe();
    translateGames();
    updateScores(false);
  } catch (e) { fail(e); }
}

export function updateScores(all = true, game?: Game, notice = "") {
  if (busy()) return;
  busy.set("scores");
  return attempt(async () => {
    try {
      const result = await Scores.refresh(all, game?.id ?? null, progress => {
        status.set(notice + progressLabel(progress));
      });
      if (result) {
        status.set(notice + resultLabel(result));
      }
    } finally { busy.set(""); }
  });
}
export const stopScores = () => Scores.stop().catch(fail);

export function connect() {
  if (busy()) return;
  close();
  busy.set("xbox");
  status.set(t("authorizing"));
  return attempt(async () => {
    let notice = "";
    try {
      const result = await Xbox.connect(url => {
        loginUrl.set(url);
        if (url) show("xbox");
        else {
          if (dialog() === "xbox") dialog.set("");
          status.set(t("sync.played"));
        }
      });
      const label = syncLabel(result);
      if (!result.purchases) notice = label + " ";
      status.set(label);
      translateGames(true, notice);
    } catch (e) {
      status.set("");
      throw e;
    } finally {
      if (dialog() === "xbox") dialog.set("");
      loginUrl.set("");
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

export async function captureSession(data: string) {
  if (await Xbox.submit(data)) loginUrl.set("");
}

export function loginFailed(code?: string) {
  if (!loginUrl()) return;
  close();
  error.set(t(code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" ? "auth.start" : "auth.offline"));
}
async function confirmAction(title: string, description: string, label: string) {
  const result = await AlertDialog.show({ title, description, closeOnEscape: true, actions: [
    { id: "cancel", label: t("common.cancel"), role: "cancel" },
    { id: "ok", label, role: "destructive" },
  ] });
  return result.action === "ok";
}
export function edit(action: string, args: Record<string, unknown>, done?: () => void) {
  return attempt(async () => {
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
export function clearData(reset: boolean) {
  attempt(async () => {
    if (!await confirmAction(t(reset ? "reset.confirm" : "clear.confirm"), t(reset ? "resetHelp" : "clearList"), t(reset ? "reset.accept" : "clear.accept"))) return;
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
    await Library.restore(text);
    reopen();
  });
}
export function download(csv: boolean) {
  attempt(async () => {
    const text = csv ? index().csv(positions(), csvLabels()) : await Library.backup();
    if (!process.dataDir) throw new Error(t("backup.readError"));
    const path = join(process.dataDir, "Xbox-Library-" + Date.now() + (csv ? ".csv" : ".json"));
    await writeFile(path, text);
    close();
    if (platform.desktop) {
      status.set(t("saved", { path }));
      await revealPath(path);
    } else {
      await Share.show({ files: [path] });
    }
  });
}
