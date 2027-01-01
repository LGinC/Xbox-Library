import test from "node:test";
import assert from "node:assert/strict";
import { streamInputScript } from "../src/services/streaming-input.ts";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function harness() {
  const requests: any[] = [], frames: any[] = [];
  const listeners: Record<string, (() => void)[]> = {};
  const preset = {mapping:{KeyK:0},mouse:{mapTo:2,sensitivityX:0.1,sensitivityY:0.1,deadzoneCounterweight:0.2}};
  const original = {"4":{id:4,name:"Existing",data:{mapping:{"0":["KeyK"]},mouse:{mapTo:2,sensitivityX:100,sensitivityY:100,deadzoneCounterweight:20}}}};
  let legacyReads = 0;
  const table = {getAll:async () => { legacyReads++; return original; }} as any;
  const win = {
    nsh:{postMessage:(raw:string) => requests.push(JSON.parse(raw))},
    addEventListener:(name:string, listener:()=>void) => (listeners[name] ||= []).push(listener),
    BX_EXPOSED:{inputChannel:{sendGamepadInput:(_time:number, rows:any[]) => frames.push(...rows)}},
    __xboxLibraryNative:undefined as any,
  };
  class Handler {
    PRESET = preset;
    VIRTUAL_GAMEPAD = {connected:true};
    xCloudGamepad = {GamepadIndex:0,A:0};
    isPolling = true;
    detectMouseStoppedTimeoutId: ReturnType<typeof setTimeout> | undefined;
    onMouseStopped = () => this.updateStick(1, 0, 0);
    resetXcloudGamepads() { if (this.VIRTUAL_GAMEPAD.connected) frames.push({GamepadIndex:0,A:0}); }
    pressButton(_button:number, _pressed:boolean) {}
    handleMouseMove(_data:{movementX:number;movementY:number}) {}
    updateStick(_stick:number,_x:number,_y:number) {}
    stop() { this.isPolling = false; clearTimeout(this.detectMouseStoppedTimeoutId); this.resetXcloudGamepads(); this.VIRTUAL_GAMEPAD.connected = false; }
  }
  new Function("window","MkbMappingPresetsTable","StreamSettings","EmulatedMkbHandler","getStreamPref","BxEventBus","Toast","t",streamInputScript)(
    win,{getInstance:()=>table},{settings:{}},Handler,()=>-1,{Stream:{emit(){}}},{show(){}},(x:string)=>x);
  const handler = new Handler();
  handler.resetXcloudGamepads(); frames.length = 0;
  const reply = (request:any, value:unknown=null, ok=true) => win.__xboxLibraryNative.reply(request.id,ok,value);
  const close = async () => {
    handler.stop();
    for (const request of requests) reply(request);
    for (const listener of listeners.pagehide || []) listener();
    await settle();
  };
  return {handler,table,original,requests,frames,reply,close,legacyReads:()=>legacyReads};
}

test("native input batches preserve rapid press/release and combine adjacent mouse movement", async () => {
  const h = harness();
  h.handler.pressButton(0,true);
  h.handler.pressButton(0,false);
  h.handler.handleMouseMove({movementX:2,movementY:1});
  h.handler.handleMouseMove({movementX:3,movementY:-1});
  await settle();
  assert.equal(h.requests.length,1);
  assert.equal(h.requests[0].action,"controller.reset");
  h.reply(h.requests[0]);
  await settle();
  const apply = h.requests.find(row=>row.action==="controller.apply");
  assert.deepEqual(apply.data.events,[{button:0,pressed:true},{button:0,pressed:false},{x:5,y:0}]);
  const frames = [{A:1},{A:0},{RightThumbXAxis:0.5}];
  h.reply(apply,frames);
  await settle();
  assert.deepEqual(h.frames,frames);
  await h.close();
});

test("stopping releases locally and suppresses a late native frame", async () => {
  const h = harness();
  h.handler.pressButton(0,true);
  await settle(); h.reply(h.requests[0]); await settle();
  const apply = h.requests.find(row=>row.action==="controller.apply");
  h.handler.stop();
  h.reply(apply,[{A:1}]);
  await settle();
  assert.deepEqual(h.frames,[{GamepadIndex:0,A:0}]);
  assert.equal(h.handler.VIRTUAL_GAMEPAD.connected,false);
  assert.equal(h.requests.at(-1).action,"controller.stop");
  await h.close();
});

test("native rejection stops virtual input instead of retaining a held controller", async () => {
  const h = harness();
  h.handler.pressButton(0,true);
  await settle(); h.reply(h.requests[0],null,false); await settle();
  assert.equal(h.handler.VIRTUAL_GAMEPAD.connected,false);
  assert.equal(h.requests.some(row=>row.action==="controller.apply"),false);
  assert.deepEqual(h.frames,[{GamepadIndex:0,A:0}]);
  await h.close();
});

test("preset migration copies existing records once and preserves the legacy data", async () => {
  const h = harness();
  const original = structuredClone(h.original);
  const first = h.table.getAll();
  await settle(); h.reply(h.requests[0],null); await settle();
  assert.equal(h.requests[1].action,"presets.import");
  assert.deepEqual(h.requests[1].data,original);
  h.reply(h.requests[1],{nextId:5,records:original}); await settle();
  h.reply(h.requests[2],{nextId:5,records:original});
  assert.deepEqual(await first,original);
  const next = h.table.getAll(); await settle();
  h.reply(h.requests.at(-1),{nextId:5,records:original});
  await next;
  assert.equal(h.legacyReads(),1);
  assert.deepEqual(h.original,original);
  assert.equal(h.requests.filter(row=>row.action==="presets.import").length,1);
  await h.close();
});
