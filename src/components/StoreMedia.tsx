import { cleanup, Clipboard, computed, Image, locale, openUrl, platform, type Resource, safeArea, Scroll, type ScrollRef, signal, Text, Video, type VideoRef, View, windowSize } from "nsh";
import { Button, createNavStack, Dialog, NavPage, NavStack, Slider } from "nsh/base";
import { currentWindow, type WindowMode } from "nsh/desktop";
import { t } from "nsh/i18n";
import { TrailerPlaylist, type StoreMedia as Media, type Trailer, type TrailerQuality } from "xbox-native";
import { StoreFacts } from "./StoreFacts";
import { fmtPct, fmtRatio } from "../core/i18n.js";
import { firstAvailableUrl, storeImage as sized } from "../core/urls";
import { attempt } from "../store";
import { Action, Caption, Choice, compact, Heading, Icon, ink } from "../ui/controls";

const availableWidth = () => windowSize().width - 2 * Math.max(8, safeArea().left, safeArea().right);
const viewerWidth = () => Math.min(1600, availableWidth());
const thumbWidth = () => compact() ? 144 : 192;
const thumbSize = () => ({ width: thumbWidth(), height: thumbWidth() * 9 / 16 });
const videoCdn = "https://cdn.trailers.xboxservices.com/";
const dynamicMedia = "https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/";
const availableHeight = (bars: number) => Math.max(0,
  windowSize().height - 2 * Math.max(16, safeArea().top, safeArea().bottom) - bars);
const viewerHeight = (bars: number, width = viewerWidth()) => Math.max(0, Math.min(width * 9 / 16, availableHeight(bars)));

export function ImageViewer(p: { kind: "cover" | "screenshot"; urls: string[]; initial: number; label: (i: number) => string; close: () => void }) {
  const current = signal(p.initial);
  const source = signal(p.urls[p.initial] ?? "");
  const resolution = signal("");
  const zoom = signal(1);
  const maxZoom = 4;
  let scroll: ScrollRef | undefined;
  const id = (part: string) => p.kind + "-" + part;
  const label = () => p.label(current());
  const width = () => p.kind === "cover" ? Math.min(720, availableWidth()) : availableWidth();
  const height = () => p.kind === "cover" ? availableHeight(112) : viewerHeight(112, width());
  function zoomTo(scale: number) {
    const next = Math.min(maxZoom, Math.max(1, scale));
    zoom.set(next);
    scroll?.zoomTo({ scale: next, animated: false });
  }
  function select(index: number) {
    zoomTo(1);
    resolution.set("");
    source.set(p.urls[index] ?? "");
    current.set(index);
  }
  function failed() {
    const fallback = sized(source(), compact() ? 1280 : 1920);
    resolution.set("");
    if (fallback === source()) zoomTo(1);
    source.set(fallback === source() ? "" : fallback);
  }
  return <Dialog testID={id("viewer")} animation="fade" accessibilityLabel={label()}
      onOpenChange={e => { if (!e.open) p.close(); }} backdropClass="bg-scrim/95"
      class="m-auto bg-background rounded-xl overflow-hidden" style={{ width: width() }}>
    <View style={{ height: height() }}>
      <Scroll testID={id("image-scroll")} ref={node => { scroll = node; }} maximumZoomScale={maxZoom} bouncesZoom={false}
          class="w-full h-full" onScroll={e => zoom.set(e.zoomScale)}>
        <View style={{ width: width(), height: height() }}>
          {!resolution() && <Image testID={id("preview")} src={sized(p.urls[current()], 400)}
            class="absolute inset-0 w-full h-full" style={{ objectFit: "contain" }} />}
          {!!source() && <Image testID={id("full")} src={source()} accessibilityLabel={label()}
            class="w-full h-full" style={{ objectFit: "contain" }} onError={failed}
            onLoad={e => resolution.set(e.size.width + " × " + e.size.height)} />}
        </View>
      </Scroll>
      {!source() && <View class="absolute inset-0 items-center justify-center">
        <Action id={id("retry")} label={t("details.retry")} tap={() => select(current())} />
      </View>}
      {!!source() && !resolution() && <Text role="status" class="absolute bottom-3 self-center text-sm text-foreground bg-scrim/75 rounded-md p-2"
          style={{ pointerEvents: "none" }}>{t("details.mediaLoading")}</Text>}
    </View>
    <View class="flex-row items-center justify-center gap-2 pt-1">
      <Action id={id("zoom-out")} label="−" hint={t("details.zoomOut")} flat disabled={zoom() <= 1} tap={() => zoomTo(zoom() - 0.5)} />
      <Text class="w-14 text-sm text-muted-foreground text-center">{fmtPct(Math.round(zoom() * 100))}</Text>
      <Action id={id("zoom-in")} label="+" hint={t("details.zoomIn")} flat disabled={!source() || zoom() >= maxZoom} tap={() => zoomTo(zoom() + 0.5)} />
    </View>
    <View class="flex-row items-center justify-between gap-1 px-2 py-2">
      <Text class="flex-1 line-clamp-1 text-sm text-muted-foreground">{p.kind === "screenshot" && compact() ? fmtRatio(current() + 1, p.urls.length) :
        label() + (resolution() && !compact() ? "  ·  " + resolution() : "")}</Text>
      {p.urls.length > 1 && <View class="flex-row gap-1">
        <Action id={id("previous")} label={t("details.previous")} tap={() => select((current() + p.urls.length - 1) % p.urls.length)} />
        <Action id={id("next")} label={t("details.next")} tap={() => select((current() + 1) % p.urls.length)} />
      </View>}
      <Action id={id("close")} flat iconOnly icon="close" label={t("common.close")} tap={p.close} />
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
        <Image src={sized(url, 400)} class="absolute inset-0 w-full h-full" style={{ objectFit: "cover" }} />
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
    {poster() ? <Image testID={"trailer-poster-" + p.index} class="w-full h-full" src={sized(poster()!, 400)}
      style={{ objectFit: "cover" }} onError={() => failed.set(true)} /> :
      <View class="w-full h-full">
        {!!p.fallback && <Image testID={"trailer-fallback-" + p.index} class="w-full h-full"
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
  const loading = signal(true);
  const tracks = signal<TrailerQuality[]>([]);
  const mp4s = signal<string[]>([]);
  const quality = signal("auto");
  const selected = computed(() => tracks().find(track => track.height + "p" === quality()));
  const options = computed(() => ({
    ...Object.fromEntries(tracks().map(track => [track.height + "p", track.height + "p"])),
    auto: t("details.qualityAuto"),
  }));
  const autoUrl = () => mp4s()[0] ?? resolved();
  const playbackUrl = () => selected()?.source ?? autoUrl();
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
  let player: VideoRef | undefined;
  let position = 0;
  let resume = 0;
  let preference = "";
  let playlist: TrailerPlaylist | undefined;
  let request: AbortController | undefined;
  function release() {
    cancelAnimationFrame(frame);
    request?.abort();
    playlist?.dispose();
    playlist = undefined;
  }
  cleanup(release);
  async function load(url: string, fallbackOnly = false) {
    const switching = !!request;
    release();
    mounted.set(false);
    loading.set(true);
    status.set(t("details.trailerLoading"));
    tracks.set([]);
    mp4s.set([]);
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
          const opened = await TrailerPlaylist.open(result.url, result.text);
          if (controller.signal.aborted) return opened.dispose();
          const choices = opened.tracks();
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
          }
        } catch { /* The native player can still open the resolved master. */ }
      }
    }
    if (controller.signal.aborted) return;
    const best = tracks()[0];
    quality.set(preference in options() ? preference : best ? best.height + "p" : "auto");
    loading.set(false);
    if (switching) replay(true);
    else mounted.set(true);
  }
  void load(source());
  function replay(keepPosition = false) {
    // A stalled native seek can ignore further seek calls. Reopen the source on a fresh player.
    resume = keepPosition ? position : 0;
    if (!keepPosition) position = 0;
    mounted.set(false);
    status.set(t("details.trailerLoading"));
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => mounted.set(true));
  }
  function switchSource() {
    canFallback = false;
    void load(other());
  }
  function failed() {
    if (!mounted()) return;
    if (selected() || mp4s().length) {
      const failedUrl = playbackUrl();
      replay(true);
      mp4s.set(mp4s().filter(url => url !== failedUrl));
      quality.set("auto");
      return;
    }
    p.cache.delete(source());
    if (resolved() === source() && trailerFallback(source())) return void load(source(), true);
    if (canFallback) return switchSource();
    mounted.set(false);
    status.set(t("details.trailerFailed"));
  }
  return <Dialog testID="trailer-viewer" animation="fade" accessibilityLabel={p.title}
      closeOnEscape={false} onCancel={() => fullscreen() ? exitFullscreen() : p.close()}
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
      <Action id="trailer-close" flat iconOnly icon="close" label={t("common.close")} tap={p.close} />
    </View>}
    <View class="bg-scrim items-center justify-center" style={{ height: fullscreen() ? "100%" : viewerHeight(viewerWidth() < 340 ? 164 : 120) }}>
      {mounted() && <Video testID="trailer-video" accessibilityLabel={p.title} class="w-full h-full" ref={node => { player = node; }}
        style={{ objectFit: platform.os === "android" && fullscreen() ? "cover" : "contain" }}
        src={playbackUrl()} poster={p.item.poster ? sized(p.item.poster, 400) : undefined} controls
        volume={volume() / 100} muted={volume() === 0}
        onLoad={e => {
          // Media Foundation can advance an audio-only stream without reporting a playback error.
          if (platform.os === "windows" && !e.size.width && !e.size.height) return failed();
          if (resume > 0 && resume < e.duration) player?.seek(resume);
          resume = 0;
          status.set("");
        }}
        onProgress={e => {
          position = e.currentTime;
          if (status() && position > 0 && position < e.duration) status.set("");
        }}
        onBuffer={e => status.set(e.isBuffering ? t("details.trailerBuffering") : "")}
        onEnd={() => { position = 0; status.set(t("details.trailerEnded")); }}
        onError={failed} />}
      {!!status() && <View style={{ pointerEvents: "none" }} class="absolute inset-0 items-center justify-center px-4">
        <Text role="status" class="text-sm text-center text-foreground bg-background/90 rounded-md p-3">{status()}</Text>
      </View>}
      <View class="absolute bg-scrim/75 rounded-md"
          style={{ top: fullscreen() ? safeArea().top + 8 : 8, right: fullscreen() ? safeArea().right + 8 : 8 }}>
        <Action id="trailer-fullscreen" flat iconOnly icon={fullscreen() ? "exitFullscreen" : "fullscreen"}
          label={t(fullscreen() ? "details.exitFullscreen" : "details.fullscreen")} tap={toggleFullscreen} />
      </View>
    </View>
    {!fullscreen() && <View class="flex-row flex-wrap justify-center gap-2 p-2">
      <Action id="trailer-replay" icon="sync" iconOnly={small()} disabled={loading()} label={t("details.replayTrailer")}
        tap={() => mounted() ? replay() : void load(source())} />
      {tracks().length > 0 && <Choice id="trailer-quality" label={t("details.quality")} width={108}
        value={quality()} options={options()} change={value => {
          if (value === quality()) return;
          replay(true);
          preference = value;
          quality.set(value);
        }} />}
      {sources.length > 1 && <Action id="trailer-switch" tap={switchSource}
        hint={t("details.switchSource") + " " + switchLabel()}
        label={small() ? switchLabel() : t("details.switchSource") + " " + switchLabel()} />}
      <Action id="trailer-copy" icon={p.copied === copyUrl() ? "check" : "copy"} iconOnly={small()} disabled={loading()}
        label={copyLabel()} tap={() => p.copy(copyUrl(), !mounted() && !selected())} />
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
