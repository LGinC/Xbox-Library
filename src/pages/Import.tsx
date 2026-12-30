import { computed, Image, linkedSignal, openUrl, Scroll, signal, Text, View } from "nsh";
import type { StoreSuggestion } from "xbox-native";
import { StoreSearch } from "../components/StoreSearch";
import { state, hasGames, query } from "../core/state";
import { t } from "nsh/i18n";
import { SIGN_IN } from "../core/urls";
import { attempt, busy, deviceCode, confirmAction, close, undo } from "../store";
import { connect, updateScores } from "../services/sync";
import { restore } from "../services/backup";
import { edit } from "../core/edits";
import { Action, Caption, compact, Field, primary, Heading, Icon, pad, Toggle, wide } from "../ui/controls";
import lookout from "../../assets/lookout.webp";

function add(text: string, append: boolean, online: boolean, products: StoreSuggestion[]) {
  if (busy()) return;
  attempt(async () => {
    if (!append && !(await confirmAction(t("overwrite"), t("clearList"), t("setup.load")))) return;
    await edit("add", { text, append, online, products }, () => {
      close();
      query.set("");
      undo.set(null);
      updateScores(false);
    });
  });
}
export function Manual() {
  const titles = signal("");
  const append = signal(true);
  const online = signal(state().settings.online);
  const account = computed(() => state().accountId);
  const selected = linkedSignal(() => { account(); return [] as StoreSuggestion[]; });
  return <View class="gap-4">
    <StoreSearch online={online()} selected={selected()} choose={game => selected.set([...selected(), game])} />
    {selected().map(game => <View class="flex-row items-center gap-2" testID={"store-selected-" + game.id}>
      <View class="flex-1 gap-1">
        <Text class="text-foreground font-semibold">{game.title}</Text>
        <Caption text={game.platform + " · " + game.id} />
      </View>
      <Action icon="close" iconOnly label={t("lists.delete") + " · " + game.title}
        tap={() => selected.set(selected().filter(item => item.id !== game.id))} />
    </View>)}
    <Caption text={t("offline")} />
    <Field id="titles" label={t("setup.manualTitle")} hint={"Forza Horizon 5\nHalo Infinite\nHades"} value={titles()} edit={titles.set} lines={136} />
    {hasGames() && <Toggle label={t("setup.append")} checked={append()} tap={() => append.set(!append())} />}
    <View class={compact() ? "gap-3" : "flex-row flex-wrap gap-3 items-center justify-between"}>
      <Toggle label={t("source")} checked={online()} tap={() => online.set(!online())} />
      <Action label={t("importTitle")} icon="plus" primary disabled={(!titles().trim() && !selected().length) || !!busy()} id="submit"
        tap={() => add(titles(), append(), online(), selected())} />
    </View>
  </View>;
}

export function Connect() {
  return <View class="gap-4">
    <Caption text={t("accountHelp")} />
    <View class="rounded-xl bg-muted items-center py-5">
      <Text role="status" testID="device-code" class="text-foreground font-bold" style={{ fontSize: 32, writingDirection: "ltr" }}>{deviceCode()}</Text>
    </View>
    <Action id="open-microsoft" primary label="microsoft.com/link" tap={() => attempt(() => openUrl(SIGN_IN))} />
    <Caption text={t("auth.waiting")} />
  </View>;
}

export function Welcome() {
  return <Scroll class="flex-1" contentStyle={{ paddingHorizontal: pad(), paddingTop: compact() ? 16 : 30, paddingBottom: 32 }}>
    <View class="w-full self-center" style={{ maxWidth: 1260, gap: compact() ? 20 : 32 }}>
      <View class="rounded-xl overflow-hidden bg-banner justify-center" style={{ height: compact() ? undefined : wide() ? 264 : 206 }}>
        <Image src={lookout} class={compact() ? "w-full h-28" : "absolute inset-0 w-full h-full rtl:-scale-x-100"}
          style={{ objectFit: "cover", objectPosition: compact() ? "76% 50%" : "38% 50%" }} />
        <View class="items-start gap-3" style={{ paddingHorizontal: compact() ? 16 : wide() ? 38 : 22, paddingVertical: compact() ? 16 : 0, maxWidth: compact() ? "100%" : "44%" }}>
          <Text role="header" class="font-bold text-foreground" style={{ fontSize: wide() ? 34 : 24 }}>{t("welcome")}</Text>
          <Text class="text-secondary-foreground" style={{ fontSize: wide() ? 16 : 14 }}>{t("intro")}</Text>
          <View class="flex-row flex-wrap gap-3 mt-3">
            <Action icon="pad" label={t("setup.connect")} primary tap={connect} />
            {wide() && <Action icon="restore" label={t("restore")} tap={restore} />}
          </View>
        </View>
      </View>
      <View class="gap-3">
        <View class="flex-row items-center gap-3">
          <Icon name="list" size={21} color={primary} />
          <Heading text={t("manual")} />
          <View class="flex-1" />
          {!wide() && <Action icon="restore" label={t("restore")} tap={restore} />}
        </View>
        <Manual />
      </View>
      <View class="flex-row gap-2 items-center pt-5 border-t border-divider">
        <Icon name="shield" size={16} />
        <Caption text={t("local")} />
      </View>
    </View>
  </Scroll>;
}
