import { streamInputScript } from "./streaming-input.ts";

export const betterXcloudVersion = "6.7.14-beta";
export type EnhancementState = { status: "ready" | "unsupported" | "failed"; playing: boolean; consoles: boolean };

export function enhancementMessage(raw: string): EnhancementState | undefined {
  if (raw.length > 512) return;
  try {
    const data = JSON.parse(raw);
    if (data?.channel === "xbox-library-enhancements" && ["ready", "unsupported", "failed"].includes(data.status) &&
        typeof data.playing === "boolean" && typeof data.consoles === "boolean") {
      return { status: data.status, playing: data.playing, consoles: data.consoles };
    }
  } catch { }
}

export function screenshotFailureMessage(raw: string) {
  if (raw.length > 256) return false;
  try {
    const data = JSON.parse(raw);
    return data?.channel === "xbox-library-screenshot" && data.type === "failed";
  } catch { return false; }
}

export function betterXcloudScript(source: string) {
  const patches: [string, string, number][] = [
    ["document.documentElement.appendChild($style)", "appendStyle($style)", 2],
    ["let preferredRegion = getPreferredServerRegion();", "let preferredRegion = null;", 1],
    ['{pref: "server.region",multiLines: !0},', "", 1],
    // Local preferences can be edited before login; Xbox still authorizes every streaming session.
    ["this.renderFullSettings = STATES.supportedRegion && STATES.isSignedIn", "this.renderFullSettings = true", 1],
    // Preserve the captured Blob while producing Android-compatible data URL downloads.
    ["$canvas.toBlob((blob) => {if (!blob) return;let now = +new Date, $download = this.$download;$download.download = `${currentStream.titleSlug}-${now}.png`, $download.href = URL.createObjectURL(blob), $download.click(), URL.revokeObjectURL($download.href), $download.href = \"\", $download.download = \"\", canvasContext.clearRect(0, 0, $canvas.width, $canvas.height), callback && callback();}, \"image/png\");", "try {$canvas.toBlob((blob) => {canvasContext.clearRect(0, 0, $canvas.width, $canvas.height);downloadScreenshot(blob, `${currentStream.titleSlug}-${+new Date}.png`, callback);}, \"image/png\");} catch (_) {canvasContext.clearRect(0, 0, $canvas.width, $canvas.height);screenshotFailed();}", 1],
    // Failed initialization must be retryable on the next server-ready event or user action.
    ["initialize() {if (this.isInitialized) return;this.isInitialized = !0, this.requestXhomeToken(() => {this.getConsolesList(() => {BxLogger.info(this.LOG_TAG, \"Consoles\", this.consoles), STATES.supportedRegion && HeaderSection.getInstance().showRemotePlayButton(), BxEvent.dispatch(window, BxEvent.REMOTE_PLAY_READY);});});}", "initialize() {if (this.isInitialized) return;this.isInitialized = !0;try {this.requestXhomeToken(() => {this.getConsolesList(() => {BxLogger.info(this.LOG_TAG, \"Consoles\", this.consoles), STATES.supportedRegion && HeaderSection.getInstance().showRemotePlayButton(), BxEvent.dispatch(window, BxEvent.REMOTE_PLAY_READY);}).catch((error) => remotePlayFailed(this, error));});} catch (error) {remotePlayFailed(this, error);}}", 1],
    ["if (!GSSV_TOKEN) {console.error(\"xHome: Could not get GSSV_TOKEN\");return;}", "if (!GSSV_TOKEN) {remotePlayFailed(this, new Error(\"xHome: Could not get GSSV_TOKEN\"));return;}", 1],
    ["fetch(request).then((resp) => resp.json()).then((json) => {this.regions = json.offeringSettings.regions, this.XHOME_TOKEN = json.gsToken, callback();});", "fetch(request).then((resp) => {if (!resp.ok) throw new Error(\"xHome login failed\");return resp.json();}).then((json) => {if (!json || typeof json.gsToken !== \"string\" || !json.gsToken || (!Array.isArray(json.offeringSettings?.regions) || json.offeringSettings.regions.length === 0)) throw new Error(\"Invalid xHome login response\");this.regions = json.offeringSettings.regions, this.XHOME_TOKEN = json.gsToken, callback();}).catch((error) => remotePlayFailed(this, error));", 1],
    ["this.regions.sort((a, b) => {return a.isDefault ? -1 : 0;});", "let remoteListFailed = !1;this.regions.sort((a, b) => {return a.isDefault ? -1 : 0;});", 1],
    ["let request = new Request(`${region.baseUri}/v6/servers/home?mr=50`, options), json = await (await fetch(request)).json();", "let request = new Request(`${region.baseUri}/v6/servers/home?mr=50`, options), response = await fetch(request);if (!response.ok) throw new Error(\"xHome console request failed\");let json = await response.json();if (!Array.isArray(json?.results)) throw new Error(\"Invalid xHome console list\");", 1],
    ["} catch (e) {}if (!STATES.remotePlay.server) this.consoles = [];callback();}", "} catch (error) {remoteListFailed = !0;}if (!STATES.remotePlay.server) {if (remoteListFailed) {remotePlayFailed(this, new Error(\"xHome console list unavailable\"));return;}this.consoles = [];}callback();}", 1],
    ["resetXcloudGamepads() {let index = getStreamPref(\"mkb.p1.slot\") - 1;this.xCloudGamepad = generateVirtualControllerMapping(0, {GamepadIndex: getStreamPref(\"localCoOp.enabled\") ? index : 0,Dirty: !0}), this.VIRTUAL_GAMEPAD.index = index;}", "resetXcloudGamepads() {clearTimeout(this.wheelStoppedTimeoutId);clearTimeout(this.detectMouseStoppedTimeoutId);this.wheelStoppedTimeoutId = this.detectMouseStoppedTimeoutId = this.prevWheelCode = null;this.LEFT_STICK_X.length = this.LEFT_STICK_Y.length = this.RIGHT_STICK_X.length = this.RIGHT_STICK_Y.length = 0;if (this.VIRTUAL_GAMEPAD.connected) try {window.BX_EXPOSED.inputChannel?.sendGamepadInput(performance.now(), [generateVirtualControllerMapping(0, {GamepadIndex: this.xCloudGamepad.GamepadIndex, Dirty: !0})]);} catch (_) {}let index = getStreamPref(\"mkb.p1.slot\") - 1;this.xCloudGamepad = generateVirtualControllerMapping(0, {GamepadIndex: getStreamPref(\"localCoOp.enabled\") ? index : 0,Dirty: !0}), this.VIRTUAL_GAMEPAD.index = index;}", 1],
    ["if (virtualGamepad.connected) this.resetXcloudGamepads(), virtualGamepad.connected = !1", "this.resetXcloudGamepads();if (virtualGamepad.connected) virtualGamepad.connected = !1", 1],
  ];
  for (const [before, after, count] of patches) {
    if (source.split(before).length !== count + 1) throw new Error("Better xCloud bundle does not match its adapter");
    source = source.split(before).join(after);
  }
  return String.raw`
(function () {
  if (window.top !== window || location.protocol !== "https:" ||
      !["www.xbox.com", "play.xbox.com"].includes(location.hostname) || window.__xboxLibraryEnhancements) return;
  const publish = (status, playing = false, consoles = false) => {
    try { window.nsh.postMessage(JSON.stringify({ channel: "xbox-library-enhancements", status, playing, consoles })); } catch (_) {}
  };
  const legacy = location.hostname === "www.xbox.com" && /^\/[a-z]{2}-[a-z]{2}\/play(?:\/|$)/i.test(location.pathname);
  const auth = location.hostname === "www.xbox.com" && /^\/[a-z]{2}-[a-z]{2}\/auth\/msa$/i.test(location.pathname);
  if (!legacy && !auth) {
    if (location.hostname === "play.xbox.com" && !location.pathname.startsWith("/migration/")) {
      window.__xboxLibraryEnhancements = { report: () => publish("unsupported") };
    }
    return;
  }
  if (document.readyState !== "loading") {
    window.__xboxLibraryEnhancements = { report: () => publish("unsupported") };
    publish("unsupported");
    return;
  }
  function appendStyle(style) {
    if (document.documentElement) return document.documentElement.appendChild(style);
    const observer = new MutationObserver(() => {
      if (document.documentElement) { document.documentElement.appendChild(style); observer.disconnect(); }
    });
    observer.observe(document, { childList: true });
    window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
  }
  window.BX_FLAGS = { CheckForUpdate: false };
  try {
` + source + streamInputScript + String.raw`
    function remotePlayFailed(manager, error) {
      manager.isInitialized = false;
      try { console.error("xHome: Could not initialize", error); } catch (_) {}
      try { window.dispatchEvent(new Event("bx-remote-play-failed")); } catch (_) {}
    }
    function screenshotFailed() {
      try { window.nsh.postMessage(JSON.stringify({ channel: "xbox-library-screenshot", type: "failed" })); } catch (_) {}
      try { Toast.show(t("take-screenshot"), "❌", { instant: true }); } catch (_) {}
    }
    function downloadScreenshot(blob, filename, callback) {
      if (!blob) return screenshotFailed();
      let finished = false;
      const fail = () => { if (!finished) { finished = true; screenshotFailed(); } };
      try {
        const reader = new FileReader();
        reader.onerror = reader.onabort = fail;
        reader.onload = () => {
          if (finished) return;
          try {
            if (typeof reader.result !== "string" || !reader.result.startsWith("data:image/png;base64,")) throw new Error("image");
            const link = document.createElement("a");
            link.download = filename;
            link.href = reader.result;
            link.click();
          } catch (_) { fail(); return; }
          finished = true;
          if (callback) callback();
        };
        reader.readAsDataURL(blob);
      } catch (_) { fail(); }
    }
    let openConsolesWhenReady = false;
    const report = () => publish("ready", STATES.isPlaying === true,
      Array.isArray(RemotePlayManager.getInstance()?.getConsoles()));
    window.__xboxLibraryEnhancements = {
      report,
      settings: () => SettingsDialog.getInstance().show(),
      screenshot: () => { if (STATES.isPlaying) ScreenshotManager.getInstance().takeScreenshot(); },
      consoles: () => {
        const manager = RemotePlayManager.getInstance();
        if (!manager) return;
        if (Array.isArray(manager.getConsoles())) { manager.togglePopup(); return; }
        openConsolesWhenReady = true;
        try { Toast.show(t("getting-consoles-list"), "", { instant: true }); } catch (_) {}
        manager.initialize();
      },
    };
    BxEventBus.Stream.on("state.playing", report);
    BxEventBus.Stream.on("state.stopped", report);
    window.addEventListener("bx-remote-play-ready", () => {
      report();
      if (openConsolesWhenReady) {
        openConsolesWhenReady = false;
        const manager = RemotePlayManager.getInstance();
        if (Array.isArray(manager?.getConsoles())) manager.togglePopup();
      }
    });
    window.addEventListener("bx-remote-play-failed", () => {
      if (!openConsolesWhenReady) return;
      openConsolesWhenReady = false;
      try { Toast.show(t("getting-consoles-list"), "❌", { instant: true }); } catch (_) {}
    });
    BxEventBus.Script.on("xcloud.server", ({ status }) => {
      if (status === "ready") RemotePlayManager.getInstance()?.initialize();
    });
    document.addEventListener("DOMContentLoaded", report, { once: true });
  } catch (_) {
    if (!auth) {
      window.__xboxLibraryEnhancements = { report: () => publish("failed") };
      publish("failed");
    }
  }
})();`;
}
