import { Picker, platform } from "nsh";
import { t } from "nsh/i18n";
import { Share } from "nsh-extra";
import { AlertDialog } from "nsh/base";
import { revealPath } from "nsh/desktop";
import { writeFile } from "fs/promises";
import process from "process";
import { join } from "path";
import { Library } from "xbox-native";
import { index, positions, query } from "../core/state";
import { flushEdits } from "../core/edits";
import { attempt, busy, close, confirmAction, error, fail, sessionEpoch, status, undo } from "../store";
import { csvLabels } from "./labels";
import { calendarDay } from "./pass-value";
import { start } from "./sync";

async function pickJson() {
  const [picked] = await Picker.pickFiles({ filters: [{ name: "JSON", extensions: ["json"] }], maxSize: Library.transferLimit() });
  if (!picked) return;
  if (picked.status === "tooLarge") throw new Error("backup.tooLarge");
  if (!picked.file) throw new Error(t("backup.readError"));
  return picked.file.text();
}

function reopen() {
  sessionEpoch.set(sessionEpoch() + 1);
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
      if (!await flushEdits()) return;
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
    if (!await flushEdits()) return;
    if (send) return saveFile("Xbox-Personal", "json", await Library.personalData());
    const text = await pickJson();
    if (text == null) return;
    const { count, conflicts } = await Library.mergePersonal(text, "preview");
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
    if (!await flushEdits()) return;
    await Library.mergePersonal(text, result.action);
    close();
    status.set(t("devices.done"));
  }).finally(() => busy.set(""));
}
export function clearCache() {
  return attempt(async () => {
    if (!await confirmAction(t("cache.confirm"), t("cache.help"), t("cache.clear"))) return;
    try { await Library.clearCache(); }
    catch { error.set(t("cache.failed")); }
  });
}

export function clearData(reset: boolean) {
  return attempt(async () => {
    const help = reset ? t("resetHelp") + " " + t("profiles.reset") : t("clearList");
    if (!await confirmAction(t(reset ? "reset.confirm" : "clear.confirm"), help, t(reset ? "reset.accept" : "clear.accept"))) return;
    await replaceLibrary(() => Library.clear(reset));
  });
}

async function replaceLibrary(replace: () => Promise<void>) {
  if (busy()) return;
  busy.set("profile");
  try {
    if (!await flushEdits()) return;
    await replace();
    reopen();
  } finally { busy.set(""); }
}

async function confirmedBackup(recovering: boolean) {
  const text = await pickJson();
  if (text == null) return;
  const count = await Library.inspectBackup(text);
  const description = t("restoreWarn", { count }) + (recovering ? " " + t("storage.recovery") : "");
  if (await confirmAction(t("backup.confirmRestore"), description, t("backup.restore"))) return text;
}

export function restore() {
  return attempt(async () => {
    const text = await confirmedBackup(false);
    if (text != null) await replaceLibrary(() => Library.restore(text));
  });
}

export async function recover(fromBackup: boolean) {
  if (busy()) return;
  busy.set("profile");
  try {
    const text = fromBackup ? await confirmedBackup(true) : null;
    if (text === undefined || (!fromBackup && !await confirmAction(t("storage.rebuild"), t("storage.recovery"), t("storage.rebuild")))) return;
    await Library.recover(text);
    await start();
  } catch (e) { fail(e); }
  finally { busy.set(""); }
}

export function download(csv: boolean) {
  attempt(async () => {
    if (!await flushEdits()) return;
    const text = csv ? index().csv(positions(), csvLabels(), calendarDay) : await Library.backup();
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
