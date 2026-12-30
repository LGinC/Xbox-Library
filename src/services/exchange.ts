import { computed, effect } from "nsh";
import { Library } from "xbox-native";
import { ordersRevision, ready, state } from "../core/state";
import { localCurrency } from "../ui/currency";

const enabled = computed(() => ready() && state().settings.online && state().orderCount > 0);
const refresh = computed(async () => {
  const revision = ordersRevision();
  if (!revision || !enabled()) return true;
  return Library.refreshOrderPrices(revision, localCurrency());
});
export const ratesLoading = () => refresh.loading();
export const ratesFailed = computed(() => refresh() === false);
export const retryRates = () => refresh.refetch();

export function watchOrderPrices(onError: (error: unknown) => void) {
  effect(() => {
    refresh();
    const error = refresh.error();
    if (error) queueMicrotask(() => onError(error));
  });
}
