import { expect, test } from "nsh/test";
import { open } from "./openApp";

test("the accent cycle does not relayout the library, including after resume", async () => {
  for (const reducedMotion of [true, false]) {
    const app = await open("../App.tsx", {
      width: 980, height: 700, reducedMotion, clock: {},
      storage: { testLibrary: JSON.stringify({ games: [{ id: "m:ori", name: "Ori", source: "manual" }], settings: { online: false } }) },
    });
    app.clock!.pause();
    await app.waitFor("id:game-m:ori");
    const before = app.workCounts();
    await app.clock!.fastForward(4000);
    await app.setLifecycle("background");
    await app.clock!.fastForward(4000);
    await app.setLifecycle("active");
    await app.clock!.fastForward(8000);
    expect(app.workCounts().layouts).toBe(before.layouts);
    expect(app.workCounts().textMeasures).toBe(before.textMeasures);
  }
});
