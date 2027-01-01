import { token, computed, Image, keymap, mount, safeArea, Text, View, windowSize, type InputRef } from "nsh";
import { Button, Progress } from "nsh/base";
import { t, type TranslationKey } from "nsh/i18n";
import { hasGames, ready, page, state } from "./src/core/state";
import { animateAccent, edge } from "./src/ui/accent";
import { Action, Caption, primary, Icon, ink, muted, pad, Sheet, wide } from "./src/ui/controls";
import { Connect, Manual, Welcome } from "./src/pages/Import";
import { busy, close, dialog, error, libraryTool, openPlay, openSettingsTool, playTarget, preview, progress, selected, show, status, syncFailure, undo } from "./src/store";
import { connect, start, stopScores } from "./src/services/sync";
import { switchPage, unhide, unsaved, retryEdits } from "./src/core/edits";
import { recover } from "./src/services/backup";
import icon from "./assets/icon.webp";
import { Library } from "./src/pages/Library";
import { Orders } from "./src/pages/Orders";
import { CatalogDetails, Details, GameMenu } from "./src/pages/Details";
import { Filters, Pick, Settings } from "./src/pages/Panels";
import { Stats } from "./src/pages/Stats";
import { Discover } from "./src/pages/Discover";
import { LibraryToolPage, LibraryTools } from "./src/pages/Tools";
import { drops, watchPrices } from "./src/components/Wishlist";
import { UpdateNotice, Updates } from "./src/components/Updates";
import { updates } from "./src/services/updates";
import { Play } from "./src/pages/Play";

let search: InputRef | undefined;
let orderSearch: InputRef | undefined;
const libraryPage = computed(() => page() !== "stats" && page() !== "orders" && page() !== "discover");
function Header() {
  const compact = computed(() => windowSize().width < 760);
  const branded = computed(() => windowSize().width >= 1280);
  return <View class="flex-row items-center border-b border-divider bg-header"
      style={{ paddingHorizontal: compact() ? 8 : pad(), gap: compact() ? 4 : 12, height: compact() ? 60 : 72 }}>
    {!compact() && <Image src={icon} class="size-8" />}
    {branded() && <Text class="text-xl text-foreground font-bold me-6">Xbox Library</Text>}
    {([["library", "library"], ["discover", "discover.title"], ["stats", "views.stats"], ["orders", "views.orders"]] as const).map(([name, key]) => {
      const active = () => name === "library" ? libraryPage() : page() === name;
      const label = () => t(key);
      return <Button accessibilityLabel={label()} testID={name} selected={active()}
          class="h-full shrink justify-center hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          style={{ flex: compact() ? 1 : undefined, paddingHorizontal: compact() ? 2 : branded() ? 12 : 6 }}
          onPress={() => {
            if (name === "library") libraryTool.set("");
            switchPage(name === "library" ? state().libraryView : name);
          }}>
        <View class="items-center" style={{ flexDirection: compact() ? "column" : "row", gap: compact() ? 3 : 8 }}>
          <Icon name={name === "discover" ? "globe" : name} color={active() ? primary : muted} />
          {name === "discover" && drops() > 0 && <View testID="drop-dot" class="absolute top-0 end-0 size-2 bg-primary rounded-full" />}
          <Text class="shrink font-semibold line-clamp-1" style={{ fontSize: compact() ? 11 : 15, color: active() ? ink : muted }}>{label()}</Text>
        </View>
        {active() && <View class="absolute bottom-0 left-2 right-2 h-[3px]" style={{ backgroundColor: edge }} />}
      </Button>;
    })}
    {!compact() && <View class="flex-1" />}
    {hasGames() && <Action icon="plus" label={t("importTitle")} iconOnly={!wide()} disabled={!!busy()} tap={() => show("add")} />}
    <Action icon="pad" label={t("stream.title")} flat iconOnly={!wide()} tap={() => openPlay()} id="play" />
    <Action icon="settings" label={t("menu.settings")} flat iconOnly={!wide()} tap={() => show("settings")} id="settings" />
  </View>;
}

function Content() {
  watchPrices();
  const empty = () => !hasGames();
  const isDetails = () => dialog() === "details" || dialog() === "preview";
  const statistics = computed(() => page() === "stats");
  const showStatus = computed(() => !!(unsaved() || status() || error() || undo()));
  const showProgress = computed(() => progress() != null);
  keymap.bind({
    "/": () => { if (!playTarget() && !dialog() && !libraryTool() && page() !== "discover") (page() === "orders" ? orderSearch : search)?.focus(); },
    r: () => { if (!playTarget() && !dialog() && hasGames()) show("pick"); },
    s: () => { if (!playTarget() && !dialog()) switchPage(page() === "stats" ? state().libraryView : "stats"); },
  }, { when: "notEditing" });
  const titles: Record<string, TranslationKey> = { xbox: "setup.connect", add: "importTitle", settings: "menu.settings", updates: "update.title", filters: "chooseFilter", details: "app.details", preview: "app.details", gameMenu: "library.more", pick: "pick.title", libraryTools: "library.tools" };
  return <>{playTarget() ? <Play target={playTarget()!} close={() => playTarget.set(null)} /> : <View class="flex-1">
    <Header />
    {libraryPage() && empty() && !libraryTool() && <View class="flex-1"><Welcome />
      <View class="items-center pb-4"><Action id="library-tools" label={t("library.tools")} tap={() => show("libraryTools")} /></View>
    </View>}
    <View class={libraryPage() && !empty() && !libraryTool() ? "flex-1" : "hidden"}><Library input={el => search = el} /></View>
    {libraryPage() && !!libraryTool() && <LibraryToolPage />}
    {statistics() && <Stats />}
    {page() === "discover" && <Discover />}
    {page() === "orders" && <Orders input={el => orderSearch = el} />}
    <UpdateNotice />
    {showStatus() && <View class="flex-row gap-3 items-center px-6 min-h-12 bg-muted">
      <View class="flex-1 gap-1.5 py-2">
        <Text role="status" class="text-sm line-clamp-2" style={{ color: unsaved() || error() ? token("destructive") : ink }}>
          {unsaved() ? t("storage.unsaved") : error() || (undo() && !showProgress() ? t("library.hiddenToast", { title: undo()!.title }) : status())}
        </Text>
        {!!error() && !!syncFailure() && <Caption text={syncFailure()} />}
        {showProgress() && <Progress testID="sync-progress" value={progress()! * 100} accessibilityLabel={status()}
          trackClass="h-1.5 rounded bg-track overflow-hidden" indicatorClass="h-full rounded" indicatorStyle={{ backgroundColor: edge }} />}
      </View>
      {unsaved() && <Action id="retry-save" label={t("details.retry")} tap={retryEdits} />}
      {!!error() && !!syncFailure() && state().settings.online && <Action id="check-xbox" iconOnly icon="shield" label={t("discover.health")} tap={() => openSettingsTool("health")} />}
      {!!error() && !!syncFailure() && <Action id="retry-sync" label={t("details.retry")} disabled={!!busy()} tap={connect} />}
      {undo() && !showProgress() && <Action flat label={t("common.undo")} tap={() => unhide(undo()!)} />}
      {busy() === "scores" ? <Action label={t("common.stop")} tap={stopScores} /> :
        !showProgress() && !unsaved() && <Action iconOnly flat icon="close" label={t("common.close")} tap={() => { error.set(""); status.set(""); undo.set(null); }} />}
    </View>}
    <Sheet open={!!dialog()} title={dialog() ? t(titles[dialog()]) : ""} close={close}
        width={isDetails() ? 680 : 570} fade={isDetails()} scroll={dialog() !== "filters"}>
      {dialog() === "add" && <Manual />}
      {dialog() === "xbox" && <Connect />}
      {dialog() === "details" && !!selected() && <Details />}
      {dialog() === "preview" && preview() && <CatalogDetails game={preview()!} />}
      {dialog() === "gameMenu" && !!selected() && <GameMenu />}
      {dialog() === "pick" && <Pick />}
      {dialog() === "filters" && <Filters />}
      {dialog() === "settings" && <Settings />}
      {dialog() === "libraryTools" && <LibraryTools />}
      {dialog() === "updates" && <Updates />}
      {unsaved() ? <View class="gap-2 items-start">
        <Text role="alert" class="text-sm text-destructive">{t("storage.unsaved")}</Text>
        <Action id="retry-save-dialog" label={t("details.retry")} tap={retryEdits} />
      </View> : !!error() && <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
    </Sheet>
  </View>}</>;
}

function Startup() {
  return <View class="flex-1 justify-center self-center w-full p-5 gap-4" style={{ maxWidth: 580 }}>
    <Text role="header" class="text-foreground text-xl font-bold">Xbox Library</Text>
    {!!error() && <>
      <Text role="alert" class="text-destructive">{error()}</Text>
      <Caption text={t("storage.recovery")} />
      <View class="flex-row flex-wrap gap-2">
        <Action id="retry-open" label={t("details.retry")} primary disabled={!!busy()} tap={start} />
        <Action id="recover-backup" label={t("restore")} disabled={!!busy()} tap={() => recover(true)} />
        <Action id="rebuild" label={t("storage.rebuild")} danger disabled={!!busy()} tap={() => recover(false)} />
      </View>
    </>}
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
    {ready() ? <Content /> : <Startup />}
  </View>;
}
mount(App);
