import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";
import { auth, owned, productId } from "./fixtures/xbox";
import { bySize, departures, duplicateInstalls, inactive, installBytes, matchInstalls, releasedSpace } from "../src/services/installs";

const second = "9PNG83MDD6SH";
const disk = { id: "A", name: "Internal", free: 20e9, total: 100e9 };
const game = { name: "Racing", productId, driveId: "A", bytes: 25e9 };
const day = 86_400_000;

test("storage: copies require distinct devices; selection never crosses drives or counts conflicting reports", () => {
  const external = { ...disk, id: "B" }, other = { ...disk };
  const home = matchInstalls([], [game, game, { ...game, driveId: "B" },
    { name: "Unknown", productId: second, driveId: "C", bytes: 38e9 }, { name: "No size", driveId: "A" },
  ], "Xbox", "home", [disk, external]).installed;
  expect(duplicateInstalls(home)).toEqual([]);
  const away = matchInstalls([], [{ ...game, productId: productId.toLowerCase() }, { name: "Unknown" }], "Xbox", "away", [other]).installed;
  const all = [...home, ...away];
  expect(duplicateInstalls(all).map(row => row.device)).toEqual(["home", "home", "away"]);
  expect(all.sort(bySize).map(row => row.bytes ?? null)).toEqual([38e9, 25e9, 25e9, 25e9, null, null]);
  const release = releasedSpace(new Set(all));
  expect([release.get(disk), release.get(external), release.get(other)]).toEqual([25e9, 25e9, 25e9]);
  const ambiguous = matchInstalls([], [game], "Xbox", "home", [disk, other]).installed;
  expect(releasedSpace(new Set(ambiguous)).size).toBe(0);
  const conflict = matchInstalls([], [{ ...game, instanceId: "x" }, { ...game, instanceId: "x", driveId: "B" }],
    "Xbox", "home", [disk, external]).installed;
  expect(releasedSpace(new Set(conflict)).size).toBe(0);
  expect(Number.isNaN(releasedSpace(new Set([{ ...home[0], drive: disk, bytes: 81e9 }])).get(disk)!)).toBe(true);
});

test("storage: a missing instance ID never adds another copy on the same drive", () => {
  const first = { ...game, instanceId: "one" }, secondCopy = { ...game, instanceId: "two", bytes: 30e9 };
  for (const copies of [[game, first, secondCopy], [first, secondCopy, game]]) {
    const rows = matchInstalls([], copies, "Xbox", "home", [disk]).installed;
    expect(releasedSpace(new Set(rows)).get(disk)).toBe(55e9);
  }
  const conflict = matchInstalls([], [first, { ...first, productId: second }], "Xbox", "home", [disk]).installed;
  const away = matchInstalls([], [game], "Xbox", "away").installed;
  expect(duplicateInstalls([...conflict, ...away])).toEqual([]);
  expect(releasedSpace(new Set(conflict)).size).toBe(0);
});

test("storage: exact GB input, strict inactivity cutoff and current platform departures only", () => {
  expect(["1,25", ".01", "0.000000001"].map(installBytes)).toEqual([1250000000, 10000000, 1]);
  for (const value of ["NaN", "0", "1e3", "-9", "0.0000000001", "9007200", " ", "2,1.0"]) expect(installBytes(value)).toBe(undefined);
  const now = Date.UTC(2026, 11, 20), row = { device: "home", title: "Racing", productId };
  expect(inactive(row, now)).toBe(false);
  expect(inactive({ ...row, lastActive: now - day * 90 }, now)).toBe(false);
  expect(inactive({ ...row, lastActive: now - day * 90 - 1 }, now)).toBe(true);
  const leaving = departures([{ id: productId, title: "Racing", pc: true, console: false },
    { id: second, title: "Removed", pc: true, console: true, day: now - 3 * day }], [], now);
  expect(leaving(row, true)?.id).toBe(productId);
  expect(leaving(row, false)).toBe(undefined);
  expect(leaving({ ...row, productId: second }, false)).toBe(undefined);
});

test("storage: opt-in comparison scans other consoles, preserves partial failures and projects each drive separately", async () => {
  const base = "GET https://xccs.xboxlive.com/lists/", status = { errorCode: "OK" };
  const storageDevices = [{ storageDeviceId: "a", storageDeviceName: "Internal", freeSpaceBytes: 20e9, totalSpaceBytes: 100e9 }];
  const racing = { isGame: true, name: "Racing", oneStoreProductId: productId, storageDeviceId: "A", sizeInBytes: 25e9 };
  let consoles = ["Home", "Away", "Offline"];
  const app = await open("../App.tsx", { width: 1200, height: 1600, reducedMotion: true, storage: { testLibrary: '{"lang":"en"}',
    "gamepass.leaving.US.en-US.v1": JSON.stringify({ console: [second], pc: [productId], titles: { [productId]: "Racing", [second]: "Archive" },
      plans: {}, exitDates: {}, checkedAt: Date.now() - 60_000, detailsFailed: false }) }, network: {
    ...auth, ...owned,
    [base + "devices*"]: () => ({ body: { status, result: consoles.map(id => ({ id, name: id, storageDevices })) } }),
    [base + "installedApps?deviceId=Home"]: { body: { status, result: [racing, { isGame: true, name: "Archive", oneStoreProductId: second,
      sizeInBytes: 18e9, lastActiveTime: "2020-01-01T00:00:00Z" }] } },
    [base + "installedApps?deviceId=Away"]: { body: { status, result: [racing] } },
    [base + "installedApps?deviceId=Offline"]: { body: { status: { errorCode: "RemoteManagementDisabled" } } },
  } });
  await app.press("Connect with Xbox");
  await app.waitFor("id:game-p:" + productId);
  await app.press("id:game-p:" + productId);
  await app.press("id:play-status");
  await app.press(english["play.finished"]);
  await app.waitUntil(() => !app.shows(english["play.paused"]) && JSON.parse(app.storage().testLibrary).marks?.["p:" + productId]?.status === "finished");
  await app.press("id:close");
  await app.press("id:discover");
  await app.press("id:discover-installs");
  await app.waitFor("id:installs-game-0");
  expect(app.accessibility("id:installs-game-0")?.name).toBe("Archive");
  expect(app.shows("id:installs-simulate-0")).toBe(false);
  await app.press("id:installs-size");
  expect(app.accessibility("id:installs-game-0")?.name).toBe("Forza");
  await app.press("id:installs-finished");
  expect(app.shows("Forza")).toBe(true);
  expect(app.shows("Archive")).toBe(false);
  await app.press("id:installs-old");
  expect(app.accessibility("id:installs-game-0")?.name).toBe("Archive");
  await app.press("id:installs-leaving");
  await app.waitFor("Archive");
  expect(app.shows("Forza")).toBe(false);
  expect(app.requests().filter(r => r.url.includes("installedApps")).length).toBe(1);
  await app.press("id:installs-duplicates");
  await app.waitFor(english["installs.remote"]);
  expect(app.requests().filter(r => r.url.includes("installedApps")).length).toBe(3);
  expect(app.shows("Archive")).toBe(false);
  expect(app.accessibility("id:installs-game-1")?.name).toBe("Forza");
  await app.type("id:installs-gb", "45");
  expect(app.shows("Short by 25.0 GB")).toBe(true);
  await app.press("id:installs-simulate-0");
  expect(app.shows(english["installs.fits"])).toBe(true);
  expect(app.shows("Short by 25.0 GB")).toBe(true);
  await app.press("id:installs-clear");
  expect(app.shows(english["installs.fits"])).toBe(false);
  consoles = ["Home"];
  await app.press("id:installs-refresh");
  await app.waitFor("Archive");
  expect(app.shows("id:installs-duplicates")).toBe(false);
  expect(app.shows("id:installs-missing")).toBe(true);
  expect(app.requests().filter(r => r.url.includes("xccs.xboxlive.com")).every(r => r.method === "GET" && r.url.includes("/lists/"))).toBe(true);
  expect(app.requests().some(r => r.url.includes("pc-pfns-list"))).toBe(false);
});

test("storage: offline phones and signed-out accounts do not start device or catalog queries", async () => {
  for (const online of [false, true]) {
    const app = await open("../App.tsx", { platform: "android", width: 360, height: 780, storage: {
      testLibrary: JSON.stringify({ lang: "en", settings: { online } }),
    } });
    await app.press("id:discover");
    await app.press("id:discover-section");
    await app.press(english["installs.title"]);
    await app.waitFor(online ? english["installs.signIn"] : "id:installs");
    expect(app.shows("id:installs-gb")).toBe(false);
    expect(app.requests().some(r => /xccs\.xboxlive|catalog\.gamepass/.test(r.url))).toBe(false);
  }
});
