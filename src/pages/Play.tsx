import { cleanup, computed, openUrl, platform, Scroll, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { currentWindow, revealPath, type WindowMode } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Share } from "nsh-extra";
import { Streaming } from "xbox-native";
import { preference, retryEdits, unsaved } from "../core/edits";
import { state } from "../core/state";
import { confirmAction, error, type PlayTarget } from "../store";
import { enhancedStreamUrl, sortedStreamRegions, streamMessage, streamPage, streamScript, streamUrl, validStreamRegion, type StreamRegion } from "../services/streaming";
import { betterXcloudScript, enhancementMessage, screenshotFailureMessage, type EnhancementState } from "../services/better-xcloud";
import betterXcloudAsset from "../assets/better-xcloud.user.js?url";
import { createStreamProbe, createStreamSampler } from "../services/streaming-probe";
import { createNativeStreamBridge } from "../services/streaming-native";
import { Action, Caption, Choice, compact, Heading, Icon, primary } from "../ui/controls";

function regionName(region: string) {
  return region.toUpperCase() === "JAPANEAST" ? t("stream.japan") :
    region.toUpperCase() === "KOREACENTRAL" ? t("stream.korea") : region;
}

function regionOptions(regions: StreamRegion[]) {
  return { auto: t("stream.auto"), ...Object.fromEntries(sortedStreamRegions(regions).map(region => [region.name.toUpperCase(),
    regionName(region.name) + " · " + (region.latency === undefined ? t("stream.measuring") :
      region.latency === null ? t("stream.unreachable") : Math.round(region.latency) + " ms")])) };
}

function Stream(p: { mode: PlayTarget["mode"]; productId?: string; region: string; finish: () => void;
    regions: StreamRegion[]; updateRegions: (regions: StreamRegion[]) => void; chooseRegion: (region: string) => void }) {
  const win = currentWindow();
  const fullscreen = signal(win.state()?.mode === "fullScreen");
  let restoreMode: WindowMode | undefined;
  const url = streamUrl(p.mode, p.productId);
  const initialUrl = enhancedStreamUrl(p.mode === "cloud" ? p.productId : undefined);
  const viewUrl = signal(initialUrl);
  const script = signal("");
  const mounted = signal(false);
  const enhancement = signal<EnhancementState | undefined>(undefined);
  const download = signal("");
  const downloadFailed = signal(false);
  const loading = signal(true);
  const slow = signal(false);
  const failure = signal<"" | "failed" | "blocked" | "unavailable">("");
  const browserFailed = signal(false);
  const unavailableRegion = signal(false);
  const server = signal("");
  let web: WebViewRef | undefined;
  let page = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let alive = true;
  let loadAttempt = 0;
  const sampler = createStreamSampler(async code => (await web?.evaluate(code))?.value === true);
  const probe = createStreamProbe(async (regions, progress, signal) => {
    await sampler.stop();
    if (signal.aborted) return [];
    return Streaming.measure(regions, origin => sampler.sample(origin, signal), progress, signal);
  }, p.updateRegions);
  const native = createNativeStreamBridge(async code => { await web?.evaluate(code); });
  async function loadScript() {
    const attempt = ++loadAttempt;
    try {
      const response = await fetch(betterXcloudAsset);
      if (!response.ok) throw new Error("asset");
      const source = await response.text();
      if (!alive || attempt !== loadAttempt) return;
      script.set((p.mode === "cloud" ? streamScript(p.region) : "") + betterXcloudScript(source));
      mounted.set(true);
    } catch {
      if (alive && attempt === loadAttempt) {
        enhancement.set({ status: "failed", playing: false, consoles: false });
        loading.set(false);
      }
    }
  }
  const markLoading = () => {
    clearTimeout(timer);
    loading.set(true);
    slow.set(false);
    failure.set("");
    timer = setTimeout(() => slow.set(true), 25000);
  };
  function restore() {
    if (restoreMode) win.setMode(restoreMode);
    restoreMode = undefined;
    fullscreen.set(false);
  }
  cleanup(() => {
    alive = false;
    probe.stop();
    sampler.stop();
    native.stop();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    web?.stopLoading();
    restore();
  });
  function toggleFullscreen() {
    if (fullscreen()) {
      if (!restoreMode) win.setMode("normal");
      return restore();
    }
    const mode = win.state()?.mode;
    if (mode && mode !== "fullScreen") { restoreMode = mode; win.setMode("fullScreen"); }
    fullscreen.set(true);
  }
  async function browser() {
    browserFailed.set(false);
    try { if (!(await openUrl(url)).opened && alive) browserFailed.set(true); }
    catch { if (alive) browserFailed.set(true); }
  }
  function retry() {
    loadAttempt++;
    probe.stop();
    sampler.stop();
    native.stop();
    page = "";
    server.set("");
    unavailableRegion.set(false);
    enhancement.set(undefined);
    download.set("");
    downloadFailed.set(false);
    p.updateRegions([]);
    web?.stopLoading();
    web = undefined;
    mounted.set(false);
    viewUrl.set(initialUrl);
    markLoading();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (alive) { if (script()) mounted.set(true); else void loadScript(); } });
  }
  async function command(action: "settings" | "consoles" | "screenshot") {
    if (!streamPage(page) || enhancement()?.status !== "ready") return;
    try { await web?.evaluate(`(() => { window.__xboxLibraryEnhancements.${action}(); return true; })()`); }
    catch { if (alive) enhancement.set({ status: "failed", playing: false, consoles: false }); }
  }
  async function showDownload() {
    try {
      if (platform.desktop) await revealPath(download());
      else await Share.show({ files: [download()] });
    } catch { if (alive) downloadFailed.set(true); }
  }
  function message(data: string) {
    if (!streamPage(page)) return;
    if (sampler.handle(data)) return;
    if (native.handle(data)) return;
    if (screenshotFailureMessage(data)) { downloadFailed.set(true); return; }
    const enhanced = enhancementMessage(data);
    if (enhanced) {
      enhancement.set(enhanced);
      if (enhanced.status === "unsupported" && p.mode === "console" && viewUrl() !== url) viewUrl.set(url);
      return;
    }
    if (p.mode !== "cloud") return;
    const value = streamMessage(data);
    if (value?.type === "regions") {
      void probe.start(value.regions);
      if (!value.regions.length) { server.set(""); unavailableRegion.set(false); }
    }
    else if (value?.type === "server") {
      server.set(value.region);
      unavailableRegion.set(p.region !== "auto" && value.region.toUpperCase() !== p.region.toUpperCase());
      failure.set("");
    } else if (value?.type === "unavailable") unavailableRegion.set(true);
    else if (value?.type === "network") failure.set("failed");
  }
  const regionStatus = () => unavailableRegion() ? t("stream.regionUnavailable", { region: regionName(p.region) }) :
    server() ? t("stream.applied", { region: regionName(server()) }) :
    t(p.region === "auto" ? "stream.autoServer" : "stream.regionPending");
  markLoading();
  void loadScript();
  return <View class="flex-1 bg-background" testID="stream-player">
    <View class="flex-row flex-wrap items-center gap-2 p-2 border-b border-border">
      <Action id="stream-finish" icon="close" label={t("stream.finish")} tap={p.finish} />
      <Text class="flex-1 text-sm font-semibold text-foreground">{t(p.mode === "cloud" ? "stream.cloud" : "stream.console")}</Text>
      <Action id="stream-enhancements" label={t("stream.enhancements")} disabled={enhancement()?.status !== "ready"} tap={() => command("settings")} />
      {p.mode === "console" && <Action id="stream-consoles" label={t("stream.consoles")}
        disabled={enhancement()?.status !== "ready"} tap={() => command("consoles")} />}
      {enhancement()?.playing && <Action id="stream-screenshot" label={t("stream.screenshot")} tap={() => command("screenshot")} />}
      <Action id="stream-retry" icon="sync" iconOnly={compact()} label={t("stream.retry")} tap={retry} />
      <Action id="stream-browser" icon="globe" iconOnly={compact()} label={t("stream.browser")} tap={browser} />
      {platform.desktop && <Action id="stream-fullscreen" icon="fullscreen" iconOnly={compact()} active={fullscreen()}
        label={t(fullscreen() ? "stream.exitFullscreen" : "stream.fullscreen")} tap={toggleFullscreen} />}
    </View>
    <View class="gap-1 px-3 py-2">
      {!enhancement() && <Text testID="stream-enhancement-loading" role="status" class="text-sm text-muted-foreground">{t("stream.enhancementLoading")}</Text>}
      {enhancement()?.status === "unsupported" && <Text testID="stream-enhancement-unavailable" role="alert" class="text-sm text-destructive">{t("stream.enhancementUnavailable")}</Text>}
      {enhancement()?.status === "failed" && <Text testID="stream-enhancement-failed" role="alert" class="text-sm text-destructive">{t("stream.enhancementFailed")}</Text>}
      {p.mode === "console" && enhancement()?.status === "ready" && !enhancement()?.consoles &&
        <Text role="status" class="text-sm text-muted-foreground">{t("stream.consoleSignIn")}</Text>}
      {loading() && <Text role="status" class="text-sm text-muted-foreground">{t(slow() ? "stream.slow" : "stream.loading")}</Text>}
      {p.mode === "cloud" && <View class="gap-1">
        {!!p.regions.length && <View class="flex-row flex-wrap items-center gap-2">
          <Choice id="stream-region" label={t("stream.region")} value={p.region === "auto" ? "auto" : p.region.toUpperCase()}
            options={regionOptions(p.regions)} width={260} change={p.chooseRegion} />
          <Action id="stream-measure" icon="sync" label={t("stream.measure")}
            tap={() => { if (streamPage(page)) void probe.start(p.regions); }} />
        </View>}
        <Text role="status" testID="stream-server-status" class="text-xs text-muted-foreground">{regionStatus()}</Text>
        {!!p.regions.length && <Text class="text-xs text-muted-foreground">{t("stream.latencyHint")}</Text>}
      </View>}
      {!!failure() && <Text role="alert" class="text-sm text-destructive">{t(`stream.${failure()}` as "stream.failed")}</Text>}
      {browserFailed() && <Text role="alert" class="text-sm text-destructive">{t("stream.browserFailed")}</Text>}
      {(unsaved() || !!error()) && <Text role="alert" class="text-sm text-destructive">{unsaved() ? t("storage.unsaved") : error()}</Text>}
      {unsaved() && <Action id="stream-save-retry" label={t("details.retry")} tap={retryEdits} />}
      {downloadFailed() && <Text role="alert" class="text-sm text-destructive">{t("stream.downloadFailed")}</Text>}
      {!!download() && <Action id="stream-download" label={t("stream.showDownload")} tap={showDownload} />}
    </View>
    {!platform.desktop && <NavStack state={createNavStack(["play"])} class="absolute inset-0" style={{ pointerEvents: "none" }}>
      {() => <NavPage headerVisible={false} android={{ supportedOrientations: ["portrait", "landscape"] }}
        ios={{ supportedOrientations: ["portrait", "landscape"] }} />}
    </NavStack>}
    {mounted() && <WebView testID="stream-webview" class="flex-1" src={viewUrl()} ref={node => { web = node; }}
      injectedJavaScriptBeforeContentLoaded={script()}
      onLoadStart={event => { probe.stop(); sampler.stop(); native.stop(); p.updateRegions([]); page = event.url; enhancement.set(undefined); markLoading(); }}
      onNavigationStateChange={event => { page = event.url; }}
      onLoad={event => {
        page = event.url; clearTimeout(timer); loading.set(false); slow.set(false);
        if (streamPage(page)) web?.injectJavaScript("window.__xboxLibraryEnhancements?.report()");
      }}
      onError={event => {
        clearTimeout(timer);
        loading.set(false);
        failure.set(event.code === "ERR_ACCESS_DENIED" ? "blocked" : event.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" ? "unavailable" : "failed");
      }} onMessage={event => message(event.data)} onDownload={event => {
        if (event.state === "started") downloadFailed.set(false);
        if (event.state === "finished") download.set(event.path);
        if (event.state === "failed") downloadFailed.set(true);
      }} />}
  </View>;
}

export function Play(p: { target: PlayTarget; close: () => void }) {
  const mode = signal(p.target.mode);
  const region = signal(validStreamRegion(state().settings.streamRegion) ? state().settings.streamRegion! : "auto");
  const regions = signal<StreamRegion[]>([]);
  const playing = signal(false);
  const available = signal<boolean | undefined>(undefined);
  const browserFailed = signal(false);
  const online = computed(() => state().settings.online !== false);
  let alive = true;
  const changingRegion = signal(false);
  let restartFrame: number | undefined;
  cleanup(() => { alive = false; cancelAnimationFrame(restartFrame); });
  WebView.available().then(value => { if (alive) available.set(value); }).catch(() => { if (alive) available.set(false); });
  const options = computed(() => regionOptions(regions()));
  async function chooseRegion(value: string) {
    if (changingRegion() || unsaved() || !validStreamRegion(value) || value.toUpperCase() === region().toUpperCase()) return;
    if (value !== "auto" && !regions().some(item => item.name.toUpperCase() === value.toUpperCase())) return;
    changingRegion.set(true);
    try {
      const restart = playing();
      if (restart && !(await confirmAction(t("stream.region"), t("stream.regionReload"), t("stream.retry")))) return;
      if (!alive) return;
      await preference("streamRegion", value, () => {
        if (!alive) return;
        region.set(value);
        if (restart && playing()) {
          playing.set(false);
          restartFrame = requestAnimationFrame(() => { if (alive) playing.set(true); });
        }
      });
    } finally { changingRegion.set(false); }
  }
  async function browser() {
    browserFailed.set(false);
    try { if (!(await openUrl(streamUrl(mode(), p.target.productId))).opened && alive) browserFailed.set(true); }
    catch { if (alive) browserFailed.set(true); }
  }
  return <>{playing() ? <Stream mode={mode()} productId={p.target.productId} region={region()}
    finish={() => playing.set(false)} regions={regions()} updateRegions={regions.set} chooseRegion={chooseRegion} /> :
    <View class="flex-1 bg-background" testID="stream-setup">
      <View class="items-start p-3 border-b border-border"><Action id="stream-back" icon="left" label={t("stream.back")} tap={p.close} /></View>
      <Scroll testID="stream-setup-scroll" class="flex-1" contentClass="grow justify-center p-5">
      <View class="self-center w-full gap-5" style={{ maxWidth: 540 }}>
        <View class="flex-row items-center gap-3"><Icon name="pad" size={32} color={primary} /><Heading text={t("stream.title")} /></View>
        <View class="flex-row flex-wrap gap-2">
          <Action id="stream-cloud" active={mode() === "cloud"} label={t("stream.cloud")} tap={() => mode.set("cloud")} />
          <Action id="stream-console" active={mode() === "console"} label={t("stream.console")} tap={() => mode.set("console")} />
        </View>
        <Caption text={t(mode() === "cloud" ? "stream.cloudHint" : "stream.consoleHint")} />
        <Caption text={t("stream.enhancementHint")} />
        <Caption text={t("stream.enhancementLegacy")} />
        {mode() === "cloud" && <View class="gap-2 rounded-lg bg-card p-4">
          <Caption text={t("stream.region")} />
          {regions().length ? <>
            <Choice id="stream-region" label={t("stream.region")} value={region() === "auto" ? "auto" : region().toUpperCase()}
              options={options()} width={260} change={chooseRegion} />
            <Caption text={t("stream.latencyHint")} />
          </> : <Caption text={t("stream.regionSignIn")} />}
        </View>}
        <Caption text={t("stream.account")} />
        {!online() && <Text role="status" class="text-sm text-muted-foreground">{t("stream.offline")}</Text>}
        {available() === false && <Text role="status" class="text-sm text-muted-foreground">{t("stream.unavailable")}</Text>}
        <View class="flex-row flex-wrap gap-2">
          <Action id="stream-start" primary icon="play" label={t("stream.start")} disabled={!online() || !available() || unsaved() || changingRegion()}
            tap={() => playing.set(true)} />
          <Action id="stream-browser" icon="globe" label={t("stream.browser")} disabled={!online()} tap={browser} />
        </View>
        {(browserFailed() || !!error()) && <Text role="alert" class="text-sm text-destructive">{browserFailed() ? t("stream.browserFailed") : error()}</Text>}
        {unsaved() && <Action id="stream-save-retry" label={t("details.retry")} tap={retryEdits} />}
      </View>
      </Scroll>
    </View>}</>;
}
