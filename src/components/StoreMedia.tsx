import { cleanup, Clipboard, computed, Image, inputModality, locale, openUrl, platform, type Resource, safeArea, Scroll, type ScrollRef, signal, Text, Video, type VideoRef, View, windowSize } from "nsh";
import { Button, createNavStack, Dialog, NavPage, NavStack, Slider } from "nsh/base";
import { currentWindow, type WindowMode } from "nsh/desktop";
import { t } from "nsh/i18n";
import { TrailerPlaylist, type StoreMedia as Media, type Trailer, type TrailerQuality, type TrailerRendition } from "xbox-native";
import { StoreFacts } from "./StoreFacts";
import { fmtPct, fmtRatio } from "../core/i18n.js";
import { firstAvailableUrl, storeImage as sized } from "../core/urls";
import { loadTrailerCaptions, trailerCaptionText, type TrailerCue } from "../services/trailer-captions";
import { attempt } from "../store";
import { Action, Caption, Choice, compact, Heading, Icon, ink, StoreImage } from "../ui/controls";

const availableWidth = () => windowSize().width - 2 * Math.max(8, safeArea().left, safeArea().right);
const viewerWidth = () => Math.min(1600, availableWidth());
const mobile = !platform.desktop;
const mobileWidth = () => Math.max(0, windowSize().width - safeArea().left - safeArea().right);
const mobileHeight = () => Math.max(0, windowSize().height - safeArea().top - safeArea().bottom);
const thumbWidth = () => compact() ? 144 : 192;
const thumbSize = () => ({ width: thumbWidth(), height: thumbWidth() * 9 / 16 });
const videoCdn = "https://cdn.trailers.xboxservices.com/";
const dynamicMedia = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/";
const availableHeight = (bars: number) => Math.max(0,
  windowSize().height - 2 * Math.max(16, safeArea().top, safeArea().bottom) - bars);
const viewerHeight = (bars: number, width = viewerWidth()) => Math.max(0, Math.min(width * 9 / 16, availableHeight(bars)));

export function ImageViewer(p: { kind: "cover" | "screenshot"; urls: string[]; initial: number; label: (i: number) => string; close: () => void }) {
  const current = signal(p.initial);
  const source = signal(sized(p.urls[p.initial] ?? ""));
  const resolution = signal("");
  const zoom = signal(1);
  const maxZoom = 4;
  let scroll: ScrollRef | undefined;
  const id = (part: string) => p.kind + "-" + part;
  const label = () => p.label(current());
  const width = () => mobile ? mobileWidth() : p.kind === "cover" ? Math.min(720, availableWidth()) : availableWidth();
  const height = () => mobile ? mobileHeight() : p.kind === "cover" ? availableHeight(112) : viewerHeight(112, width());
  function zoomTo(scale: number) {
    const next = Math.min(maxZoom, Math.max(1, scale));
    zoom.set(next);
    scroll?.zoomTo({ scale: next, animated: false });
  }
  function select(index: number) {
    zoomTo(1);
    resolution.set("");
    source.set(sized(p.urls[index] ?? ""));
    current.set(index);
  }
  function failed() {
    const fallback = sized(source(), mobile || compact() ? 1280 : 1920);
    resolution.set("");
    if (fallback === source()) zoomTo(1);
    source.set(fallback === source() ? "" : fallback);
  }
  const count = p.urls.length;
  const previous = () => select((current() + count - 1) % count);
  const next = () => select((current() + 1) % count);
  const ratio = () => fmtRatio(current() + 1, count);
  const multipleTouches = signal(false);
  const canSwipe = () => mobile && p.kind === "screenshot" && count > 1 && zoom() <= 1 && !multipleTouches();
  return <Dialog testID={id("viewer")} animation="fade" accessibilityLabel={label()}
      onOpenChange={e => { if (!e.open) p.close(); }} backdropClass="bg-scrim/95"
      statusBar={mobile ? { foreground: "light" } : undefined} android={{ statusBarTranslucent: true }}
      class={mobile ? "w-full h-full bg-black" : "m-auto bg-background rounded-xl overflow-hidden"}
      style={mobile ? undefined : { width: width() }}>
    {/* NSH rotates an open dialog through a page. Keep both orientations while the viewer is open. */}
    {mobile && <NavStack state={createNavStack(["viewer"])} class="absolute inset-0" style={{ pointerEvents: "none" }}>
      {() => <NavPage testID={id("orientation")} headerVisible={false} class="bg-black"
        android={{ supportedOrientations: ["portrait", "landscape"] }} ios={{ supportedOrientations: ["portrait", "landscape"] }} />}
    </NavStack>}
    <View class={mobile ? "flex-1" : undefined} style={mobile ? {
      paddingTop: safeArea().top, paddingBottom: safeArea().bottom,
      paddingLeft: safeArea().left, paddingRight: safeArea().right,
    } : undefined}>
      <View class={mobile ? "flex-1" : undefined} style={mobile ? undefined : { height: height() }}>
        <Scroll testID={id("image-scroll")} ref={node => { scroll = node; }} maximumZoomScale={maxZoom} bouncesZoom={false}
            class={mobile ? "flex-1" : "w-full h-full"} onScroll={e => zoom.set(e.zoomScale)}>
          <View style={{ width: width(), height: height() }}
              panActivation={canSwipe() ? { activeOffsetX: 10, failOffsetY: 10 } : undefined}
              onTouchStart={e => { if (e.touches.length > 1) multipleTouches.set(true); }}
              onTouchEnd={e => { if (!e.touches.length) multipleTouches.set(false); }}
              onTouchCancel={() => multipleTouches.set(false)}
              onPanEnd={canSwipe() ? e => {
                const { x, y } = e.translation;
                if (e.cancelled || !canSwipe() || Math.abs(x) < 50 || Math.abs(x) <= Math.abs(y)) return;
                if ((x < 0) !== (locale() === "ar")) next(); else previous();
              } : undefined}>
            {!resolution() && <StoreImage testID={id("preview")} src={sized(p.urls[current()], 400)}
              class="absolute inset-0 w-full h-full" style={{ objectFit: "contain" }} />}
            {!!source() && <StoreImage testID={id("full")} src={source()} accessibilityLabel={label()}
              class="w-full h-full" style={{ objectFit: "contain" }} onError={failed}
              onLoad={e => resolution.set(e.size.width + " × " + e.size.height)} />}
          </View>
        </Scroll>
        {!source() && <View class="absolute inset-0 items-center justify-center">
          <Action id={id("retry")} label={t("details.retry")} tap={() => select(current())} />
        </View>}
        {!!source() && !resolution() && <Text role="status" class="absolute self-center text-sm text-foreground bg-scrim/75 rounded-md p-2"
            style={{ bottom: mobile ? 64 : 12, pointerEvents: "none" }}>{t("details.mediaLoading")}</Text>}
        {mobile && <View class="absolute top-2 left-3 right-3 flex-row items-center justify-between gap-2" style={{ pointerEvents: "box-none" }}>
          <View class="min-w-0 flex-1 flex-row" style={{ pointerEvents: "none" }}>
            <View class="rounded-full bg-scrim/70 px-3 py-1.5" style={{ maxWidth: "100%" }}>
              <Text class="text-sm text-foreground line-clamp-1">{p.kind === "screenshot" ? ratio() : label()}</Text>
            </View>
          </View>
          <Button testID={id("close")} accessibilityLabel={t("common.close")} onPress={p.close}
              class="size-11 items-center justify-center rounded-full bg-scrim/70 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring">
            <Icon name="close" color={ink} size={22} />
          </Button>
        </View>}
        {mobile && count > 1 && <View class="absolute inset-0 flex-row items-center justify-between px-2" style={{ pointerEvents: "box-none" }}>
          <Button testID={id("previous")} accessibilityLabel={t("details.previous")} onPress={previous}
              class="size-11 items-center justify-center rounded-full bg-scrim/70 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring">
            <Icon name={locale() === "ar" ? "right" : "left"} color={ink} size={22} />
          </Button>
          <Button testID={id("next")} accessibilityLabel={t("details.next")} onPress={next}
              class="size-11 items-center justify-center rounded-full bg-scrim/70 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring">
            <Icon name={locale() === "ar" ? "left" : "right"} color={ink} size={22} />
          </Button>
        </View>}
        {mobile && <View class="absolute bottom-2 left-0 right-0 items-center" style={{ pointerEvents: "box-none" }}>
          <View class="flex-row items-center rounded-full bg-scrim/70 px-1" style={{ pointerEvents: "box-none" }}>
            <Button testID={id("zoom-out")} accessibilityLabel={t("details.zoomOut")} disabled={zoom() <= 1}
                onPress={() => zoomTo(zoom() - 0.5)}
                class="size-11 items-center justify-center rounded-full active:opacity-70 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring">
              <Text class="text-xl text-foreground">−</Text>
            </Button>
            <Text class="w-14 text-center text-sm text-foreground" style={{ pointerEvents: "none" }}>{fmtPct(Math.round(zoom() * 100))}</Text>
            <Button testID={id("zoom-in")} accessibilityLabel={t("details.zoomIn")} disabled={!source() || zoom() >= maxZoom}
                onPress={() => zoomTo(zoom() + 0.5)}
                class="size-11 items-center justify-center rounded-full active:opacity-70 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring">
              <Text class="text-xl text-foreground">+</Text>
            </Button>
          </View>
        </View>}
      </View>
      {!mobile && <View class="flex-row items-center justify-center gap-2 pt-1">
        <Action id={id("zoom-out")} label="−" hint={t("details.zoomOut")} flat disabled={zoom() <= 1} tap={() => zoomTo(zoom() - 0.5)} />
        <Text class="w-14 text-sm text-muted-foreground text-center">{fmtPct(Math.round(zoom() * 100))}</Text>
        <Action id={id("zoom-in")} label="+" hint={t("details.zoomIn")} flat disabled={!source() || zoom() >= maxZoom} tap={() => zoomTo(zoom() + 0.5)} />
      </View>}
      {!mobile && <View class="flex-row items-center justify-between gap-1 px-2 py-2">
        <Text class="flex-1 line-clamp-1 text-sm text-muted-foreground">{p.kind === "screenshot" && compact() ? ratio() :
          label() + (resolution() && !compact() ? "  ·  " + resolution() : "")}</Text>
        {count > 1 && <View class="flex-row gap-1">
          <Action id={id("previous")} flat iconOnly icon={locale() === "ar" ? "right" : "left"} label={t("details.previous")} tap={previous} />
          <Action id={id("next")} flat iconOnly icon={locale() === "ar" ? "left" : "right"} label={t("details.next")} tap={next} />
        </View>}
        <Action id={id("close")} flat iconOnly icon="close" label={t("common.close")} tap={p.close} />
      </View>}
    </View>
  </Dialog>;
}

function Gallery(p: { urls: string[] }) {
  const current = signal(-1);
  const label = (i: number) => t("details.screenshot", { current: i + 1, total: p.urls.length });
  // NSH 0.10.1 skips opacity(1). A non-identity filter keeps the strip in one clipped Direct2D layer.
  const stripStyle = platform.os === "windows" ? { filter: "opacity(0.999)" } : undefined;
  return <View class="gap-2">
    <Heading text={t("details.screenshots")} />
    <Scroll horizontal class="w-full" style={stripStyle} contentClass="flex-row gap-2 pb-2">
      {p.urls.map((url, i) => <Button testID={"screenshot-" + i} accessibilityLabel={label(i)}
          class="rounded-md overflow-hidden bg-muted items-center justify-center hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
          style={thumbSize()} onPress={() => current.set(i)}>
        <Caption text={label(i)} />
        <StoreImage src={sized(url, 400)} class="absolute inset-0 w-full h-full" style={{ objectFit: "cover" }} />
      </Button>)}
    </Scroll>
    {current() >= 0 && <ImageViewer kind="screenshot" urls={p.urls} initial={current()} label={label} close={() => current.set(-1)} />}
  </View>;
}

type ManifestCache = Map<string, { url: string; text: string }>;

function trailerFallback(url: string) {
  if (url.startsWith(dynamicMedia) && /\.(m3u8|mpd)$/i.test(url.split("?")[0])) {
    return videoCdn + "trailers/00000000-0000-0000-0000-000000000000/is/content/microsoftassets/" + url.slice(dynamicMedia.length);
  }
}

// Android MediaPlayer cannot combine the Store's fragmented HLS or DASH tracks.
function androidMp4(url: string) {
  if (platform.os !== "android") return;
  const path = url.split("?")[0];
  const asset = /\/is\/content\/microsoftassets\/(_media_\/[a-f0-9]{3}\/[a-f0-9-]{36})(?:\.mp4\.m3u8|-stream\.mp4)$/i.exec(path);
  if (asset) return dynamicMedia + asset[1] + ".mp4";
}

async function androidTracks(choices: TrailerQuality[], signal: AbortSignal) {
  const files = choices.flatMap(track => {
    if (track.source === track.url) return [];
    const url = androidMp4(track.url);
    return url ? [{ height: track.height, url, source: url }] : [];
  });
  // MediaPlayer can spend 30 seconds retrying a single 404.
  const first = await firstAvailableUrl(files.map(file => file.url), signal);
  return first ? files.slice(files.findIndex(file => file.url === first)) : [];
}

async function manifest(url: string, cache: ManifestCache, signal: AbortSignal, fallbackOnly = false) {
  if (fallbackOnly) cache.delete(url);
  const saved = cache.get(url);
  if (saved) return saved;
  const backup = trailerFallback(url);
  const candidates = fallbackOnly ? [] : [url];
  if (backup) candidates.push(backup);
  let text = "";
  const selected = await firstAvailableUrl(candidates, signal, async response => {
    if (Number(response.headers.get("content-length")) > 256 * 1024) return false;
    text = await response.text();
    if (text.length > 256 * 1024) return false;
    return /\.mpd$/i.test(url.split("?")[0])
      ? /<MPD[\s>]/.test(text) && text.includes("</MPD>")
      : text.trimStart().startsWith("#EXTM3U") && /^#EXT(-X-STREAM-INF|INF):/m.test(text);
  });
  if (!selected || signal.aborted) return;
  const result = { url: selected, text };
  cache.set(url, result);
  return result;
}

function FirstFrame(p: { url: string; index: number; cache: ManifestCache }) {
  const track = signal("");
  const request = new AbortController();
  const timer = setTimeout(async () => {
    try {
      const result = await manifest(p.url, p.cache, request.signal);
      if (result && !request.signal.aborted) {
        const preview = TrailerPlaylist.preview(result.url, result.text) ?? "";
        track.set(androidMp4(preview) ?? preview);
      }
    } catch { /* The screenshot or placeholder stays visible. */ }
  }, 800);
  cleanup(() => { clearTimeout(timer); request.abort(); });
  return <View class="absolute inset-0" style={{ pointerEvents: "none" }}>
    {!!track() && <Video testID={"trailer-frame-" + p.index} class="w-full h-full" src={track()} paused muted
      style={{ objectFit: "cover" }} onError={() => track.set("")} />}
  </View>;
}

function TrailerPreview(p: { item: Trailer; index: number; fallback?: string; visible: boolean; cache: ManifestCache }) {
  const failed = signal(false);
  const poster = () => failed() ? undefined : p.item.poster;
  return <View class="absolute inset-0" style={{ pointerEvents: "none" }}>
    {poster() ? <StoreImage testID={"trailer-poster-" + p.index} class="w-full h-full" src={sized(poster()!, 400)}
      style={{ objectFit: "cover" }} onError={() => failed.set(true)} /> :
      <View class="w-full h-full">
        {!!p.fallback && <StoreImage testID={"trailer-fallback-" + p.index} class="w-full h-full"
          src={sized(p.fallback, 400)} style={{ objectFit: "cover" }} />}
        {p.visible && isPlayable(p.item.url) && /\.m3u8$/i.test(p.item.url.split("?")[0]) &&
          <FirstFrame url={p.item.url} index={p.index} cache={p.cache} />}
      </View>}
  </View>;
}

function isPlayable(url: string) {
  return url.startsWith(videoCdn) || !!trailerFallback(url);
}

function playbackSources(item: Trailer) {
  const urls = [item.url, item.dash ?? ""].filter(isPlayable);
  return platform.os === "windows" ? urls.reverse() : urls;
}

function trackLanguage(language: string) {
  try {
    return new Intl.DisplayNames(locale(), { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

function TrailerPlayer(p: { item: Trailer; title: string; close: () => void; copy: (url: string, probe?: boolean) => void; copied: string; cache: ManifestCache }) {
  const win = currentWindow();
  const fullscreen = signal(false);
  let restoreMode: WindowMode | undefined;
  function exitFullscreen() {
    fullscreen.set(false);
    if (restoreMode) win.setMode(restoreMode);
    restoreMode = undefined;
  }
  function toggleFullscreen() {
    revealControls();
    if (fullscreen()) return exitFullscreen();
    const mode = win.state()?.mode;
    if (mode && mode !== "fullScreen") {
      restoreMode = mode;
      win.setMode("fullScreen");
    }
    fullscreen.set(true);
  }
  cleanup(exitFullscreen);
  const sources = playbackSources(p.item);
  const source = signal(sources[0]);
  const resolved = signal(sources[0]);
  const other = () => source() === sources[0] ? sources[1] : sources[0];
  const volume = signal(100);
  let audible = 100;
  const mounted = signal(false);
  const closing = signal(false);
  const controlsVisible = signal(true);
  const loading = signal(true);
  const tracks = signal<TrailerQuality[]>([]);
  const mp4s = signal<string[]>([]);
  const automatic = signal("");
  const audioTracks = signal<TrailerRendition[]>([]);
  const audioTrack = signal("");
  const captionRenditions = signal<TrailerRendition[]>([]);
  const invalidCaptionUrls = signal<string[]>([]);
  const captions = () => captionRenditions().filter(track => track.url && !invalidCaptionUrls().includes(track.url));
  const captionTrack = signal("off");
  const captionsOn = () => captionTrack() !== "off";
  const captionsLabel = () => !captions().length ? t("details.trailerCaptionsUnavailable") :
    t("details.trailerCaptions") + (captionsOn() ? "" : " · " + t("details.trailerCaptionsOff"));
  const captionText = signal("");
  const quality = signal("auto");
  const selected = computed(() => tracks().find(track => track.height + "p" === quality()));
  const options = computed(() => ({
    ...Object.fromEntries(tracks().map(track => [track.height + "p", track.height + "p"])),
    auto: t("details.qualityAuto"),
  }));
  const autoUrl = () => mp4s()[0] ?? resolved();
  const playbackUrl = () => selected()?.source ?? (automatic() || autoUrl());
  const copyUrl = () => selected()?.url ?? autoUrl();
  const copyLabel = () => {
    if (p.copied === copyUrl()) return t("details.copied");
    const track = selected();
    if (!track) return t("details.copyUrl");
    return t(track.source === track.url ? "details.copyQuality" : "details.copyVideoTrack", { quality: quality() });
  };
  const small = () => viewerWidth() < 760;
  const target = () => other() === p.item.dash ? "DASH" : "HLS";
  const switchLabel = () => (locale() === "ar" ? "← " : "→ ") + target();
  const status = signal(t("details.trailerLoading"));
  let canFallback = sources.length > 1;
  let frame: number | undefined;
  let controlsTimer: ReturnType<typeof setTimeout> | undefined;
  let controlsFocused = false;
  let player: VideoRef | undefined;
  let position = 0;
  let resume = 0;
  let preference = "";
  let audioPreference = "";
  let captionPreference = "";
  let captionsOff = false;
  let cues: TrailerCue[] = [];
  let captionRequest: AbortController | undefined;
  let playlist: TrailerPlaylist | undefined;
  let request: AbortController | undefined;
  function updateCaptions(time: number) {
    captionText.set(trailerCaptionText(cues, time));
  }
  function clearCaptions() {
    captionRequest?.abort();
    cues = [];
    captionText.set("");
  }
  async function showCaptions(id: string) {
    if (closing()) return;
    clearCaptions();
    captionTrack.set(id);
    if (id === "off") return;
    const controller = new AbortController();
    captionRequest = controller;
    const rank = (track: TrailerRendition) => track.id === id ? -1 : track.priority ?? Infinity;
    for (const track of captions().filter(track => Number.isFinite(rank(track))).sort((a, b) => rank(a) - rank(b))) {
      if (controller.signal.aborted) return;
      if (!track.url) continue;
      try {
        const loaded = await loadTrailerCaptions(track.url, controller.signal);
        if (controller.signal.aborted) return;
        if (!loaded.length) continue;
        // shortcut: check the whole Chinese track for Han text; use language detection if other labels prove unreliable.
        if (/^zh(?:-|$)/.test(track.language) && !loaded.some(cue => /\p{Script=Han}/u.test(cue.text))) {
          invalidCaptionUrls.set([...invalidCaptionUrls(), track.url]);
          continue;
        }
        cues = loaded;
        captionTrack.set(track.id);
        if (mounted()) updateCaptions(position);
        return;
      } catch { /* Try the next caption rendition. */ }
    }
    if (!controller.signal.aborted) captionTrack.set("off");
  }
  function preferredCaption() {
    const tracks = captions();
    return tracks.find(track => track.id === captionPreference) ?? tracks.reduce<TrailerRendition | undefined>((best, track) =>
      track.priority != null && (best?.priority == null || track.priority < best.priority) ? track : best, undefined);
  }
  function setCaptionTracks(tracks: TrailerRendition[]) {
    const current = captions().find(track => track.id === captionTrack());
    captionRenditions.set(tracks);
    const next = captionsOff ? undefined : preferredCaption();
    if (next?.id !== current?.id || next?.url !== current?.url) void showCaptions(next?.id ?? "off");
  }
  function chooseCaption(id: string) {
    captionsOff = false;
    captionPreference = id;
    if (id !== captionTrack()) void showCaptions(id);
  }
  function toggleCaptions() {
    if (captionsOn()) {
      captionsOff = true;
      void showCaptions("off");
    } else {
      const track = preferredCaption() ?? captions()[0];
      if (track) chooseCaption(track.id);
    }
  }
  function revealControls() {
    // Windows paints a persistent bar. Other platforms keep their native behavior.
    if (platform.os !== "windows" || closing()) return;
    controlsVisible.set(true);
    clearTimeout(controlsTimer);
    if (!(controlsFocused && inputModality() === "keyboard")) {
      controlsTimer = setTimeout(() => controlsVisible.set(false), 3000);
    }
  }
  function release() {
    player = undefined;
    cancelAnimationFrame(frame);
    clearTimeout(controlsTimer);
    request?.abort();
    clearCaptions();
    playlist?.dispose();
    playlist = undefined;
  }
  cleanup(release);
  function close() {
    if (closing()) return;
    closing.set(true);
    release();
    if (!mounted()) return p.close();
    // Give the native player a prop update to stop before the dialog removes its view.
    frame = requestAnimationFrame(p.close);
  }
  async function load(url: string, fallbackOnly = false, requestedAudio = audioPreference) {
    if (closing()) return;
    const switching = !!request;
    release();
    mounted.set(false);
    loading.set(true);
    status.set(t("details.trailerLoading"));
    tracks.set([]);
    mp4s.set([]);
    automatic.set("");
    audioTracks.set([]);
    audioTrack.set("");
    captionRenditions.set([]);
    captionTrack.set("off");
    source.set(url);
    resolved.set(url);
    const controller = new AbortController();
    request = controller;
    if (/\.(m3u8|mpd)$/i.test(url.split("?")[0])) {
      const result = await manifest(url, p.cache, controller.signal, fallbackOnly);
      if (controller.signal.aborted) return;
      if (!result && trailerFallback(url)) {
        if (canFallback) return switchSource();
        loading.set(false);
        status.set(t("details.trailerFailed"));
        return;
      }
      if (result) {
        resolved.set(result.url);
        try {
          const opened = await TrailerPlaylist.open(result.url, result.text, locale(), requestedAudio);
          if (controller.signal.aborted) return opened.dispose();
          const choices = opened.tracks();
          setCaptionTracks(opened.captions());
          if (platform.os === "android") {
            // Packaged Android apps also block the loopback HTTP playlists used for split tracks.
            opened.dispose();
            const files = await androidTracks(choices, controller.signal);
            if (controller.signal.aborted) return;
            mp4s.set(files.map(file => file.url));
            tracks.set(files.length ? files : choices.filter(track => track.source === track.url));
          } else {
            playlist = opened;
            tracks.set(choices);
            automatic.set(opened.automatic() ?? "");
            audioTracks.set(opened.audioTracks());
            audioTrack.set(opened.selectedAudio() ?? "");
          }
        } catch { /* The native player can still open the resolved master. */ }
      }
      // The Store may publish its caption renditions only on the same trailer's HLS master.
      if (url === p.item.dash && sources.includes(p.item.url)
          && /\.m3u8$/i.test(p.item.url.split("?")[0]) && !captions().some(track => track.priority != null && track.priority < 3)) {
        void manifest(p.item.url, p.cache, controller.signal).then(hls => {
          if (!hls || controller.signal.aborted) return;
          const hlsTracks = TrailerPlaylist.captionTracks(hls.url, hls.text, locale());
          if (!hlsTracks.length) return;
          const existing = captions();
          setCaptionTracks([...existing, ...hlsTracks.filter(track => !existing.some(item => item.id === track.id))]);
        });
      }
    }
    if (controller.signal.aborted) return;
    const best = tracks()[0];
    quality.set(preference in options() ? preference : best ? best.height + "p" : "auto");
    loading.set(false);
    if (switching) replay(true);
    else {
      mounted.set(true);
      revealControls();
    }
  }
  void load(source());
  function replay(keepPosition = false) {
    if (closing()) return;
    // A stalled native seek can ignore further seek calls. Reopen the source on a fresh player.
    resume = keepPosition ? position : 0;
    if (!keepPosition) position = 0;
    captionText.set("");
    player = undefined;
    mounted.set(false);
    status.set(t("details.trailerLoading"));
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      mounted.set(true);
      revealControls();
    });
  }
  function switchSource() {
    canFallback = false;
    void load(other());
  }
  function failed() {
    if (closing() || !mounted()) return;
    if (selected() || mp4s().length) {
      const failedUrl = playbackUrl();
      replay(true);
      mp4s.set(mp4s().filter(url => url !== failedUrl));
      quality.set("auto");
      return;
    }
    if (automatic()) {
      if (audioTrack() !== "original" && audioTracks().some(track => track.original)) {
        return void load(source(), false, "original");
      }
      replay(true);
      automatic.set("");
      audioTracks.set([]);
      return;
    }
    p.cache.delete(source());
    if (resolved() === source() && trailerFallback(source())) return void load(source(), true);
    if (canFallback) return switchSource();
    player = undefined;
    clearTimeout(controlsTimer);
    controlsVisible.set(true);
    mounted.set(false);
    status.set(t("details.trailerFailed"));
  }
  return <Dialog testID="trailer-viewer" animation="fade" accessibilityLabel={p.title}
      closeOnEscape={false} closeOnBackdropPress={false} closeOnSwipe={false}
      onCancel={() => fullscreen() ? exitFullscreen() : close()}
      onOpenChange={e => { if (!e.open) close(); }}
      statusBar={fullscreen() ? { hidden: true } : undefined} android={{ statusBarTranslucent: true }}
      backdropClass="bg-scrim/95"
      class={fullscreen() ? "w-full h-full bg-black" : "m-auto bg-background rounded-xl overflow-hidden"}
      style={fullscreen() ? undefined : { width: viewerWidth() }}>
    {/* NSH rotates an open dialog through a page. Keep the video mounted across rotations. */}
    {fullscreen() && (platform.os === "android" || platform.os === "ios") &&
      <NavStack state={createNavStack(["fullscreen"])} class="absolute inset-0" style={{ pointerEvents: "none" }}>
        {() => <NavPage testID="trailer-landscape" headerVisible={false} class="bg-black"
          android={{ supportedOrientations: ["landscape"] }} ios={{ supportedOrientations: ["landscape"] }} />}
      </NavStack>}
    {!fullscreen() && <View class="flex-row items-center gap-2 ps-4 pe-2 py-2">
      <Text class="flex-1 text-foreground font-semibold line-clamp-1">{p.title}</Text>
      <Action id="trailer-mute" flat iconOnly icon={volume() ? "volume" : "muted"}
        label={t(volume() ? "details.mute" : "details.unmute")} tap={() => volume.set(volume() ? 0 : audible)} />
      <Slider testID="trailer-volume" accessibilityLabel={t("details.volume")} value={volume()}
        style={{ width: compact() ? 88 : 140 }} trackClass="h-10 justify-center px-2"
        indicatorClass="h-1.5 rounded-full bg-track" rangeClass="rounded-full bg-primary"
        thumbClass="size-4 rounded-full bg-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onChange={e => {
          if (typeof e.value !== "number") return;
          if (e.value > 0) audible = e.value;
          volume.set(e.value);
        }} />
      <Text class="w-11 text-sm text-secondary-foreground text-end">{volume() + "%"}</Text>
      <Action id="trailer-close" flat iconOnly icon="close" label={t("common.close")} tap={close} />
    </View>}
    <View class="bg-scrim items-center justify-center" onMouseMove={revealControls} onMouseUp={revealControls}
      onKeyDown={revealControls} onFocusIn={() => { controlsFocused = true; revealControls(); }}
      onFocusOut={() => { controlsFocused = false; revealControls(); }} style={{ height: fullscreen() ? "100%" :
      viewerHeight((viewerWidth() < 340 ? 164 : 120) + (audioTracks().length > 1 || captions().length > 1 ? 48 : 0)) }}>
      {mounted() && <Video testID="trailer-video" accessibilityLabel={p.title} class="w-full h-full"
        focusable={platform.os === "windows" ? true : undefined} ref={node => { player = node; }}
        style={{ objectFit: platform.os === "android" && fullscreen() ? "cover" : "contain" }}
        src={playbackUrl()} poster={p.item.poster ? sized(p.item.poster, 400) : undefined}
        controls={controlsVisible()} paused={closing()} volume={volume() / 100} muted={closing() || volume() === 0}
        onLoad={e => {
          if (closing()) return;
          // Media Foundation can advance an audio-only stream without reporting a playback error.
          if (platform.os === "windows" && !e.size.width && !e.size.height) return failed();
          if (resume > 0 && resume < e.duration) player?.seek(resume);
          resume = 0;
          status.set("");
          revealControls();
        }}
        onProgress={e => {
          if (closing() || !Number.isFinite(e.currentTime)) return;
          position = e.currentTime;
          updateCaptions(e.currentTime);
          if (status() && e.currentTime > 0 && e.currentTime < e.duration) status.set("");
        }}
        onBuffer={e => { if (!closing()) status.set(e.isBuffering ? t("details.trailerBuffering") : ""); }}
        onEnd={() => {
          if (closing()) return;
          position = 0;
          clearTimeout(controlsTimer);
          controlsVisible.set(true);
          captionText.set("");
          status.set(t("details.trailerEnded"));
        }}
        onError={failed} />}
      {mounted() && !controlsVisible() && <Button testID="trailer-surface" focusable={false} accessible={false}
        class="absolute inset-0" onPress={revealControls} />}
      {!!captionText() && mounted() && <View class="absolute left-4 right-4 items-center"
          style={{ bottom: (fullscreen() ? safeArea().bottom : 0) + (controlsVisible() ? 52 : 12), pointerEvents: "none" }}>
        <Text testID="trailer-caption-text" class="text-center text-white bg-black/85 rounded px-2 py-1"
            style={{ fontSize: compact() ? 14 : 19 }}>{captionText()}</Text>
      </View>}
      {!!status() && <View style={{ pointerEvents: "none" }} class="absolute inset-0 items-center justify-center px-4">
        <Text role="status" class="text-sm text-center text-foreground bg-background/90 rounded-md p-3">{status()}</Text>
      </View>}
      {controlsVisible() && <View class="absolute flex-row bg-scrim/75 rounded-md"
          style={{ top: fullscreen() ? safeArea().top + 8 : 8, right: fullscreen() ? safeArea().right + 8 : 8 }}>
        <Action id="trailer-cc-toggle" flat label="CC" hint={captionsLabel()}
          active={captionsOn()} disabled={!captions().length} tap={toggleCaptions} />
        <Action id="trailer-fullscreen" flat iconOnly icon={fullscreen() ? "exitFullscreen" : "fullscreen"}
          label={t(fullscreen() ? "details.exitFullscreen" : "details.fullscreen")} tap={toggleFullscreen} />
        {fullscreen() && <Action id="trailer-fullscreen-close" flat iconOnly icon="close" label={t("common.close")} tap={close} />}
      </View>}
    </View>
    {!fullscreen() && <View class="flex-row flex-wrap justify-center gap-2 p-2">
      <Action id="trailer-replay" icon="sync" iconOnly={small()} disabled={loading()} label={t("details.replayTrailer")}
        tap={() => mounted() ? replay() : void load(source())} />
      {tracks().length > 0 && <Choice id="trailer-quality" label={t("details.quality")} width={108}
        value={quality()} options={options()} change={value => {
          if (value === quality()) return;
          replay(true);
          preference = value;
          if (value !== "auto" && playlist) audioTracks.set(playlist.audioTracks());
          quality.set(value);
        }} />}
      {sources.length > 1 && <Action id="trailer-switch" tap={switchSource}
        hint={t("details.switchSource") + " " + switchLabel()}
        label={small() ? switchLabel() : t("details.switchSource") + " " + switchLabel()} />}
      <Action id="trailer-copy" icon={p.copied === copyUrl() ? "check" : "copy"} iconOnly={small()} disabled={loading()}
        label={copyLabel()} tap={() => p.copy(copyUrl(), !mounted() && !selected())} />
    </View>}
    {!fullscreen() && (audioTracks().length > 1 || captions().length > 1) && <View class="flex-row justify-center gap-2 px-2 pb-2">
      {audioTracks().length > 1 && <Choice id="trailer-audio" label={t("details.trailerAudio")}
        width={Math.min(208, (viewerWidth() - 24) / 2)} value={audioTrack()}
        options={Object.fromEntries(audioTracks().map(track => [track.id, track.original ? t("details.trailerOriginal") :
          track.description ? t("details.trailerDescription", { language: trackLanguage(track.language) }) : trackLanguage(track.language)]))}
        change={value => {
          if (value === audioTrack()) return;
          audioPreference = value;
          void load(source());
        }} />}
      {captions().length > 1 && <Choice id="trailer-cc" label={t("details.trailerCaptions")}
        width={Math.min(208, (viewerWidth() - 24) / 2)} value={captionTrack() === "off" ? preferredCaption()?.id ?? "" : captionTrack()}
        options={Object.fromEntries(captions().map(track => [track.id, "CC · " + trackLanguage(track.language)]))}
        change={chooseCaption} />}
    </View>}
    {!fullscreen() && p.copied === "failed" && <Text role="alert" class="text-sm text-destructive text-center pb-2">{t("details.copyFailed")}</Text>}
  </Dialog>;
}

function Trailers(p: { items: Trailer[]; screenshots: string[] }) {
  const cache: ManifestCache = new Map();
  const current = signal(-1);
  const offset = signal(0);
  const width = signal(0);
  const visible = (i: number) => {
    const x = i * (thumbWidth() + 8) - offset();
    return current() < 0 && x < width() && x + thumbWidth() > 0;
  };
  const title = (i: number) => p.items[i].caption || t("details.trailerTitle", { number: i + 1 });
  const copied = signal("");
  let copying: AbortController | undefined;
  cleanup(() => copying?.abort());
  async function copy(url: string, probe = false) {
    copying?.abort();
    if (probe && trailerFallback(url)) {
      copied.set("");
      const request = new AbortController();
      copying = request;
      const result = await manifest(url, cache, request.signal);
      if (request.signal.aborted) return;
      if (!result) return copied.set("failed");
      url = result.url;
    }
    try {
      copied.set(await Clipboard.writeText(url) === "failed" ? "failed" : url);
    } catch { copied.set("failed"); }
  }
  return <View class="gap-2">
    <Heading text={t("details.trailer", { count: p.items.length })} />
    <Scroll testID="trailers" horizontal class="w-full" contentClass="flex-row gap-2 pb-2"
        onLayout={e => width.set(e.bounds.size.width)} onScroll={e => offset.set(e.offset.x)}>
      {p.items.map((item, i) => {
        const playable = playbackSources(item)[0];
        const url = playable || item.url;
        const isCopied = () => copied() === (cache.get(url)?.url ?? url);
        const copyLabel = () => t(isCopied() ? "details.copied" : "details.copyUrl");
        return <View style={{ width: thumbWidth() }}>
          <Button testID={(playable ? "play-trailer-" : "copy-trailer-") + i}
              accessibilityLabel={(playable ? t("details.playTrailer") : copyLabel()) + " · " + title(i)}
              class="rounded-md overflow-hidden bg-muted items-center justify-center hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
              style={thumbSize()} onPress={() => {
                if (playable) { copying?.abort(); copied.set(""); current.set(i); }
                else copy(url);
              }}>
            <TrailerPreview item={item} index={i} visible={visible(i)} cache={cache} fallback={p.screenshots[i] ?? p.screenshots[0]} />
            <View class="rounded-full bg-scrim/75 items-center justify-center flex-row gap-1 h-10 px-2.5">
              <Icon name={playable ? "play" : "copy"} size={20} color={ink} />
              {!playable && <Text class="text-xs text-foreground">{copyLabel()}</Text>}
            </View>
          </Button>
          <View class="flex-row items-center min-h-10">
            <Text class="flex-1 text-sm text-foreground line-clamp-2">{title(i)}</Text>
            {!!playable && <Action id={"copy-trailer-" + i} flat iconOnly icon={isCopied() ? "check" : "copy"}
              label={copyLabel()} hint={copyLabel() + " · " + title(i)} tap={() => copy(url, true)} />}
          </View>
        </View>;
      })}
    </Scroll>
    {copied() === "failed" && <Caption text={t("details.copyFailed")} />}
    {current() >= 0 && <TrailerPlayer title={title(current())} item={p.items[current()]} cache={cache}
      close={() => { copying?.abort(); current.set(-1); }} copy={copy} copied={copied()} />}
  </View>;
}

export function StoreMedia(p: { media: Resource<Media | undefined> }) {
  const media = p.media;
  const expanded = signal(false);
  const description = () => media()?.description ?? "";
  const website = () => media()?.website;
  const preview = computed(() => Array.from(description().split("\n", 4).join("\n")).slice(0, compact() ? 120 : 180).join("").trimEnd());
  const long = () => preview().length < description().length;
  const facts = () => media()?.features.length || media()?.ageRating;
  return <View class={media.loading() || media.error() || facts() || description() || website() || media()?.screenshots.length || media()?.trailers.length ? "gap-3" : "hidden"}>
    {media.loading() ? <Caption text={t("details.mediaLoading")} /> : media.error() ? <View class="flex-row gap-3 items-center">
      <Caption text={t("details.mediaFailed")} />
      <Action id="media-retry" label={t("details.retry")} tap={() => media.refetch()} />
    </View> : <View class="gap-3">
      {!!facts() && <StoreFacts media={media()!} />}
      {!!(description() || website()) && <View class="gap-2">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          {!!description() && <Heading text={t("details.description")} />}
          {website() && <Action id="official-website" label={t("details.officialWebsite")} icon="globe"
            hint={t("details.officialWebsite") + " · " + website()} tap={() => attempt(() => openUrl(website()!))} />}
        </View>
        {!!description() && <Text testID="game-description" class="text-sm text-secondary-foreground"
          style={{ lineHeight: 22 }}>{long() && !expanded() ? preview() + "…" : description()}</Text>}
        {long() && <View class="items-start">
          <Action id="description-toggle" flat label={t(expanded() ? "details.less" : "details.more")} tap={() => expanded.set(!expanded())} />
        </View>}
      </View>}
      {!!media()?.screenshots.length && <Gallery urls={media()!.screenshots} />}
      {!!media()?.trailers.length && <Trailers items={media()!.trailers} screenshots={media()!.screenshots} />}
    </View>}
  </View>;
}
