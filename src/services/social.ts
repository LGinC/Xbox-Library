import { computed, effect, linkedSignal, locale, untracked, wakeCount } from "nsh";
import { Social, Xbox } from "xbox-native";
import { ready, state } from "../core/state";
import { busy, sessionEpoch } from "../store";

export const online = computed(() => ready() && state().settings.online !== false);
export const switching = computed(() => busy() === "xbox" || busy() === "profile");
const accountId = computed(() => online() && !switching() ? state().accountId : undefined);
const login = computed(async () => {
  const account = accountId();
  if (!account) return;
  const user = { account, epoch: sessionEpoch(), lang: locale() };
  if (await Xbox.signedIn()) return user;
});
export const checking = () => login.loading();
// Resources retain their previous value during a refresh and after an error.
export const session = computed(() => login.state() === "ready" ? login() : undefined);

type Session = { account: string; epoch: number; lang: string };
export function forSession<T>(user: Session, request: Promise<T>) {
  return request.catch((e: unknown) => {
    if (user === session() && (e instanceof Error ? e.message : e) === "auth.expired") login.mutate(undefined);
    throw e;
  });
}

// Home and Discover share one card. No polling or disk cache, including on failure.
const viewed = linkedSignal<Session | undefined>(() => { session(); return undefined; });
let checked = 0;
export const card = computed(async () => {
  const user = session();
  if (!user || user !== viewed()) return;
  checked = Date.now();
  return forSession(user, Social.card(user.account, user.lang));
});
export const profile = computed(() => session() && card.state() === "ready" ? card() : undefined);

export function watchCard() {
  effect(() => {
    const user = session();
    if (!user) return;
    wakeCount();
    untracked(() => {
      if (viewed() !== user) viewed.set(user);
      else if (!card.loading() && Date.now() - checked > 120_000) card.refetch();
    });
  });
}
