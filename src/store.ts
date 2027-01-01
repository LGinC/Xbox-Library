import { availableLocales, t, type TranslationKey } from "nsh/i18n";
import { computed, linkedSignal, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Library, Xbox, type StoreSuggestion } from "xbox-native";
import { state, type Game } from "./core/state";

export type PreviewGame = { id: string; title: string; platforms: string[]; store?: boolean; suggestion?: StoreSuggestion };
export const languages = Object.fromEntries(availableLocales().map(tag => [tag, t("language.name", { locale: tag })]));
export const dialog = signal("");
export const sessionEpoch = signal(0);
export const discoverySection = signal("search");
export const discoveryPassTab = signal("catalog");
const toolAccount = computed(() => state()?.accountId);
export const libraryTool = linkedSignal(() => { toolAccount(); sessionEpoch(); return ""; });
export const settingsTool = linkedSignal(() => { toolAccount(); sessionEpoch(); return ""; });
export type PlayTarget = { mode: "cloud" | "console"; productId?: string };
const playOnline = computed(() => state()?.settings.online !== false);
export const playTarget = linkedSignal<PlayTarget | null>(() => {
  toolAccount(); sessionEpoch(); playOnline();
  return null;
});
export const selected = signal("");
export const preview = signal<PreviewGame | null>(null);
export const fixing = signal(false);
export const lengthDraft = signal<Record<string, string> | null>(null);
export const busy = signal<"" | "scores" | "xbox" | "profile" | "devices">("");
export const status = signal("");
export const progress = signal<number | null>(null);
export const syncFailure = signal("");
export const error = signal("");
export const undo = signal<{ id: string; title: string } | null>(null);
export const deviceCode = signal("");

export function fail(e: unknown) {
  const reason = e instanceof Error ? e.message : String(e);
  if (reason === "auth.cancelled") return;
  if (reason === "backup.tooLarge") { error.set(t("backup.tooLarge", { limit: Library.transferLimit() / 1048576 })); return; }
  const key = /^(auth\.[a-zA-Z]+|backup\.invalid|account\.mismatch|devices\.mismatch|sync\.(empty|stopped|incomplete)|storage\.failed|invalidLength|duplicate|match\.invalidUrl|wish\.full)$/.test(reason);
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
  settingsTool.set("");
}
export function show(name: string) {
  error.set("");
  dialog.set(name);
}
export function openSettingsTool(name: "community" | "history" | "health") {
  settingsTool.set(name);
  show("settings");
}
export function openPlay(mode: PlayTarget["mode"] = "cloud", productId?: string) {
  close();
  playTarget.set({ mode, productId: productId && /^[A-Z0-9]{12}$/.test(productId) ? productId : undefined });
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

export async function confirmAction(title: string, description: string, label: string) {
  const result = await AlertDialog.show({ title, description, closeOnEscape: true, actions: [
    { id: "cancel", label: t("common.cancel"), role: "cancel" },
    { id: "ok", label, role: "destructive" },
  ] });
  return result.action === "ok";
}
