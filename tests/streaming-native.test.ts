import { beforeEach, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { Library, StreamController, StreamPresets, Streaming } from "xbox-native";
import { createNativeStreamBridge } from "../src/services/streaming-native";

const preset = { mapping: { "0": ["KeyK"], "102": ["KeyA"], "103": ["KeyD"] },
  mouse: { mapTo: 2, sensitivityX: 100, sensitivityY: 100, deadzoneCounterweight: 20 } };

beforeEach(async () => {
  await Storage.setItem("test.redb", "memory");
  await Library.restore(JSON.stringify({ app: "xbox-metacritic", format: 1, data: {games:[],settings:{online:true}} }));
});

test("Rust controller keeps rapid taps and opposing directions through its JS class", () => {
  const controller = StreamController.create(StreamController.normalize(preset), 2);
  try {
    const frames = controller.apply([{button:0,pressed:true},{button:0,pressed:false},
      {button:102,pressed:true},{button:103,pressed:true},{button:103,pressed:false}]) as Record<string, number>[];
    expect(frames.map(frame => [frame.A,frame.LeftThumbXAxis,frame.GamepadIndex])).toEqual([
      [1,0,2],[0,0,2],[0,-1,2],[0,1,2],[0,-1,2],
    ]);
  } finally { controller.dispose(); }
});

test("Rust preset edits survive backup and reject invalid updates without changing saved input", async () => {
  await StreamPresets.edit("import", {"7":{id:7,name:"Existing",data:preset}});
  expect(await StreamPresets.edit("add", {name:"Second",data:preset})).toBe(8);
  const saved = await StreamPresets.read();
  let failed = false;
  try { await StreamPresets.edit("put", {id:7,name:"Bad",data:{mapping:{},mouse:{}}}); } catch { failed = true; }
  expect(failed).toBe(true);
  expect(await StreamPresets.read()).toEqual(saved);
  await Library.restore(await Library.backup());
  expect(await StreamPresets.read()).toEqual(saved);
});

test("Rust probe awaits asynchronous samples, takes medians and places failed servers last", async () => {
  const origins = ["japaneast", "koreacentral", "westus"].map(name => ({name,baseUri:`https://${name}.gssv-play-prod.xboxlive.com/`}));
  const samples: Record<string, (number | null)[]> = {japaneast:[90,20,40],koreacentral:[0,0,0],westus:[null]};
  let reports = 0;
  const abort = new AbortController();
  const result = await Streaming.measure(origins, async origin => {
    await Promise.resolve();
    return samples[new URL(origin).hostname.split(".")[0]].shift() ?? null;
  }, () => { reports++; }, abort.signal);
  expect(result).toEqual([{name:"koreacentral",latency:0},{name:"japaneast",latency:40},{name:"westus",latency:null}]);
  expect(reports).toBe(3);
  abort.abort();
});

test("Rust probe waits for slow samples to release all four sampling slots", async () => {
  const origins = ["a", "b", "c", "d", "fifth"].map(name => ({name,baseUri:`https://${name}.gssv-play-prod.xboxlive.com/`}));
  const delays: Promise<void>[] = [];
  const abort = new AbortController();
  let active = 0, peak = 0, rejected = 0, fifthSamples = 0;
  try {
    const results = await Streaming.measure(origins, async origin => {
      if (active >= 4) { rejected++; return null; }
      active++;
      peak = Math.max(peak, active);
      try {
        if (new URL(origin).hostname.startsWith("fifth.")) { fifthSamples++; return 12; }
        const delay = new Promise<void>(resolve => setTimeout(resolve, 4100));
        delays.push(delay);
        await delay;
        return null;
      } finally { active--; }
    }, () => {}, abort.signal);
    const activeAtReturn = active;
    await Promise.all(delays);
    expect(peak).toBe(4);
    expect(rejected).toBe(0);
    expect(fifthSamples).toBe(3);
    expect(activeAtReturn).toBe(0);
    expect(results).toEqual([
      {name:"fifth",latency:12}, {name:"a",latency:null}, {name:"b",latency:null},
      {name:"c",latency:null}, {name:"d",latency:null},
    ]);
  } finally { abort.abort(); await Promise.all(delays); }
}, 15000);

test("native bridge reads presets, ignores previous controller generations and refuses arbitrary actions", async () => {
  const document = "00000000-0000-4000-8000-000000000001";
  const replies: string[] = [];
  let deliver: ((code: string) => void) | undefined;
  const bridge = createNativeStreamBridge(async code => {
    if (deliver) { const receiver = deliver; deliver = undefined; receiver(code); }
    else replies.push(code);
  });
  async function nextReply(): Promise<unknown[]> {
    const code = replies.shift() ?? await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => { deliver = undefined; reject(new Error("Native bridge reply timed out")); }, 5000);
      deliver = value => { clearTimeout(timeout); resolve(value); };
    });
    const match = code.match(/if\s*\(bridge\?\.document\s*===\s*("(?:[^"\\]|\\.)*")\)\s*bridge\.reply\(\.\.\.(\[[\s\S]*\])\);\s*\}\)\(\)\s*$/);
    if (!match) throw new Error("Invalid native bridge reply script");
    expect(JSON.parse(match[1])).toBe(document);
    return JSON.parse(match[2]);
  }
  let id = 0;
  const send = (action:string,data:unknown) => bridge.handle(JSON.stringify({channel:"xbox-library-native",document,id:++id,action,data}));
  try {
    await StreamPresets.edit("import", {"7":{id:7,name:"Existing",data:preset}});
    const saved = await StreamPresets.read();
    expect(send("openUrl","https://evil.example")).toBe(false);
    expect(send("presets.read",null)).toBe(true);
    expect(await nextReply()).toEqual([2,true,saved]);
    expect(send("controller.reset",{generation:2,preset:StreamController.normalize(preset),index:0})).toBe(true);
    expect(await nextReply()).toEqual([3,true,null]);
    expect(send("controller.apply",{generation:1,events:[{button:0,pressed:true}]})).toBe(true);
    expect(await nextReply()).toEqual([4,true,[]]);
    expect(send("controller.apply",{generation:2,events:[{button:0,pressed:false}]})).toBe(true);
    const frame = ((await nextReply())[2] as Record<string,unknown>[])[0];
    expect(frame.A).toBe(0);
  } finally { bridge.stop(); }
});
