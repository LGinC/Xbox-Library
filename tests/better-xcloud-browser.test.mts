import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { betterXcloudScript, betterXcloudVersion, enhancementMessage, screenshotFailureMessage } from "../src/services/better-xcloud.ts";
import { enhancedStreamUrl } from "../src/services/streaming.ts";

const source = readFileSync(new URL("../src/assets/better-xcloud.user.js", import.meta.url), "utf8");
const metadata = JSON.parse(readFileSync(new URL("../src/assets/better-xcloud-source.json", import.meta.url), "utf8"));
const screenshotAnchor = "$canvas.toBlob((blob) => {if (!blob) return;let now = +new Date, $download = this.$download;$download.download = `${currentStream.titleSlug}-${now}.png`, $download.href = URL.createObjectURL(blob), $download.click(), URL.revokeObjectURL($download.href), $download.href = \"\", $download.download = \"\", canvasContext.clearRect(0, 0, $canvas.width, $canvas.height), callback && callback();}, \"image/png\");";
const screenshotClass = source.slice(source.indexOf("class ScreenshotManager {"), source.indexOf("\nclass RendererShortcut", source.indexOf("class ScreenshotManager {")));
const remoteClass = source.slice(source.indexOf("class RemotePlayManager {"), source.indexOf("\nclass GuideMenu", source.indexOf("class RemotePlayManager {")));
const controllerClass = source.slice(source.indexOf("class EmulatedMkbHandler "), source.indexOf("\nclass StreamSettings", source.indexOf("class EmulatedMkbHandler ")));
const remoteInitAnchor = "initialize() {if (this.isInitialized) return;this.isInitialized = !0, this.requestXhomeToken(() => {this.getConsolesList(() => {BxLogger.info(this.LOG_TAG, \"Consoles\", this.consoles), STATES.supportedRegion && HeaderSection.getInstance().showRemotePlayButton(), BxEvent.dispatch(window, BxEvent.REMOTE_PLAY_READY);});});}";
const missingTokenAnchor = "if (!GSSV_TOKEN) {console.error(\"xHome: Could not get GSSV_TOKEN\");return;}";
const remoteFetchAnchor = "fetch(request).then((resp) => resp.json()).then((json) => {this.regions = json.offeringSettings.regions, this.XHOME_TOKEN = json.gsToken, callback();});";
const remoteRegionsAnchor = "this.regions.sort((a, b) => {return a.isDefault ? -1 : 0;});";
const remoteListFetchAnchor = "let request = new Request(`${region.baseUri}/v6/servers/home?mr=50`, options), json = await (await fetch(request)).json();";
const remoteListEndAnchor = "} catch (e) {}if (!STATES.remotePlay.server) this.consoles = [];callback();}";
const controllerResetAnchor = "resetXcloudGamepads() {let index = getStreamPref(\"mkb.p1.slot\") - 1;this.xCloudGamepad = generateVirtualControllerMapping(0, {GamepadIndex: getStreamPref(\"localCoOp.enabled\") ? index : 0,Dirty: !0}), this.VIRTUAL_GAMEPAD.index = index;}";
const controllerStopAnchor = "if (virtualGamepad.connected) this.resetXcloudGamepads(), virtualGamepad.connected = !1";
const anchors = [
  ["document.documentElement.appendChild($style)", 2],
  ["let preferredRegion = getPreferredServerRegion();", 1],
  ['{pref: "server.region",multiLines: !0},', 1],
  ["this.renderFullSettings = STATES.supportedRegion && STATES.isSignedIn", 1],
  [screenshotAnchor, 1],
  [remoteInitAnchor, 1],
  [missingTokenAnchor, 1],
  [remoteFetchAnchor, 1],
  [remoteRegionsAnchor, 1],
  [remoteListFetchAnchor, 1],
  [remoteListEndAnchor, 1],
  [controllerResetAnchor, 1],
  [controllerStopAnchor, 1],
];

test("pinned bundle matches its metadata and all adapter patches compile", () => {
  assert.equal(metadata.repository, "https://github.com/redphx/better-xcloud");
  assert.equal(metadata.revision, "ea4d19f2800cee9cfa387a0c9c37b3711cf208c7");
  assert.equal(metadata.version, betterXcloudVersion);
  assert.equal(metadata.script, "better-xcloud.user.js");
  assert.equal(metadata.sha256, "0e6a4794c7c11a760b367c40761fa1ed8c61c59565f9150b61c0b64ec130937c");
  assert.equal(createHash("sha256").update(source).digest("hex"), metadata.sha256);
  assert.match(source, new RegExp(`@version\\s+${betterXcloudVersion.replaceAll(".", "\\.")}`));
  const adapted = betterXcloudScript(source);
  for (const [anchor, count] of anchors) {
    assert.equal(source.split(anchor).length - 1, count);
    if (anchor === remoteRegionsAnchor) assert.ok(adapted.includes("let remoteListFailed = !1;" + anchor));
    else assert.equal(adapted.includes(anchor), false);
  }
  assert.doesNotThrow(() => new Function("window", "document", "location", "MutationObserver", adapted));
});

test("adapter rejects missing and duplicated upstream patch anchors", () => {
  for (const [anchor] of anchors) {
    assert.throws(() => betterXcloudScript(source.replace(anchor, "unexpected upstream change")), /bundle does not match/);
    assert.throws(() => betterXcloudScript(source + "\n" + anchor), /bundle does not match/);
  }
});

test("enhancement messages accept only bounded known states and booleans", () => {
  for (const status of ["ready", "unsupported", "failed"]) {
    const message = { channel: "xbox-library-enhancements", status, playing: true, consoles: false, token: "private-token" };
    assert.deepEqual(enhancementMessage(JSON.stringify(message)), { status, playing: true, consoles: false });
  }
  const valid = { channel: "xbox-library-enhancements", status: "ready", playing: false, consoles: true, padding: "" };
  const length = JSON.stringify(valid).length;
  assert.equal(enhancementMessage(JSON.stringify({ ...valid, padding: "x".repeat(512 - length) }))?.status, "ready");
  assert.equal(enhancementMessage(JSON.stringify({ ...valid, padding: "x".repeat(513 - length) })), undefined);
  for (const invalid of [
    "{", "null", "[]", JSON.stringify({ ...valid, channel: "other" }),
    JSON.stringify({ ...valid, status: "unknown" }), JSON.stringify({ ...valid, status: null }),
    JSON.stringify({ ...valid, playing: "true" }), JSON.stringify({ ...valid, consoles: 1 }),
    JSON.stringify({ ...valid, playing: null }), JSON.stringify({ ...valid, consoles: null }),
  ]) assert.equal(enhancementMessage(invalid), undefined);
});

test("enhanced URL only retains valid Xbox product IDs", () => {
  const root = "https://play.xbox.com/migration/clear?returnUrl=https%3A%2F%2Fwww.xbox.com%2Fplay";
  assert.equal(enhancedStreamUrl(), root);
  assert.equal(enhancedStreamUrl("9NBLGGH4R315"), root + "%2Fgames%2F9NBLGGH4R315");
  for (const invalid of ["9nBLGGH4R315", "9NBLGGH4R31", "9NBLGGH4R315/other", "9NBLGGH4R315?token=x", " 9NBLGGH4R315"]) {
    assert.equal(enhancedStreamUrl(invalid), root);
  }
});

const fixture = `
window.fixtureStarted = true;
const $style = { name: "style" };
document.documentElement.appendChild($style);
document.documentElement.appendChild($style);
let preferredRegion = getPreferredServerRegion();
window.fixtureRegion = preferredRegion;
const options = [{pref: "server.region",multiLines: !0},];
window.fixtureOptions = options.length;
if (false) { ${screenshotClass} ${remoteClass} ${controllerClass} }
const STATES = window.fixtureState;
const dialog = { configure() { this.renderFullSettings = STATES.supportedRegion && STATES.isSignedIn; } };
dialog.configure();
window.fixtureFullSettings = dialog.renderFullSettings;
const RemotePlayManager = { getInstance: () => window.fixtureManager };
const MkbMappingPresetsTable = { getInstance: () => ({getAll: async () => ({})}) };
const StreamSettings = {};
class EmulatedMkbHandler {
  resetXcloudGamepads() {}
  pressButton() {}
  handleMouseMove() {}
  updateStick() {}
}
const SettingsDialog = { getInstance: () => ({ show: () => window.fixtureActions.push("settings") }) };
const Toast = { show: (...args) => window.fixtureToasts.push(args) };
const t = key => key;
const ScreenshotManager = { getInstance: () => ({ takeScreenshot: () => window.fixtureActions.push("screenshot") }) };
const BxEventBus = {
  Stream: { on: (name, listener) => window.fixtureStreamEvents[name] = listener },
  Script: { on: (name, listener) => window.fixtureScriptEvents[name] = listener },
};
`;

function browser(page, { frame = false, ready = "loading", root = false, previous, script = fixture } = {}) {
  const messages = [], listeners = {}, documentListeners = {}, observers = [], appended = [], actions = [];
  const state = { isPlaying: false };
  const manager = {
    consoles: null,
    getConsoles() { return this.consoles; },
    togglePopup() { actions.push("consoles"); },
    initialize() { actions.push("initialize"); },
  };
  const document = {
    readyState: ready,
    documentElement: root ? { appendChild: style => appended.push(style) } : null,
    addEventListener: (name, listener) => { documentListeners[name] = listener; },
  };
  const window = {
    top: null, nsh: { postMessage: data => messages.push(data) },
    addEventListener: (name, listener) => { (listeners[name] ??= []).push(listener); },
    __xboxLibraryEnhancements: previous, fixtureState: state, fixtureManager: manager,
    fixtureActions: actions, fixtureToasts: [], fixtureStreamEvents: {}, fixtureScriptEvents: {}, privateToken: "private-token",
  };
  window.top = frame ? {} : window;
  class Observer {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  new Function("window", "document", "location", "MutationObserver", betterXcloudScript(script))(
    window, document, new URL(page), Observer,
  );
  return { window, document, documentListeners, listeners, observers, messages, appended, actions, state, manager };
}

test("frame, host, path, existing instance, and late injection guards prevent upstream execution", () => {
  const previous = { sentinel: true };
  for (const [url, options] of [
    ["https://www.xbox.com/en-US/play", { frame: true }],
    ["http://www.xbox.com/en-US/play", {}],
    ["https://example.com/en-US/play", {}],
    ["https://www.xbox.com/en-US/play-other", {}],
    ["https://play.xbox.com/migration/clear", {}],
    ["https://www.xbox.com/en-US/play", { previous }],
  ]) {
    const client = browser(url, options);
    assert.equal(client.window.fixtureStarted, undefined);
    assert.equal(client.messages.length, 0);
    assert.equal(client.window.__xboxLibraryEnhancements, options.previous);
  }
  for (const [url, ready] of [
    ["https://play.xbox.com/remoteplay?token=private-token", "loading"],
    ["https://www.xbox.com/en-US/play?token=private-token", "complete"],
  ]) {
    const client = browser(url, { ready });
    assert.equal(client.window.fixtureStarted, undefined);
    client.window.__xboxLibraryEnhancements.report();
    assert.ok(client.messages.length >= 1);
    for (const message of client.messages) {
      assert.deepEqual(enhancementMessage(message), { status: "unsupported", playing: false, consoles: false });
      assert.equal(message.includes("private-token"), false);
    }
  }
});

test("deferred styles, enhancement actions, and failure reporting are bounded", () => {
  const client = browser("https://www.xbox.com/en-US/play?token=private-token");
  assert.equal(client.window.fixtureStarted, true);
  assert.equal(client.window.fixtureRegion, null);
  assert.equal(client.window.fixtureOptions, 0);
  assert.equal(client.window.fixtureFullSettings, true);
  assert.equal(client.observers.length, 2);
  client.document.documentElement = { appendChild: style => client.appended.push(style) };
  for (const observer of client.observers) observer.callback();
  assert.equal(client.appended.length, 2);
  assert.ok(client.observers.every(observer => observer.disconnected));
  client.documentListeners.DOMContentLoaded();
  assert.deepEqual(enhancementMessage(client.messages.at(-1)), { status: "ready", playing: false, consoles: false });
  client.window.__xboxLibraryEnhancements.screenshot();
  client.window.__xboxLibraryEnhancements.consoles();
  assert.deepEqual(client.actions, ["initialize"]);
  client.actions.length = 0;
  client.state.isPlaying = true;
  client.manager.consoles = [];
  client.window.fixtureStreamEvents["state.playing"]();
  assert.deepEqual(enhancementMessage(client.messages.at(-1)), { status: "ready", playing: true, consoles: true });
  client.window.__xboxLibraryEnhancements.settings();
  client.window.__xboxLibraryEnhancements.screenshot();
  client.window.__xboxLibraryEnhancements.consoles();
  client.window.fixtureScriptEvents["xcloud.server"]({ status: "ready" });
  assert.deepEqual(client.actions, ["settings", "screenshot", "consoles", "initialize"]);
  assert.equal(client.messages.join("").includes("private-token"), false);

  const immediate = browser("https://www.xbox.com/en-US/auth/msa", { root: true });
  assert.equal(immediate.window.fixtureStarted, true);
  assert.equal(immediate.appended.length, 2);
  assert.equal(immediate.observers.length, 0);

  const cancelled = browser("https://www.xbox.com/en-US/play");
  for (const listener of cancelled.listeners.pagehide) listener();
  assert.ok(cancelled.observers.every(observer => observer.disconnected));

  const failed = browser("https://www.xbox.com/en-US/play", { script: 'throw new Error("private-token");\n' + fixture });
  assert.deepEqual(enhancementMessage(failed.messages[0]), { status: "failed", playing: false, consoles: false });
  assert.equal(failed.messages[0].includes("private-token"), false);
});


test("screenshot failure messages are bounded and type checked", () => {
  const valid = JSON.stringify({ channel: "xbox-library-screenshot", type: "failed" });
  assert.equal(screenshotFailureMessage(valid), true);
  for (const invalid of ["{", "null", "[]", JSON.stringify({ channel: "other", type: "failed" }),
    JSON.stringify({ channel: "xbox-library-screenshot", type: "started" }), valid + " ".repeat(257)]) {
    assert.equal(screenshotFailureMessage(invalid), false);
  }
});

function screenshotHarness() {
  const adapted = betterXcloudScript(source);
  const classStart = adapted.indexOf("class ScreenshotManager {");
  const classEnd = adapted.indexOf("\nclass RendererShortcut", classStart);
  const helperStart = adapted.indexOf("    function screenshotFailed() {");
  const helperEnd = adapted.indexOf("    const report =", helperStart);
  assert.ok(classStart >= 0 && classEnd > classStart && helperStart >= 0 && helperEnd > helperStart);
  const actualClass = adapted.slice(classStart, classEnd);
  const helpers = adapted.slice(helperStart, helperEnd);
  const blobs = [], readers = [], downloads = [], messages = [], toasts = [];
  const player = { isConnected: true, frame: "first", closest: () => null };
  let pixels = "";
  const context = { drawImage: p => { pixels = p.frame; }, clearRect: () => { pixels = "cleared"; } };
  const canvas = { width: 1, height: 1, getContext: () => context,
    toBlob: callback => { const frame = pixels; blobs.push(value => callback(value === undefined ? { frame } : value)); } };
  const document = { createElement: tag => {
    assert.equal(tag, "a");
    return { click() { downloads.push({ href: this.href, filename: this.download }); } };
  } };
  class Reader {
    readAsDataURL(blob) { this.blob = blob; readers.push(this); }
  }
  const win = { nsh: { postMessage: value => messages.push(value) } };
  const state = { currentStream: { titleSlug: "game", streamPlayerManager: { getPlayerElement: () => player } } };
  const make = new Function("window", "document", "FileReader", "STATES", "CE", "getGlobalPref", "HTMLCanvasElement", "AppInterface", "BxLogger", "Toast", "t",
    helpers + "\n" + actualClass + "\nreturn ScreenshotManager.getInstance();");
  const manager = make(win, document, Reader, state, tag => tag === "canvas" ? canvas : {}, () => false,
    class {}, null, { info() {} }, { show: (...args) => toasts.push(args) }, key => key);
  return { manager, player, blobs, readers, downloads, messages, toasts };
}

test("overlapping captures save their own Blob snapshots even when reads finish out of order", () => {
  const h = screenshotHarness(), callbacks = [];
  h.manager.takeScreenshot(() => callbacks.push("first"));
  h.player.frame = "second";
  h.manager.takeScreenshot(() => callbacks.push("second"));
  assert.equal(h.blobs.length, 2);
  h.blobs[0]();
  h.blobs[1]();
  assert.deepEqual(h.readers.map(reader => reader.blob.frame), ["first", "second"]);
  for (const reader of h.readers.slice().reverse()) {
    reader.result = "data:image/png;base64," + reader.blob.frame;
    reader.onload();
  }
  assert.deepEqual(h.downloads.map(item => item.href), ["data:image/png;base64,second", "data:image/png;base64,first"]);
  assert.ok(h.downloads.every(item => /^game-\d+\.png$/.test(item.filename)));
  assert.deepEqual(callbacks, ["second", "first"]);
  assert.deepEqual(h.messages, []);
});

test("capture and FileReader failures signal the native page and show a screenshot toast", () => {
  const h = screenshotHarness();
  h.manager.takeScreenshot();
  h.blobs[0](null);
  h.manager.takeScreenshot();
  h.blobs[1]();
  h.readers[0].onerror();
  h.readers[0].onabort();
  h.manager.takeScreenshot();
  h.blobs[2]();
  h.readers[1].result = "data:text/plain;base64,wrong";
  h.readers[1].onload();
  assert.equal(h.messages.length, 3);
  assert.ok(h.messages.every(screenshotFailureMessage));
  assert.equal(h.toasts.length, 3);
  assert.deepEqual(h.downloads, []);
});


function controllerHarness() {
  const adapted = betterXcloudScript(source);
  const classStart = adapted.indexOf("class EmulatedMkbHandler ");
  const classEnd = adapted.indexOf("\nclass StreamSettings", classStart);
  assert.ok(classStart >= 0 && classEnd > classStart);
  const frames = [], events = [], timers = new Map();
  let timerId = 0, failSend = false, playerSlot = 1, sendAttempts = 0;
  const window = {
    navigator: { getGamepads: () => [] },
    BX_EXPOSED: {
      inputChannel: { sendGamepadInput: (_, [gamepad]) => {
        sendAttempts++;
        if (failSend) throw new Error("channel unavailable");
        frames.push({ ...gamepad });
      } },
      toggleLocalCoOp() {},
    },
    BX_STREAM_SETTINGS: { xCloudPollingMode: "none" },
    setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    removeEventListener() {},
  };
  const make = new Function("MkbHandler", "window", "VIRTUAL_GAMEPAD_ID", "generateVirtualControllerMapping", "getStreamPref",
    "toXcloudGamepadKey", "MkbPopup", "BxLogger", "BxEvent", "Toast", "t", "performance", "clearTimeout", "document", "AppInterface", "BxEventBus",
    adapted.slice(classStart, classEnd) + "\nreturn new EmulatedMkbHandler();");
  const handler = make(class {}, window, "virtual", (_, values = {}) => ({
    A: 0, B: 0, LeftThumbXAxis: 0, LeftThumbYAxis: 0, RightThumbXAxis: 0, RightThumbYAxis: 0, ...values,
  }), key => key === "mkb.p1.slot" ? playerSlot : true, key => ({ 0: "A", 1: "B", 102: "LeftThumbXAxis", 103: "LeftThumbXAxis" })[key],
  { getInstance: () => ({ attachMkbHandler() {}, toggleVisibility() {} }) }, { info() {} },
  { dispatch: (_, name) => events.push(name) }, { show() {} }, value => value, { now: () => 1 }, id => timers.delete(id),
  { exitPointerLock() {}, removeEventListener() {} }, null, { Script: { off() {} } });
  const preset = { mapping: { KeyA: 102, KeyD: 103, KeyK: 0, ScrollUp: 1 },
    mouse: { mapTo: 2, deadzoneCounterweight: 0, sensitivityX: 1, sensitivityY: 1 } };
  handler.PRESET = preset;
  window.BX_STREAM_SETTINGS.mkbPreset = preset;
  handler.mouseDataProvider = { start() {}, stop() {}, destroy() {} };
  const key = (type, code) => handler.onKeyboardEvent({ type, code, preventDefault() {} });
  return { handler, frames, events, timers, key, failSend: value => { failSend = value; }, setSlot: value => { playerSlot = value; }, attempts: () => sendAttempts };
}

test("virtual controller releases held axes when stopped and restarted", () => {
  const h = controllerHarness();
  h.handler.start();
  h.key("keydown", "KeyA");
  assert.equal(h.frames.at(-1).LeftThumbXAxis, -1);
  h.handler.stop();
  h.handler.start();
  h.key("keydown", "KeyD");
  h.key("keyup", "KeyD");
  assert.equal(h.frames.at(-1).LeftThumbXAxis, 0);
});

test("virtual controller reset cancels pending input and sends a neutral frame once", () => {
  const h = controllerHarness();
  h.handler.start();
  h.key("keydown", "KeyK");
  h.handler.handleMouseMove({ movementX: 0.5, movementY: 0.5 });
  h.handler.handleMouseWheel({ vertical: -1, horizontal: 0 });
  assert.equal(h.timers.size, 2);
  h.handler.stop();
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.frames.at(-1), {
    A: 0, B: 0, LeftThumbXAxis: 0, LeftThumbYAxis: 0, RightThumbXAxis: 0, RightThumbYAxis: 0,
    GamepadIndex: 0, Dirty: true,
  });
  const frameCount = h.frames.length;
  h.handler.stop();
  assert.equal(h.frames.length, frameCount);
});

test("changing a virtual controller preset clears held keys and pending input", () => {
  const h = controllerHarness();
  h.handler.start();
  h.key("keydown", "KeyA");
  h.handler.handleMouseWheel({ vertical: -1, horizontal: 0 });
  h.setSlot(2);
  h.handler.refreshPresetData();
  assert.equal(h.timers.size, 0);
  assert.equal(h.frames.at(-1).LeftThumbXAxis, 0);
  assert.equal(h.frames.at(-1).GamepadIndex, 0);
  h.key("keydown", "KeyD");
  assert.equal(h.frames.at(-1).GamepadIndex, 1);
  h.key("keyup", "KeyD");
  assert.equal(h.frames.at(-1).LeftThumbXAxis, 0);
});

test("a failed neutral-frame send still disconnects the virtual controller", () => {
  const h = controllerHarness();
  h.handler.start();
  const attempts = h.attempts();
  h.failSend(true);
  assert.doesNotThrow(() => h.handler.stop());
  assert.equal(h.attempts(), attempts + 1);
  assert.deepEqual(h.events, ["gamepadconnected", "gamepaddisconnected"]);
  assert.equal(h.handler.VIRTUAL_GAMEPAD.connected, false);
});

test("destroy releases active input and cancels pending callbacks", () => {
  const h = controllerHarness();
  h.handler.initialized = true;
  h.handler.start();
  h.key("keydown", "KeyA");
  h.handler.handleMouseMove({ movementX: 0.5, movementY: 0.5 });
  h.handler.destroy();
  assert.equal(h.timers.size, 0);
  assert.equal(h.frames.at(-1).LeftThumbXAxis, 0);
  assert.equal(h.frames.at(-1).RightThumbXAxis, 0);
  assert.equal(h.handler.VIRTUAL_GAMEPAD.connected, false);
});

function remoteHarness(firstResponse = "success", regions = [
  { baseUri: "https://xhome.example", isDefault: true },
]) {
  const adapted = betterXcloudScript(source);
  const classStart = adapted.indexOf("class RemotePlayManager {");
  const classEnd = adapted.indexOf("\nclass GuideMenu", classStart);
  const helperStart = adapted.indexOf("    function remotePlayFailed(manager, error) {");
  const helperEnd = adapted.indexOf("    function screenshotFailed() {", helperStart);
  assert.ok(classStart >= 0 && classEnd > classStart && helperStart >= 0 && helperEnd > helperStart);
  const actualClass = adapted.slice(classStart, classEnd), helper = adapted.slice(helperStart, helperEnd);
  const events = [], calls = [], errors = [];
  let token = null, behavior = firstResponse, listBehavior = "success";
  const localStorage = { get length() { return 0; }, key: () => null, getItem: () => token };
  class RequestStub { constructor(url, options) { this.url = url; this.options = options; } }
  const network = async request => {
    calls.push(request.url);
    if (request.url.endsWith("/v2/login/user")) {
      if (behavior === "reject") throw new Error("offline");
      if (behavior === "http") return { ok: false };
      if (behavior === "invalid") return { ok: true, json: async () => ({ offeringSettings: {} }) };
      if (behavior === "empty-regions") return { ok: true, json: async () => ({ gsToken: "home-token", offeringSettings: { regions: [] } }) };
      return { ok: true, json: async () => ({ gsToken: "home-token", offeringSettings: { regions } }) };
    }
    const listResult = typeof listBehavior === "function" ? listBehavior(request.url) : listBehavior;
    if (listResult === "reject") throw new Error("offline");
    if (listResult === "http") return { ok: false };
    if (listResult === "invalid") return { ok: true, json: async () => ({ results: null }) };
    if (listResult === "invalid-json") return { ok: true, json: async () => { throw new Error("invalid JSON"); } };
    if (listResult === "empty") return { ok: true, json: async () => ({ results: [] }) };
    return { ok: true, json: async () => ({ results: [{ serverId: "console" }] }) };
  };
  const win = { dispatchEvent: event => events.push(event.type) };
  const state = { supportedRegion: false, remotePlay: {} };
  const make = new Function("window", "Event", "console", "localStorage", "getGlobalPref", "Request", "fetch", "STATES", "BxLogger", "BxEvent",
    helper + "\n" + actualClass + "\nreturn RemotePlayManager.getInstance();");
  const manager = make(win, class { constructor(type) { this.type = type; } }, { error: (...args) => errors.push(args) },
    localStorage, () => [], RequestStub, network, state, { info() {} },
    { REMOTE_PLAY_READY: "bx-remote-play-ready", dispatch: (_, event) => events.push(event) });
  return { manager, calls, events, errors, state, setBehavior: value => { behavior = value; },
    setListBehavior: value => { listBehavior = value; },
    setToken: () => { token = JSON.stringify({ tokens: { "http://gssv.xboxlive.com/": { token: "token" } } }); } };
}

const settleRemote = () => new Promise(resolve => setImmediate(resolve));

test("remote-play initialization can retry when the token appears", async () => {
  const h = remoteHarness();
  h.manager.initialize();
  assert.equal(h.manager.isInitialized, false);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.events, ["bx-remote-play-failed"]);
  h.setToken();
  h.manager.initialize();
  h.manager.initialize();
  await settleRemote();
  assert.equal(h.calls.length, 2);
  assert.equal(h.manager.getConsoles()[0].serverId, "console");
  assert.equal(h.events.at(-1), "bx-remote-play-ready");
  h.manager.initialize();
  assert.equal(h.calls.length, 2);
});

test("remote-play rejects failed or malformed login responses and retries only on request", async () => {
  for (const failure of ["reject", "http", "invalid", "empty-regions"]) {
    const h = remoteHarness(failure);
    h.setToken();
    h.manager.initialize();
    await settleRemote();
    assert.equal(h.manager.isInitialized, false, failure);
    assert.equal(h.calls.length, 1, failure);
    assert.deepEqual(h.events, ["bx-remote-play-failed"], failure);
    assert.equal(h.errors.length, 1, failure);
    h.setBehavior("success");
    h.manager.initialize();
    await settleRemote();
    assert.equal(h.calls.length, 3, failure);
    assert.equal(h.manager.getConsoles()[0].serverId, "console", failure);
  }
});

test("remote-play retries failed console-list requests without repeating login", async () => {
  for (const failure of ["reject", "http", "invalid", "invalid-json"]) {
    const h = remoteHarness();
    h.setToken();
    h.setListBehavior(failure);
    h.manager.initialize();
    await settleRemote();
    assert.equal(h.manager.isInitialized, false, failure);
    assert.equal(h.manager.getConsoles(), undefined, failure);
    assert.equal(h.calls.length, 2, failure);
    assert.deepEqual(h.events, ["bx-remote-play-failed"], failure);
    assert.equal(h.errors.length, 1, failure);
    h.setListBehavior("success");
    h.manager.initialize();
    await settleRemote();
    assert.equal(h.calls.length, 3, failure);
    assert.equal(h.calls.filter(url => url.endsWith("/v2/login/user")).length, 1, failure);
    assert.equal(h.manager.getConsoles()[0].serverId, "console", failure);
    assert.equal(h.events.at(-1), "bx-remote-play-ready", failure);
  }
});

test("remote-play accepts an empty console list as a completed request", async () => {
  const h = remoteHarness();
  h.setToken();
  h.setListBehavior("empty");
  h.manager.initialize();
  await settleRemote();
  assert.equal(h.manager.isInitialized, true);
  assert.deepEqual(h.manager.getConsoles(), []);
  assert.deepEqual(h.events, ["bx-remote-play-ready"]);
  h.manager.initialize();
  assert.equal(h.calls.length, 2);
});

test("remote-play falls back to another region after a console-list failure", async () => {
  const h = remoteHarness("success", [
    { baseUri: "https://xhome.example", isDefault: true },
    { baseUri: "https://backup.example", isDefault: false },
  ]);
  h.setToken();
  h.setListBehavior(url => url.startsWith("https://xhome.example/") ? "reject" : "success");
  h.manager.initialize();
  await settleRemote();
  assert.equal(h.manager.isInitialized, true);
  assert.equal(h.calls.length, 3);
  assert.equal(h.manager.getConsoles()[0].serverId, "console");
  assert.equal(h.state.remotePlay.server, "https://backup.example");
  assert.deepEqual(h.events, ["bx-remote-play-ready"]);
});

test("an empty region cannot hide another region's console-list failure", async () => {
  const h = remoteHarness("success", [
    { baseUri: "https://xhome.example", isDefault: true },
    { baseUri: "https://backup.example", isDefault: false },
  ]);
  h.setToken();
  h.setListBehavior(url => url.startsWith("https://xhome.example/") ? "empty" : "reject");
  h.manager.initialize();
  await settleRemote();
  assert.equal(h.manager.isInitialized, false);
  assert.equal(h.manager.getConsoles(), undefined);
  assert.deepEqual(h.events, ["bx-remote-play-failed"]);
  h.setListBehavior("empty");
  h.manager.initialize();
  await settleRemote();
  assert.deepEqual(h.manager.getConsoles(), []);
  assert.deepEqual(h.events, ["bx-remote-play-failed", "bx-remote-play-ready"]);
});

test("a console action reports failure and can be retried", () => {
  const client = browser("https://www.xbox.com/en-US/play");
  client.window.__xboxLibraryEnhancements.consoles();
  client.listeners["bx-remote-play-failed"][0]();
  assert.deepEqual(client.window.fixtureToasts.at(-1), ["getting-consoles-list", "❌", { instant: true }]);
  client.window.__xboxLibraryEnhancements.consoles();
  client.manager.consoles = [];
  client.listeners["bx-remote-play-ready"][0]();
  assert.deepEqual(client.actions, ["initialize", "initialize", "consoles"]);
});

test("choosing consoles retries an unavailable list and opens it once ready", () => {
  const client = browser("https://www.xbox.com/en-US/play");
  client.window.__xboxLibraryEnhancements.consoles();
  assert.deepEqual(client.actions, ["initialize"]);
  assert.equal(client.window.fixtureToasts[0][0], "getting-consoles-list");
  client.manager.consoles = [];
  client.listeners["bx-remote-play-ready"][0]();
  assert.deepEqual(client.actions, ["initialize", "consoles"]);
  assert.equal(enhancementMessage(client.messages.at(-1))?.consoles, true);
  client.listeners["bx-remote-play-ready"][0]();
  assert.deepEqual(client.actions, ["initialize", "consoles"]);
});
