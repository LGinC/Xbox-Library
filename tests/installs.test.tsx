import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { auth, owned, productId } from "./fixtures/xbox";
import type { Game } from "../src/core/state";
import { matchInstalls } from "../src/services/installs";

test("installed editions use product IDs before title IDs and missing games respect the device", () => {
  const library: Game[] = [
    { id: "edition", title: "Deluxe", baseProductIds: ["C2DCVRMJ9V45"], devices: ["XboxOne"] },
    { id: "legacy", title: "Legacy", titleId: "42", devices: ["Xbox360"] },
    { id: "next", title: "Series only", devices: ["XboxSeries"] },
    { id: "pc", title: "PC only", devices: ["PC"] },
  ].map(g => ({ ...g, name: g.title, completed: false, played: false, sus: false }));
  const xbox = matchInstalls(library, [
    { name: "Base", productId: "C2DCVRMJ9V45", titleId: "42", bytes: 5 },
    { name: "Second disk", productId: "C2DCVRMJ9V45", titleId: null, bytes: 5 },
    { name: "Unknown", productId: "9PNG83MDD6SH", titleId: null, bytes: null },
  ], "XboxOneX");
  expect(xbox.installed.map(row => row.title)).toEqual(["Deluxe", "Unknown"]);
  expect(xbox.missing.map(row => row.title)).toEqual(["Legacy"]);
  expect(matchInstalls(library, [], "PC").missing.map(row => row.title)).toEqual(["PC only"]);
});

test("switching consoles cancels the old scan without waiting for its network timeout", async () => {
  const url = "GET https://xccs.xboxlive.com/lists/", status = { errorCode: "OK" };
  const app = await open("../App.tsx", {
    width: 1200, height: 900, storage: { testLibrary: '{"lang":"en"}' },
    network: {
      ...auth, ...owned,
      [url + "devices*"]: { body: { status, result: [{ id: "Slow" }, { id: "Fast" }] } },
      [url + "storageDevices*"]: { body: { status, result: [] } },
      [url + "installedApps?deviceId=Slow"]: { delay: 8000, body: { status, result: [] } },
      [url + "installedApps?deviceId=Fast"]: { body: { status, result: [{ isGame: true, name: "Fast game" }] } },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:library-tools");
  await app.press("id:tool-installs");
  await app.waitUntil(() => app.requests().some(r => r.url.endsWith("installedApps?deviceId=Slow")));
  await app.press("id:installs-console-1");
  await app.waitUntil(() => app.shows("Fast game"), { timeout: 3000 });
});

test("a failed disk lookup does not hide console games or treat unmatched packages as purchases", async () => {
  const url = "GET https://xccs.xboxlive.com/lists/";
  const status = { errorCode: "OK" };
  const app = await open("../App.tsx", {
    width: 1200, height: 900, storage: { testLibrary: '{"lang":"en"}' },
    network: {
      ...auth, ...owned,
      [url + "devices*"]: { body: { status, result: [{ id: "X1", name: "Home", consoleType: "XboxSeriesX" }] } },
      [url + "storageDevices?deviceId=X1"]: { status: 503 },
      [url + "installedApps?deviceId=X1"]: { body: { status, result: [
        { isGame: true, oneStoreProductId: productId, name: "Console title" },
        { isGame: true, oneStoreProductId: "9PNG83MDD6SH", name: "Other license" },
        { isGame: false, name: "Not a game" },
      ] } },
    },
  });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:library-tools");
  await app.press("id:tool-installs");
  await app.waitFor("Other license");
  expect(app.shows("Not a game")).toBe(false);
  await app.press("Purchased only");
  expect(app.shows("Forza")).toBe(true);
  expect(app.shows("Other license")).toBe(false);
  expect(app.requests().some(r => r.url.includes("pc-pfns-list"))).toBe(false);
});
