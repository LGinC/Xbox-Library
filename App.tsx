import { token, computed, Image, keymap, mount, safeArea, Text, View, type InputRef } from "nsh";
import { Button } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { games, ready, page, state } from "./src/core/state";
import { animateAccent, edge } from "./src/ui/accent";
import { Action, Caption, compact, primary, Icon, ink, muted, pad, Sheet, wide } from "./src/ui/controls";
import { Connect, Manual, Welcome } from "./src/pages/Import";
import { busy, close, dialog, error, selected, show, start, status, stopScores, switchPage, undo, unhide } from "./src/store";
import icon from "./assets/icon.png";
import { Library } from "./src/pages/Library";
import { Details } from "./src/pages/Details";
import { Filters, Pick, Settings } from "./src/pages/Panels";
import { Stats } from "./src/pages/Stats";

let search: InputRef | undefined;
function Header() {
  return <View class="flex-row items-center border-b border-divider bg-header"
      style={{ paddingHorizontal: compact() ? 8 : pad(), gap: compact() ? 4 : 12, height: compact() ? 60 : 72 }}>
    {!compact() && <Image src={icon} class="size-8" />}
    {wide() && <Text class="text-xl text-foreground font-bold mr-6">Xbox Library</Text>}
    {(["library", "stats", "dice"] as const).map((name, i) => {
      const active = () => i < 2 && (i ? page() === "stats" : page() !== "stats");
      const label = () => t((["library", "views.stats", "pick.title"] as const)[i]);
      return <Button accessibilityLabel={label()} testID={name} selected={active()} disabled={i === 2 && !games().length}
          class="h-full justify-center hover:bg-muted disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring"
          style={{ flex: compact() ? 1 : undefined, paddingHorizontal: compact() ? 2 : 12 }}
          onPress={() => i === 2 ? show("pick") : switchPage(i ? "stats" : state().libraryView)}>
        <View class="items-center" style={{ flexDirection: compact() ? "column" : "row", gap: compact() ? 3 : 8 }}>
          <Icon name={name} color={active() ? primary : muted} />
          <Text class="font-semibold line-clamp-1" style={{ fontSize: compact() ? 11 : 15, color: active() ? ink : muted }}>{label()}</Text>
        </View>
        {active() && <View class="absolute bottom-0 left-2 right-2 h-[3px]" style={{ backgroundColor: edge }} />}
      </Button>;
    })}
    {!compact() && <View class="flex-1" />}
    {games().length > 0 && <Action icon="plus" label={t("importTitle")} iconOnly={!wide()} disabled={!!busy()} tap={() => show("add")} />}
    <Action icon="settings" label={t("menu.settings")} flat iconOnly={!wide()} tap={() => show("settings")} id="settings" />
  </View>;
}

function Content() {
  const empty = computed(() => games().length === 0);
  const statistics = computed(() => page() === "stats");
  keymap.bind({
    "/": () => { if (!dialog()) search?.focus(); },
    r: () => { if (!dialog() && games().length) show("pick"); },
    s: () => { if (!dialog()) switchPage(page() === "stats" ? state().libraryView : "stats"); },
  }, { when: "notEditing" });
  const titles: Record<string, TranslationKey> = { xbox: "setup.connect", add: "importTitle", settings: "menu.settings", filters: "chooseFilter", details: "app.details", pick: "pick.title" };
  return <View class="flex-1">
    <Header />
    {!statistics() && empty() && <Welcome />}
    <View class={!statistics() && !empty() ? "flex-1" : "hidden"}><Library input={el => search = el} /></View>
    <View class={statistics() && empty() ? "flex-1 justify-center items-center gap-4" : "hidden"}>
      <Caption text={t("noGames")} /><Action label={t("importTitle")} tap={() => switchPage("all")} primary />
    </View>
    <View class={statistics() && !empty() ? "flex-1" : "hidden"}><Stats /></View>
    {(!!status() || !!error() || !!undo()) && <View class="flex-row gap-3 items-center px-6 min-h-12 bg-muted">
      <Text role="status" class="flex-1 text-sm line-clamp-2" style={{ color: error() ? token("destructive") : ink }}>
        {error() || (undo() ? t("library.hiddenToast", { title: undo()!.title }) : status())}
      </Text>
      {undo() && <Action flat label={t("common.undo")} tap={() => unhide(undo()!)} />}
      {busy() === "scores" ? <Action label={t("common.stop")} tap={stopScores} /> :
        <Action iconOnly flat icon="close" label={t("common.close")} tap={() => { error.set(""); status.set(""); undo.set(null); }} />}
    </View>}
    <Sheet open={!!dialog()} title={dialog() ? t(titles[dialog()]) : ""} close={close} width={dialog() === "details" ? 680 : 570}>
      {dialog() === "add" && <Manual />}
      {dialog() === "xbox" && <Connect />}
      {dialog() === "details" && !!selected() && <Details />}
      {dialog() === "pick" && <Pick />}
      {dialog() === "filters" && <Filters />}
      {dialog() === "settings" && <Settings />}
      {!!error() && <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
    </Sheet>
  </View>;
}

function App() {
  animateAccent();
  start();
  return <View class="flex-1 bg-background" style={{
    paddingTop: safeArea().top, paddingBottom: safeArea().bottom,
    paddingLeft: safeArea().left, paddingRight: safeArea().right,
  }}>
    {ready() ? <Content /> : <Text class="text-foreground p-8">{error() || "Xbox Library"}</Text>}
  </View>;
}
mount(App);
