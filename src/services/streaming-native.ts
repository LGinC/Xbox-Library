import { StreamController, StreamPresets } from "xbox-native";

const actions = new Set(["presets.read", "presets.import", "presets.add", "presets.put", "presets.delete",
  "preset.normalize", "controller.reset", "controller.apply", "controller.stop"]);
type NativeRequest = { channel: string; id: number; document: string; action: string; data: unknown };

export function createNativeStreamBridge(send: (script: string) => Promise<unknown>) {
  let controller: StreamController | undefined;
  let generation = 0;
  let epoch = 0;
  let document = "";
  function stop() {
    epoch++;
    document = "";
    controller?.dispose();
    controller = undefined;
    generation = 0;
  }
  function handle(raw: string): boolean {
    if (raw.length > 524288) return false;
    let request: NativeRequest;
    try { request = JSON.parse(raw); } catch { return false; }
    if (!request || request.channel !== "xbox-library-native" || !Number.isSafeInteger(request.id) || request.id < 1 ||
        typeof request.document !== "string" || !/^[0-9a-f-]{36}$/i.test(request.document) || !actions.has(request.action)) return false;
    if (document && document !== request.document) return true;
    document = request.document;
    const current = epoch;
    async function perform() {
      let value: unknown = null;
      let ok = true;
      try {
        const { action, data } = request;
        if (action === "presets.read") value = await StreamPresets.read();
        else if (action.startsWith("presets.")) value = await StreamPresets.edit(action.slice(8), data);
        else if (action === "preset.normalize") value = StreamController.normalize(data);
        else {
          if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("controller");
          const input = data as Record<string, unknown>;
          if (typeof input.generation !== "number" || !Number.isSafeInteger(input.generation) || input.generation < 1) throw new Error("generation");
          if (action === "controller.reset") {
            if (input.generation <= generation || typeof input.index !== "number") throw new Error("stale controller");
            const next = StreamController.create(input.preset, input.index);
            controller?.dispose();
            controller = next;
            generation = input.generation;
          } else if (input.generation === generation) {
            if (action === "controller.apply") {
              if (!controller) throw new Error("controller stopped");
              value = controller.apply(input.events);
            } else {
              controller?.dispose();
              controller = undefined;
            }
          } else if (action === "controller.apply") value = [];
        }
      } catch { ok = false; }
      if (epoch !== current) return;
      const reply = JSON.stringify([request.id, ok, value]);
      try {
        await send(`(() => { const bridge = window.__xboxLibraryNative; if (bridge?.document === ${JSON.stringify(request.document)}) bridge.reply(...${reply}); })()`);
      } catch { /* The page may have navigated after the native operation completed. */ }
    }
    void perform();
    return true;
  }
  return { handle, stop };
}
