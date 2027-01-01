export const streamInputScript = String.raw`
    const nativeRequests = new Map();
    const nativeDocument = crypto.randomUUID();
    let nativeSequence = 0;
    let inputGeneration = 0;
    const nativeInputStates = new WeakMap();
    function nativeRequest(action, data = null) {
      return new Promise((resolve, reject) => {
        if (nativeRequests.size >= 64) return reject(new Error("Native streaming queue full"));
        const id = ++nativeSequence;
        const timeout = setTimeout(() => {
          nativeRequests.delete(id);
          reject(new Error("Native streaming request timed out"));
        }, action.startsWith("controller.") ? 1000 : 5000);
        nativeRequests.set(id, { resolve, reject, timeout });
        try { window.nsh.postMessage(JSON.stringify({channel:"xbox-library-native",document:nativeDocument,id,action,data})); }
        catch (error) { clearTimeout(timeout); nativeRequests.delete(id); reject(error); }
      });
    }
    window.__xboxLibraryNative = {
      document: nativeDocument,
      reply: (id, ok, value) => {
        const pending = nativeRequests.get(id);
        if (!pending) return;
        nativeRequests.delete(id);
        clearTimeout(pending.timeout);
        if (ok) pending.resolve(value);
        else pending.reject(new Error("Native streaming operation failed"));
      }
    };
    window.addEventListener("pagehide", () => {
      for (const pending of nativeRequests.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error("Streaming page closed"));
      }
      nativeRequests.clear();
    });

    const presetTable = MkbMappingPresetsTable.getInstance();
    const legacyPresets = presetTable.getAll.bind(presetTable);
    let presetsReady;
    const ensurePresets = () => presetsReady ||= nativeRequest("presets.read").then(async stored => {
      if (stored === null) {
        const records = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Preset migration timed out")), 5000);
          legacyPresets().then(resolve, reject).finally(() => clearTimeout(timeout));
        });
        await nativeRequest("presets.import", records);
      }
    }).catch(error => { presetsReady = undefined; throw error; });
    const readPresets = async () => { await ensurePresets(); return (await nativeRequest("presets.read")).records; };
    const editPresets = async (action, data) => {
      await ensurePresets();
      try { return await nativeRequest("presets." + action, data); }
      catch (error) { try { Toast.show(t("virtual-controller"), "❌", {instant:true}); } catch (_) {} throw error; }
    };
    presetTable.getAll = readPresets;
    presetTable.count = async () => Object.keys(await readPresets()).length;
    presetTable.get = async id => (await readPresets())[id];
    presetTable.add = data => editPresets("add", data);
    presetTable.put = data => editPresets("put", data);
    presetTable.delete = id => editPresets("delete", id);

    let presetGeneration = 0;
    StreamSettings.refreshMkbSettings = async () => {
      const generation = ++presetGeneration;
      try {
        const preset = await presetTable.getPreset(getStreamPref("mkb.p1.preset.mappingId"));
        const converted = preset ? await nativeRequest("preset.normalize", preset.data) : null;
        if (generation !== presetGeneration) return;
        StreamSettings.settings.mkbPreset = converted;
        BxEventBus.Stream.emit("mkb.setting.updated", {});
      } catch (error) {
        if (generation === presetGeneration) {
          StreamSettings.settings.mkbPreset = null;
          BxEventBus.Stream.emit("mkb.setting.updated", {});
          try { Toast.show(t("virtual-controller"), "❌", {instant:true}); } catch (_) {}
        }
        throw error;
      }
    };

    const controllerPrototype = EmulatedMkbHandler.prototype;
    const resetController = controllerPrototype.resetXcloudGamepads;
    if (typeof resetController !== "function" || typeof controllerPrototype.pressButton !== "function" ||
        typeof controllerPrototype.handleMouseMove !== "function" || typeof controllerPrototype.updateStick !== "function") {
      throw new Error("Unsupported virtual controller adapter");
    }
    controllerPrototype.resetXcloudGamepads = function () {
      const previous = nativeInputStates.get(this);
      nativeInputStates.delete(this);
      if (previous) {
        previous.queue.length = 0;
        if (previous.ready) void nativeRequest("controller.stop", {generation:previous.generation}).catch(() => {});
      }
      resetController.call(this);
      if (this.isPolling && this.PRESET) nativeInputStates.set(this, {
        generation:++inputGeneration, queue:[], busy:false, scheduled:false, ready:null,
        preset:this.PRESET, index:this.xCloudGamepad.GamepadIndex
      });
    };
    async function flushInput(handler, state) {
      state.scheduled = false;
      if (state.busy || !state.queue.length || nativeInputStates.get(handler) !== state) return;
      state.busy = true;
      try {
        state.ready ||= nativeRequest("controller.reset", {generation:state.generation,preset:state.preset,index:state.index});
        await state.ready;
        if (nativeInputStates.get(handler) !== state) return;
        const events = state.queue.splice(0);
        const frames = await nativeRequest("controller.apply", {generation:state.generation,events});
        if (nativeInputStates.get(handler) !== state || !handler.VIRTUAL_GAMEPAD.connected) return;
        for (const frame of frames) {
          handler.xCloudGamepad = frame;
          window.BX_EXPOSED.inputChannel?.sendGamepadInput(performance.now(), [frame]);
        }
      } catch (_) {
        if (nativeInputStates.get(handler) === state) {
          handler.stop();
          try { Toast.show(t("virtual-controller"), "❌", {instant:true}); } catch (_) {}
        }
      } finally {
        state.busy = false;
        if (state.queue.length && nativeInputStates.get(handler) === state) queueMicrotask(() => flushInput(handler, state));
      }
    }
    function queueInput(handler, event) {
      const state = nativeInputStates.get(handler);
      if (!state || !handler.VIRTUAL_GAMEPAD.connected) return;
      const last = state.queue[state.queue.length - 1];
      if ("x" in event && (event.x !== 0 || event.y !== 0) && last && "x" in last && (last.x !== 0 || last.y !== 0)) {
        last.x += event.x; last.y += event.y;
      } else {
        if (state.queue.length >= 128) { handler.stop(); return; }
        state.queue.push(event);
      }
      if (!state.scheduled && !state.busy) {
        state.scheduled = true;
        queueMicrotask(() => flushInput(handler, state));
      }
    }
    controllerPrototype.pressButton = function (button, pressed) { queueInput(this, {button,pressed}); };
    controllerPrototype.handleMouseMove = function (data) {
      if (!this.PRESET || this.PRESET.mouse.mapTo === 0) return;
      clearTimeout(this.detectMouseStoppedTimeoutId);
      this.detectMouseStoppedTimeoutId = setTimeout(this.onMouseStopped, 50);
      queueInput(this, {x:data.movementX,y:data.movementY});
    };
    controllerPrototype.updateStick = function (_stick, x, y) { queueInput(this, {x,y}); };
`;
