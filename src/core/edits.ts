import { signal } from "nsh";
import { Library, type StoreSuggestion } from "xbox-native";
import { query, type Game, type PlayStatus, type PriceGoal, type View } from "./state";
import { close, discoveryPassTab, discoverySection, error, fail, syncFailure, undo } from "../store";

export type Preferences = View["settings"] & Pick<View, "lang" | "layout" | "view" | "sort" | "filters" | "lists" | "home" | "statsScope" | "pickScope" | "pickMood"> & {
  backlogList: View["statsList"]; applyList: string;
};
type Edits = {
  wish: { id: string; title: string; add: boolean } | { id: string; market: string; goal: PriceGoal } |
    { id: string; archived: boolean } | { id: string; market: string; dismissPass: true };
  wishList: { name: string; create: boolean } | { name: string; id: string; member: boolean } |
    { name: string; market: string; budget: number | null };
  add: { text: string; append: boolean; online: boolean; products?: StoreSuggestion[] } | { products: [StoreSuggestion] };
  hide: { id: string }; unhide: { id?: string };
  toggle: { id: string; key: "played" | "unplayed" | "later" };
  rate: { id: string; rating: number }; note: { id: string; note: string };
  status: { id: string; status: PlayStatus | "" }; tags: { id: string; tags: string[] };
  match: { id: string; input?: string }; lengths: { id: string; values?: Record<string, string> };
};

type Write = { save: () => Promise<void>; done?: () => void };
// The native mutex does not guarantee input order. Stop on a failed commit: a later
// toggle must not overtake it, and a backup must not silently omit the failed write.
const queue: Write[] = [];
export const unsaved = signal(false);
let pending: Promise<void> | undefined;

async function drain() {
  while (queue.length) {
    const { save, done } = queue[0];
    error.set("");
    syncFailure.set("");
    try { await save(); }
    catch (e) {
      fail(e);
      if ((e instanceof Error ? e.message : String(e)) === "storage.failed") {
        unsaved.set(true);
        break;
      }
      // Rejected input has to be corrected, not replayed.
      queue.shift();
      continue;
    }
    queue.shift();
    try { done?.(); } catch (e) { fail(e); }
  }
  pending = undefined;
  if (!queue.length) unsaved.set(false);
}

export function retryEdits() {
  return pending ??= Promise.resolve().then(drain);
}

function enqueue(save: Write["save"], done?: Write["done"]) {
  queue.push({ save, done });
  return unsaved() ? Promise.resolve() : retryEdits();
}

export async function flushEdits() {
  while (pending) await pending;
  return !unsaved();
}

export function preference<K extends keyof Preferences>(key: K, value: Preferences[K], done?: () => void) {
  return enqueue(() => Library.preference(key, value), done);
}
export const switchPage = (view: string) => preference("view", view);
export function openDiscovery(section: "search" | "pass" | "store" | "wishlist", passTab?: "catalog" | "arrivals" | "leaving") {
  discoverySection.set(section);
  if (passTab) discoveryPassTab.set(passTab);
  return preference("view", "discover", close);
}
export const resetFilters = () => preference("filters", {}, () => query.set(""));

export function edit<K extends keyof Edits>(action: K, args: Edits[K], done?: () => void) {
  return enqueue(() => Library.edit(action, args), done);
}
export const toggle = (g: Game, key: Edits["toggle"]["key"]) => edit("toggle", { id: g.id, key });
export function hide({ id, title }: Game) {
  edit("hide", { id }, () => {
    close();
    undo.set({ id, title });
  });
}
export const unhide = (one?: { id: string }) => edit("unhide", one ? { id: one.id } : {}, () => undo.set(null));
