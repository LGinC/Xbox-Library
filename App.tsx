import { token, computed, Image, keymap, mount, safeArea, Text, View, windowSize, type InputRef } from "nsh";
import { Button, Progress } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { hasGames, ready, page, state } from "./src/core/state";
import { animateAccent, edge } from "./src/ui/accent";
import { Action, Caption, primary, Icon, ink, muted, pad, Sheet, wide } from "./src/ui/controls";
import { Connect, Manual, Welcome } from "./src/pages/Import";
import { busy, close, connect, dialog, error, progress, selected, show, start, status, stopScores, switchPage, syncFailure, undo, unhide, upcoming } from "./src/store";
import icon from "./assets/icon.webp";
import { Library } from "./src/pages/Library";
import { Orders } from "./src/pages/Orders";
import { Details, GameMenu, UpcomingDetails } from "./src/pages/Details";
import { Filters, Pick, Settings } from "./src/pages/Panels";
import { Stats } from "./src/pages/Stats";
import { UpdateNotice, Updates } from "./src/components/Updates";
import { updates } from "./src/services/updates";

let search: InputRef | undefined;
let orderSearch: InputRef | undefined;
const libraryPage = computed(() => page() !== "stats" && page() !== "orders");
function Header() {
  const compact = computed(() => windowSize().width < 760);
  const branded = computed(() => windowSize().width >= 1160);
  return <View class="flex-row items-center border-b border-divider bg-header"
      style={{ paddingHorizontal: compact() ? 8 : pad(), gap: compact() ? 4 : 12, height: compact() ? 60 : 72 }}>
    {!compact() && <Image src={icon} class="size-8" />}
    {branded() && <Text class="text-xl text-foreground font-bold me-6">Xbox Library</Text>}
    {([["library", "library"], ["stats", "views.stats"], ["orders", "views.orders"], ["dice", "pick.title"]] as const).map(([name, key]) => {
      const active = () => name === "library" ? libraryPage() : page() === name;
      const label = () => t(key);
      return <Button accessibilityLabel={label()} testID={name} selected={active()} disabled={name === "dice" && !hasGames()}
          class="h-full shrink justify-center hover:bg-muted disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring"
          style={{ flex: compact() ? 1 : undefined, paddingHorizontal: compact() ? 2 : branded() ? 12 : 6 }}
          onPress={() => name === "dice" ? show("pick") : switchPage(name === "library" ? state().libraryView : name)}>
        <View class="items-center" style={{ flexDirection: compact() ? "column" : "row", gap: compact() ? 3 : 8 }}>
          <Icon name={name} color={active() ? primary : muted} />
          <Text class="shrink font-semibold line-clamp-1" style={{ fontSize: compact() ? 11 : 15, color: active() ? ink : muted }}>{label()}</Text>
        </View>
        {active() && <View class="absolute bottom-0 left-2 right-2 h-[3px]" style={{ backgroundColor: edge }} />}
      </Button>;
    })}
    {!compact() && <View class="flex-1" />}
    {hasGames() && <Action icon="plus" label={t("importTitle")} iconOnly={!wide()} disabled={!!busy()} tap={() => show("add")} />}
    <Action icon="settings" label={t("menu.settings")} flat iconOnly={!wide()} tap={() => show("settings")} id="settings" />
  </View>;
}

function Content() {
  const empty = () => !hasGames();
  const isDetails = () => dialog() === "details" || dialog() === "upcoming";
  const statistics = computed(() => page() === "stats");
  const showStatus = computed(() => !!(status() || error() || undo()));
  const showProgress = computed(() => progress() != null);
  keymap.bind({
    "/": () => { if (!dialog()) (page() === "orders" ? orderSearch : search)?.focus(); },
    r: () => { if (!dialog() && hasGames()) show("pick"); },
    s: () => { if (!dialog()) switchPage(page() === "stats" ? state().libraryView : "stats"); },
  }, { when: "notEditing" });
  const titles: Record<string, TranslationKey> = { xbox: "setup.connect", add: "importTitle", settings: "menu.settings", updates: "update.title", filters: "chooseFilter", details: "app.details", upcoming: "app.details", gameMenu: "library.more", pick: "pick.title" };
  return <View class="flex-1">
    <Header />
    {libraryPage() && empty() && <Welcome />}
    <View class={libraryPage() && !empty() ? "flex-1" : "hidden"}><Library input={el => search = el} /></View>
    <View class={statistics() && empty() ? "flex-1 justify-center items-center gap-4" : "hidden"}>
      <Caption text={t("noGames")} /><Action label={t("importTitle")} tap={() => switchPage("all")} primary />
    </View>
    {statistics() && !empty() && <Stats />}
    {page() === "orders" && <Orders input={el => orderSearch = el} />}
    <UpdateNotice />
    {showStatus() && <View class="flex-row gap-3 items-center px-6 min-h-12 bg-muted">
      <View class="flex-1 gap-1.5 py-2">
        <Text role="status" class="text-sm line-clamp-2" style={{ color: error() ? token("destructive") : ink }}>
          {error() || (undo() && !showProgress() ? t("library.hiddenToast", { title: undo()!.title }) : status())}
        </Text>
        {!!error() && !!syncFailure() && <Caption text={syncFailure()} />}
        {showProgress() && <Progress testID="sync-progress" value={progress()! * 100} accessibilityLabel={status()}
          trackClass="h-1.5 rounded bg-track overflow-hidden" indicatorClass="h-full rounded" indicatorStyle={{ backgroundColor: edge }} />}
      </View>
      {!!error() && !!syncFailure() && <Action id="retry-sync" label={t("details.retry")} disabled={!!busy()} tap={connect} />}
      {undo() && !showProgress() && <Action flat label={t("common.undo")} tap={() => unhide(undo()!)} />}
      {busy() === "scores" ? <Action label={t("common.stop")} tap={stopScores} /> :
        !showProgress() && <Action iconOnly flat icon="close" label={t("common.close")} tap={() => { error.set(""); status.set(""); undo.set(null); }} />}
    </View>}
    <Sheet open={!!dialog()} title={dialog() ? t(titles[dialog()]) : ""} close={close}
        width={isDetails() ? 680 : 570} fade={isDetails()} scroll={dialog() !== "filters"}>
      {dialog() === "add" && <Manual />}
      {dialog() === "xbox" && <Connect />}
      {dialog() === "details" && !!selected() && <Details />}
      {dialog() === "upcoming" && upcoming() && <UpcomingDetails game={upcoming()!} />}
      {dialog() === "gameMenu" && !!selected() && <GameMenu />}
      {dialog() === "pick" && <Pick />}
      {dialog() === "filters" && <Filters />}
      {dialog() === "settings" && <Settings />}
      {dialog() === "updates" && <Updates />}
      {!!error() && <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
    </Sheet>
  </View>;
}

function App() {
  animateAccent();
  start();
  updates.start().catch(() => updates.stage.set("failed"));
  return <View class="flex-1 bg-background" style={{
    paddingTop: safeArea().top, paddingBottom: safeArea().bottom,
    paddingLeft: safeArea().left, paddingRight: safeArea().right,
  }}>
    {ready() ? <Content /> : <Text class="text-foreground p-8">{error() || "Xbox Library"}</Text>}
  </View>;
}
mount(App);
