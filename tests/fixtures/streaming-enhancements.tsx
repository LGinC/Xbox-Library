import { cleanup, mount, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Button } from "nsh/base";
import { readFile } from "fs/promises";
import betterXcloudAsset from "../../src/assets/better-xcloud.user.js?url";
import { subscribe } from "../../src/core/state";
import { betterXcloudScript, enhancementMessage } from "../../src/services/better-xcloud";
import { streamScript } from "../../src/services/streaming";
import { createNativeStreamBridge } from "../../src/services/streaming-native";

const html = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'">
  <style>html,body,#gamepass-root{margin:0;min-height:100%;background:#161616;color:white;font-family:Arial,sans-serif}</style>
  </head><body><div id="gamepass-root"><header>Local Xbox fixture</header></div></body></html>`;
const mockNetwork = String.raw`window.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method || input?.method || "GET";
  if (method.toUpperCase() === "HEAD") return new Response(null, {status: 204});
  if (url.endsWith("/v2/login/user")) return new Response(JSON.stringify({gsToken:"fixture",
    offeringSettings:{regions:[
      {name:"JAPANEAST",baseUri:"https://japaneast.gssv-play-prod.xboxlive.com",isDefault:true},
      {name:"KOREACENTRAL",baseUri:"https://koreacentral.gssv-play-prod.xboxlive.com",isDefault:false}
    ]}}), {status:200,headers:{"content-type":"application/json"}});
  return new Response("{}", {status:200,headers:{"content-type":"application/json"}});
};`;
const fixtureHooks = String.raw`
const fixtureRemote = RemotePlayManager.getInstance();
if (fixtureRemote) fixtureRemote.initialize = () => {};
window.__fixtureInputEvents = {wheelCount:0,pointerCount:0,wheel:null,pointer:null};
const fixtureInputEvent = event => ({trusted:event.isTrusted,focused:document.hasFocus(),
  x:event.clientX,y:event.clientY,target:event.target?.tagName || null,
  className:event.target?.getAttribute?.('class') || '',defaultPrevented:event.defaultPrevented});
window.addEventListener('wheel', event => {
  const input = window.__fixtureInputEvents;
  const detail = {...fixtureInputEvent(event),deltaY:event.deltaY};
  input.wheelCount++;
  input.wheel = detail;
  queueMicrotask(() => { detail.defaultPrevented = event.defaultPrevented; });
}, {capture:true,passive:true});
window.addEventListener('pointerdown', event => {
  const input = window.__fixtureInputEvents;
  input.pointerCount++;
  input.pointer = fixtureInputEvent(event);
}, {capture:true,passive:true});
window.__fixturePresets = async phase => {
  const name = 'Xbox Library native preset fixture';
  const data = {mapping:{0:['KeyK']},mouse:{mapTo:2,sensitivityX:100,sensitivityY:100,deadzoneCounterweight:20}};
  let result;
  try {
    const table = MkbMappingPresetsTable.getInstance();
    if (phase === 'save') {
      const id = await table.add({name,data});
      const added = (await table.get(id))?.data.mapping[0][0] === 'KeyK';
      data.mapping[0] = ['KeyJ'];
      await table.put({id,name,data});
      result = {status:'ready',phase,added,edited:(await table.get(id))?.data.mapping[0][0] === 'KeyJ'};
    } else {
      const row = Object.values(await table.getAll()).find(row => row.name === name);
      if (!row) throw new Error('Preset did not survive reload');
      const persisted = row.data.mapping[0][0] === 'KeyJ';
      await table.delete(row.id);
      result = {status:'ready',phase,persisted,deleted:!(await table.get(row.id))};
    }
  } catch (_) { result = {status:'failed',phase}; }
  window.__fixturePresetsResult = result;
  window.nsh.postMessage(JSON.stringify({channel:'fixture-presets',status:result.status}));
};
window.__fixturePrepareScreenshot = () => {
  const canvas = document.createElement('canvas');
  canvas.width = 32; canvas.height = 32;
  canvas.getContext('2d').fillRect(0, 0, 32, 32);
  document.body.appendChild(canvas);
  STATES.currentStream = {titleSlug:'fixture',streamPlayerManager:{
    getPlayerElement:() => canvas, getCanvasPlayer:() => ({updateFrame(){}})
  }};
  STATES.isPlaying = true;
  ScreenshotManager.getInstance().updateCanvasSize(32, 32);
};
window.__fixtureLogin = async () => {
  window.__fixtureLoginResult = {status:'pending'};
  try {
    const response = await window.fetch('https://xgpuweb.gssv-play-prod.xboxlive.com/v2/login/user', {method:'POST'});
    const data = await response.json();
    window.__fixtureLoginResult = {status:'ready',tokenKept:data.gsToken === 'fixture',
      regions:data.offeringSettings.regions.map(region => ({name:region.name,isDefault:region.isDefault}))};
    window.nsh.postMessage(JSON.stringify({channel:'fixture-login',status:'ready'}));
  } catch (_) {
    window.__fixtureLoginResult = {status:'failed'};
    window.nsh.postMessage(JSON.stringify({channel:'fixture-login',status:'failed'}));
  }
};
window.__fixtureController = async () => {
  const previousSettings = window.BX_STREAM_SETTINGS;
  const previousMkb = STATES.browser.capabilities.mkb;
  const previousInput = window.BX_EXPOSED.inputChannel;
  const previousCoOp = window.BX_EXPOSED.toggleLocalCoOp;
  const previousGamepads = navigator.getGamepads;
  const frames = [];
  let handler;
  let stage = 'setup';
  let result;
  const key = (type, code, repeat = false) => window.dispatchEvent(new KeyboardEvent(type, {
    code, key:code.slice(-1).toLowerCase(), repeat, bubbles:true, cancelable:true
  }));
  const settle = async (active = true) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const state = nativeInputStates.get(handler);
      if (active && !state) throw new Error('native input stopped');
      if ((active ? state.ready && !state.busy && !state.queue.length && !state.scheduled : !state) &&
          nativeRequests.size === 0) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('native input did not settle');
  };
  try {
    STATES.browser.capabilities.mkb = true;
    window.BX_STREAM_SETTINGS = {...StreamSettings.settings, xCloudPollingMode:'none',
      mkbPreset:{mapping:{KeyK:0,KeyA:102,KeyD:103},
        mouse:{mapTo:2,sensitivityX:0.1,sensitivityY:0.1,deadzoneCounterweight:0.2}}};
    window.BX_EXPOSED.inputChannel = {sendGamepadInput:(_, gamepads) => {
      frames.push({a:gamepads[0].A,x:gamepads[0].LeftThumbXAxis});
    }};
    window.BX_EXPOSED.toggleLocalCoOp = () => {};
    stage = 'initialize';
    handler = new EmulatedMkbHandler();
    handler.init();
    handler.start();
    const connected = Array.from(navigator.getGamepads()).some(gamepad => gamepad?.id === VIRTUAL_GAMEPAD_ID);
    stage = 'keyboard';
    key('keydown', 'KeyK');
    await settle();
    const beforeRepeat = frames.length;
    key('keydown', 'KeyK', true);
    await settle();
    const repeatIgnored = frames.length === beforeRepeat;
    key('keyup', 'KeyK');
    await settle();
    key('keydown', 'KeyA');
    await settle();
    key('keydown', 'KeyD');
    await settle();
    key('keyup', 'KeyD');
    await settle();
    key('keyup', 'KeyA');
    await settle();
    key('keydown', 'KeyK');
    await settle();
    key('keydown', 'KeyA');
    await settle();
    stage = 'stop';
    handler.stop();
    await settle(false);
    const disconnected = Array.from(navigator.getGamepads()).every(gamepad => gamepad?.id !== VIRTUAL_GAMEPAD_ID);
    const beforeStoppedKey = frames.length;
    key('keyup', 'KeyK');
    await settle(false);
    const stoppedIgnored = frames.length === beforeStoppedKey;
    stage = 'restart';
    handler.start();
    key('keydown', 'KeyD');
    await settle();
    key('keyup', 'KeyD');
    await settle();
    result = {status:'ready',connected,disconnected,repeatIgnored,stoppedIgnored,frames};
  } catch (_) {
    result = {status:'failed',stage};
  } finally {
    try {
      handler?.destroy();
      if (handler) await settle(false);
    } catch (_) { result = {status:'failed',stage:'cleanup'}; }
    navigator.getGamepads = previousGamepads;
    window.BX_STREAM_SETTINGS = previousSettings;
    STATES.browser.capabilities.mkb = previousMkb;
    window.BX_EXPOSED.inputChannel = previousInput;
    window.BX_EXPOSED.toggleLocalCoOp = previousCoOp;
    window.__fixtureControllerResult = result;
    window.nsh.postMessage(JSON.stringify({channel:'fixture-controller',status:result.status}));
  }
};
window.__fixturePointer = () => {
  const result = {trusted:false, focused:false, captured:false, released:false};
  const button = document.createElement('button');
  button.textContent = 'Pointer capture test';
  button.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
  const finish = status => {
    document.removeEventListener('pointerlockchange', changed);
    document.removeEventListener('pointerlockerror', failed);
    button.remove();
    window.nsh.postMessage(JSON.stringify({channel:'fixture-pointer',status,...result}));
  };
  const failed = () => finish('failed');
  const changed = () => {
    if (document.pointerLockElement) {
      result.captured = true;
      setTimeout(() => document.exitPointerLock(), 100);
    } else if (result.captured) {
      result.released = true;
      finish('ready');
    }
  };
  document.addEventListener('pointerlockchange', changed);
  document.addEventListener('pointerlockerror', failed);
  button.addEventListener('click', async event => {
    result.trusted = event.isTrusted;
    result.focused = document.hasFocus();
    try { await button.requestPointerLock(); } catch (_) { failed(); }
  }, {once:true});
  document.body.appendChild(button);
  window.nsh.postMessage(JSON.stringify({channel:'fixture-pointer',status:'prepared'}));
};`;

const inspectScript = String.raw`(() => {
  const wrapper = document.querySelector('.bx-navigation-dialog:not(.bx-gone)');
  const dialog = wrapper?.querySelector('.bx-settings-dialog');
  const content = dialog?.querySelector('.bx-settings-tab-contents');
  const bounds = element => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
  };
  const viewport = content?.getBoundingClientRect();
  const rows = content ? [...content.querySelectorAll('.bx-settings-row')].filter(row => {
    const rect = row.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom;
  }) : [];
  let node = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const ancestry = [];
  while (node && ancestry.length < 16) {
    const style = getComputedStyle(node);
    ancestry.push({tag:node.tagName,className:node.getAttribute('class') || '',overflowY:style.overflowY,
      scrollTop:node.scrollTop,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight});
    node = node.parentElement;
  }
  let stored = null;
  try { stored = JSON.parse(localStorage.getItem('BetterXcloud') || '{}')['server.ipv6.prefer'] ?? null; } catch (_) {}
  const toggle = document.getElementById('bx_setting_server-ipv6-prefer');
  return {host:location.hostname,path:location.pathname,dialog:bounds(dialog),content:bounds(content),
    events:window.__fixtureInputEvents,focused:document.hasFocus(),text:dialog?.innerText?.slice(0,4000) || '',
    tabs:dialog ? [...dialog.querySelectorAll('.bx-settings-tabs svg[data-group]')].map(tab => tab.dataset.group) : [],
    active:dialog?.querySelector('.bx-settings-tabs .bx-active')?.dataset.group ?? null,
    scroll:content ? {top:content.scrollTop,height:content.scrollHeight,client:content.clientHeight} : null,
    visibleRows:rows.length,firstRow:rows[0]?.innerText?.slice(0,100) ?? null,lastRow:rows.at(-1)?.innerText?.slice(0,100) ?? null,
    serverRows:dialog ? [...dialog.querySelectorAll('.bx-settings-row')].filter(row => row.prefKey === 'server.region').length : 0,
    ipv6:toggle ? toggle.checked : null,stored,ancestry,login:window.__fixtureLoginResult ?? null,
    controller:window.__fixtureControllerResult ?? null,presets:window.__fixturePresetsResult ?? null};
})()`;

function Fixture() {
  const script = signal("");
  const status = signal("loading");
  const report = signal("");
  const download = signal("");
  const leak = signal(false);
  const loginStatus = signal("idle");
  const controllerStatus = signal("idle");
  const presetStatus = signal("idle");
  const nativeCounts = signal(JSON.stringify({ reset: 0, apply: 0 }));
  const pointer = signal("");
  let sequence = 0;
  let resetRequests = 0;
  let applyRequests = 0;
  let presetSaved = false;
  let web: WebViewRef | undefined;
  let alive = true;
  const native = createNativeStreamBridge(script => web!.evaluate(script));
  cleanup(() => { alive = false; native.stop(); web?.stopLoading(); });
  Promise.all([subscribe(), fetch(betterXcloudAsset).then(response => {
    if (!response.ok) throw new Error("asset");
    return response.text();
  })]).then(([, source]) => {
    if (alive) script.set(mockNetwork + streamScript("KOREACENTRAL") + betterXcloudScript(source + "\n" + fixtureHooks));
  }).catch(() => { if (alive) status.set("asset failed"); });

  async function inspect() {
    try {
      const result = await web!.evaluate(inspectScript);
      if (alive) report.set(JSON.stringify({ sequence: ++sequence, data: result.value }));
    } catch {
      if (alive) report.set(JSON.stringify({ sequence: ++sequence, error: "inspect failed" }));
    }
  }
  return <View class="flex-1">
    <View class="flex-row flex-wrap gap-1">
      <Button testID="fixture-settings" disabled={status() !== "ready"} onPress={() => web?.injectJavaScript("window.__xboxLibraryEnhancements?.settings()") }><Text>Settings</Text></Button>
      <Button testID="fixture-inspect" onPress={inspect}><Text>Inspect</Text></Button>
      {(["global", "stream", "controller", "mkb", "stats"] as const).map(tab =>
        <Button testID={"fixture-tab-" + tab} onPress={() => web?.injectJavaScript(`document.querySelector('.bx-settings-tabs svg[data-group="${tab}"]')?.dispatchEvent(new Event('click', {bubbles:true}))`)}><Text>{tab}</Text></Button>)}
      <Button testID="fixture-toggle" onPress={() => web?.injectJavaScript("document.getElementById('bx_setting_server-ipv6-prefer')?.click()") }><Text>Toggle IPv6</Text></Button>
      <Button testID="fixture-reload" onPress={() => { status.set("loading"); web?.reload(); }}><Text>Reload</Text></Button>
      <Button testID="fixture-login" onPress={() => { loginStatus.set("pending"); web?.injectJavaScript("window.__fixtureLogin?.()"); }}><Text>Mock Login</Text></Button>
      <Button testID="fixture-controller" onPress={() => {
        resetRequests = applyRequests = 0;
        nativeCounts.set(JSON.stringify({ reset: resetRequests, apply: applyRequests }));
        controllerStatus.set("pending"); web?.injectJavaScript("window.__fixtureController?.()");
      }}><Text>Controller</Text></Button>
      <Button testID="fixture-presets" onPress={() => {
        presetStatus.set("pending");
        web?.injectJavaScript(`window.__fixturePresets?.(${JSON.stringify(presetSaved ? "reload" : "save")})`);
        presetSaved = true;
      }}><Text>Presets</Text></Button>
      <Button testID="fixture-pointer" onPress={() => { pointer.set(""); web?.injectJavaScript("window.__fixturePointer?.()"); }}><Text>Pointer lock</Text></Button>
      <Button testID="fixture-screenshot" onPress={() => { download.set(""); web?.injectJavaScript("window.__fixturePrepareScreenshot?.();window.__xboxLibraryEnhancements?.screenshot()") }}><Text>Capture</Text></Button>
    </View>
    <Text testID="fixture-status">{status()}</Text>
    <Text testID="fixture-report" style={{ numberOfLines: 1 }}>{report()}</Text>
    <Text testID="fixture-download">{download()}</Text>
    <Text testID="fixture-leak">{leak() ? "leak" : "clean"}</Text>
    <Text testID="fixture-login-status">{loginStatus()}</Text>
    <Text testID="fixture-controller-status">{controllerStatus()}</Text>
    <Text testID="fixture-preset-status">{presetStatus()}</Text>
    <Text testID="fixture-native-counts">{nativeCounts()}</Text>
    <Text testID="fixture-pointer-status">{pointer()}</Text>
    {!!script() && <View testID="fixture-webview-click" class="flex-1" onPress={() => {}}><WebView testID="fixture-webview" class="flex-1" html={html} baseUrl="https://www.xbox.com/en-US/play"
      injectedJavaScriptBeforeContentLoaded={script()} ref={node => { web = node; }}
      onLoadStart={() => native.stop()}
      onLoad={() => web?.injectJavaScript("window.__xboxLibraryEnhancements?.report()")}
      onError={() => status.set("webview failed")}
      onMessage={event => {
        if (native.handle(event.data)) {
          const { action } = JSON.parse(event.data);
          if (action === "controller.reset") resetRequests++;
          if (action === "controller.apply") applyRequests++;
          nativeCounts.set(JSON.stringify({ reset: resetRequests, apply: applyRequests }));
          return;
        }
        if (event.data.includes('"gsToken"') || event.data.includes('"fixture"')) leak.set(true);
        const message = enhancementMessage(event.data);
        if (message) status.set(message.status);
        try {
          const data = JSON.parse(event.data);
          if (data.channel === "fixture-login" && ["ready", "failed"].includes(data.status)) loginStatus.set(data.status);
          if (data.channel === "fixture-controller" && ["ready", "failed"].includes(data.status)) controllerStatus.set(data.status);
          if (data.channel === "fixture-presets" && ["ready", "failed"].includes(data.status)) presetStatus.set(data.status);
          if (data.channel === "fixture-pointer") pointer.set(JSON.stringify(data));
        } catch { }
      }}
      onDownload={event => {
        if (event.state !== "finished") { download.set(event.state); return; }
        readFile(event.path).then(bytes => {
          if (alive) download.set(JSON.stringify({ state: event.state, bytes: bytes.length,
            png: [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) }));
        }).catch(() => { if (alive) download.set("read failed"); });
      }} /></View>}
  </View>;
}

mount(Fixture);
