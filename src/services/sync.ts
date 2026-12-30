import { t, type TranslationKey } from "nsh/i18n";
import { Library, Xbox, Scores, type SyncProgress } from "xbox-native";
import { state, subscribe, type Game } from "../core/state";
import { flushEdits, preference } from "../core/edits";
import { dateS } from "../core/i18n.js";
import { attempt, busy, close, deviceCode, dialog, error, fail, progress, sessionEpoch, show, status, syncFailure } from "../store";
import { progressLabel, resultLabel, syncLabel } from "./labels";
import { watchOrderPrices } from "./exchange";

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
  error.set("");
  try {
    await subscribe();
    watchOrderPrices(fail);
    if (await Library.initialSync()) return connect();
    translateGames();
    updateScores(false);
  } catch (e) {
    // An invalid local store isn't an invalid user-selected backup.
    fail((e instanceof Error ? e.message : e) === "backup.invalid" ? "storage.failed" : e);
  }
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
  if (!await flushEdits() || restarting || busy() === "profile" || busy() === "devices") return;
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
      sessionEpoch.set(sessionEpoch() + 1);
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
    sessionEpoch.set(sessionEpoch() + 1);
    close();
    status.set(t("auth.signedOut"));
  });
}
