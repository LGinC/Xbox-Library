import { computed, linkedSignal, openUrl, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Search, type StoreSuggestion } from "xbox-native";
import { edit, unsaved } from "../core/edits";
import { byId, index, state } from "../core/state";
import { storeImage } from "../core/urls";
import { catalogRequest } from "../services/products";
import { primaryMarket, regions } from "../services/markets";
import { attempt, busy, details, previewProduct, undo } from "../store";
import { Action, Caption, Choice, Field, Heading, StoreImage } from "../ui/controls";
import { WishButton } from "./Wishlist";

type Props = { online?: boolean; selected?: StoreSuggestion[]; choose?: (game: StoreSuggestion) => void; query?: string };

export function StoreSearch(p: Props) {
  const enabled = computed(() => state().settings.online !== false && p.online !== false);
  const account = computed(() => state().accountId);
  const language = computed(() => state().lang);
  const platform = signal("Xbox");
  const text = linkedSignal(() => { account(); return p.query?.slice(0, 100) ?? ""; });
  const submitted = linkedSignal(() => { account(); language(); enabled(); platform(); primaryMarket(); return ""; });
  const results = computed(async ({ signal }) => {
    const query = submitted();
    if (!query || !enabled()) return;
    const device = platform();
    return catalogRequest(signal, token => Search.games(token, query, device));
  });
  const saving = signal(false);
  const matches = computed(() => {
    const games = results();
    if (!games?.length) return [];
    const links = index().leavingMatches(games.map(game => game.id));
    return games.map((game, i) => {
      const { gameId, base } = links[i];
      const picked = p.selected?.some(item => item.id === game.id);
      return { game, existing: gameId && !base ? byId().get(gameId) : undefined, picked };
    });
  });
  function search() {
    const query = text().trim();
    if (!query || !enabled() || results.loading()) return;
    if (query !== submitted()) submitted.set(query);
    else results.refetch();
  }
  async function add(game: StoreSuggestion) {
    if (busy() || saving() || unsaved() || !enabled()) return;
    if (p.choose) {
      p.choose(game);
      submitted.set("");
      text.set("");
      return;
    }
    saving.set(true);
    try { await edit("add", { products: [game] }, () => undo.set(null)); }
    finally { saving.set(false); }
  }
  return <View class="rounded-lg bg-card p-4 gap-3" testID="store-search">
    <Heading text={t("storeSearch.title") + " · " + primaryMarket()} />
    <Caption text={t("storeSearch.scope")} />
    {!enabled() ? <Caption text={t("leaving.offline")} /> : <>
      <Field id="store-query" label={t("filters.search")} value={text()} max={100}
        edit={value => { text.set(value); if (value.trim() !== submitted()) submitted.set(""); }} submit={search} />
      <View class="flex-row flex-wrap gap-2 items-center">
        <Choice id="store-platform" width={120} label={t("filters.device")} value={platform()}
          options={{ Xbox: "Xbox", PC: "PC" }} change={platform.set} />
        <Action id="store-find" label={t(results.error() ? "details.retry" : "storeSearch.find")} primary
          disabled={!text().trim() || results.loading()} tap={search} />
        <Action id="store-search-web" label={t("storeSearch.continue")} disabled={!text().trim()}
          tap={() => attempt(() => openUrl(`https://www.microsoft.com/${regions().get(primaryMarket())!.locale.toLowerCase()}/store/search?query=${encodeURIComponent(text().trim())}`))} />
      </View>
      {!!submitted() && (results.loading() ? <Caption text={t("storeSearch.loading")} /> : results.error() ?
        <Text role="alert" class="text-sm text-destructive">{t("store.failed")}</Text> : results() && <>
          {!matches().length && <Caption text={t("storeSearch.empty")} />}
          {matches().map(({ game, existing, picked }) => {
            const name = <View class="flex-row items-center gap-3 w-full">
              {!!game.image && <StoreImage src={storeImage(game.image, 112)} class="w-14 h-14 rounded-md" style={{ objectFit: "cover" }} />}
              <View class="flex-1 min-w-0 gap-1">
                <Text class="font-semibold text-foreground">{game.title}</Text>
                <Caption text={game.platform + " · " + game.id} />
              </View>
            </View>;
            return <View class="border-t border-border py-2 gap-2" testID={"store-result-" + game.id}>
              {p.choose ? name : <Button class="w-full focus-visible:ring-2 focus-visible:ring-ring" testID={"store-preview-" + game.id}
                accessibilityLabel={t("app.details") + " · " + game.title} onPress={() => {
                  if (enabled()) previewProduct({ id: game.id, title: game.title, platforms: [game.platform], store: true, suggestion: game });
                }}>{name}</Button>}
              <View class="flex-row flex-wrap items-center gap-2">
                {existing ? <Action label={t("storeSearch.inLibrary")} icon="check" disabled={!!p.choose}
                  tap={() => details(existing)} /> : <Action id={"store-add-" + game.id} icon={picked ? "check" : "plus"}
                    label={t(p.choose ? "storeSearch.select" : "storeSearch.add")} disabled={!!busy() || saving() || unsaved() || picked}
                    tap={() => add(game)} />}
                {!p.choose && <WishButton id={game.id} title={game.title} />}
              </View>
            </View>;
          })}
        </>)}
    </>}
  </View>;
}
