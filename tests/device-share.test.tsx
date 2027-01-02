import { expect, test } from "nsh/test";
import { open } from "./openApp";

test("share personal edits on Android and confirm a conflicting note before merging", async () => {
  const device = { platform: "android" as const, width: 360, height: 740 };
  const storage = (note: string) => ({ testLibrary: JSON.stringify({
    lang: "zh-CN", settings: { online: false },
    games: [{ id: "m:pilot", name: "Pilot", source: "manual" }],
    marks: { "m:pilot": { note } },
    orders: [{ orderState: "Purchased", orderDate: 1234, orderLineItems: [{ productId: "ORDER", title: "Private order" }] }],
  }) });
  let json = "";
  let path = "";
  let shared: string[] = [];
  const source = await open("../App.tsx", {
    ...device, storage: storage("New note"),
    modules: {
      process: { default: { dataDir: "/app" } },
      "fs/promises": { writeFile: (file: string, contents: string) => { path = file; json = contents; } },
      "nsh-extra": { "Share.show": ({ files }: { files: string[] }) => { shared = files; } },
    },
  });
  await source.press("id:settings");
  await source.press("id:devices");
  await source.press("id:send-marks");
  await source.waitUntil(() => !!shared.length);
  expect(shared).toEqual([path]);
  expect(path.endsWith(".json")).toBe(true);
  expect(JSON.parse(json)).toEqual({
    format: "xbox-personal-1", account: null, entries: { "m:pilot": { note: { at: 0, values: { note: "New note" } } } },
  });

  const target = await open("../App.tsx", { ...device, storage: storage("Local note") });
  target.onPick(() => [{ name: "marks.json", data: new TextEncoder().encode(json) }]);
  const note = () => JSON.parse(target.storage().testLibrary).marks["m:pilot"].note;
  await target.press("id:settings");
  await target.press("id:devices");
  target.onDialog(d => d.buttons[0]);
  await target.press("id:receive-marks");
  await target.waitUntil(() => target.dialogs().length === 1 && target.enabled("id:receive-marks"));
  expect(note()).toBe("Local note");
  target.onDialog(d => d.buttons[2]);
  await target.press("id:receive-marks");
  await target.waitUntil(() => note() === "New note");
  expect(target.shows("id:settings-panel")).toBe(false);
});
