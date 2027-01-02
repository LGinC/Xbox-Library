import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { Library } from "xbox-native";
import english from "../locales/en.json";
import { auth, owned, productId as id } from "./fixtures/xbox";

const at = Date.UTC(2026, 11, 29, 12);
const day = 86400000;
const second = "9NKX70BBCDRN";
const price = { checked: at, prices: [[at - day * 6, 40, "USD"], [at - day * 2, 10, "USD"], [at, 20, "USD"]], original: 40 };
const game = { title: "Race", regions: { US: price, JP: { checked: at, prices: [[at, 3000, "JPY"]] } } };
const basic = { lang: "en", settings: { online: false, markets: ["US", "JP"] },
  wishlist: { [id]: game, [second]: { title: "Drive", regions: { US: { checked: at, prices: [[at, 19.99, "USD"]] } } } } };
const storage = (data: object) => ({ testLibrary: JSON.stringify(data) });
const backup = (data: object) => JSON.stringify({ app: "xbox-metacritic", data: { games: [], ...data } });
const size = { width: 1200, height: 850, reducedMotion: true, clock: { time: at } };
const feed = "POST https://emerald.xboxservices.com/xboxcomfd/products*";

test("an empty wishlist leads to store search", async () => {
  const app = await open("../App.tsx", { ...size, storage: storage({ lang: "en", settings: { online: true } }) });
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  await app.press("id:wish-find-games");
  await app.waitFor("id:store-search");
});

test("wishlist search filters names without changing the list budget", async () => {
  const app = await open("../App.tsx", { ...size, storage: storage(basic) });
  const text = () => app.texts().join(" ").replaceAll("\u00a0", " ");
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  await app.type("id:wish-query", "rAcE");
  await app.waitUntil(() => !app.shows("id:watch-" + second));
  expect(app.shows("id:watch-" + id)).toBe(true);
  expect(text()).toContain("USD 39.99");
  await app.type("id:wish-query", "missing");
  await app.waitFor(english["library.noMatches"]);
  expect(text()).toContain("USD 39.99");
  await app.press("id:wish-clear-query");
  await app.waitFor("id:watch-" + second);
});

test("per-list totals use only the selected region; removing a list keeps items, goals, lows and offline history", async () => {
  const app = await open("../App.tsx", { ...size, storage: storage(basic) });
  const saved = () => JSON.parse(app.storage().testLibrary);
  const text = () => app.texts().join(" ").replaceAll("\u00a0", " ");
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  expect(text()).toContain("USD 39.99");
  expect(app.shows("id:history-" + id)).toBe(false);
  await app.press("id:watch-manage-" + id);
  expect(text()).toContain("2 days ago");
  await app.press("id:history-" + id);
  await app.waitFor("id:price-chart-" + id + "-US");
  expect(text()).toContain("USD 10.00");
  await app.press("id:history-" + id);
  await app.press("id:wish-budget");
  await app.type("id:wish-amount", "35,99");
  await app.press("id:wish-save-budget");
  await app.waitUntil(() => text().includes("USD 4.00 over budget"));
  await app.press("id:wish-market");
  await app.press("JP · Japan · JPY");
  expect(text()).toContain("Priced items only: 1 / 2");
  expect(text()).not.toContain("over budget");
  await app.press("id:wish-budget");
  await app.type("id:wish-amount", "4500.50");
  expect(app.enabled("id:wish-save-budget")).toBe(false);
  await app.press("id:wish-budget");
  await app.press("id:wish-market");
  await app.press("US · United States · USD");
  for (const name of ["Weekend", "Racing"]) {
    await app.press("id:wish-create");
    await app.type("id:wish-list-name", name);
    await app.press("id:wish-save-list");
    await app.waitFor(english["wish.assign"]);
    await app.press(english["views.all"]);
    if (!app.shows("id:wish-lists-" + id)) await app.press("id:watch-manage-" + id);
    await app.press("id:wish-lists-" + id);
    await app.press(name);
    await app.waitUntil(() => saved().wishLists[name].ids.includes(id));
    await app.press("id:wish-lists-" + id);
  }
  await app.press("id:wish-list");
  await app.press("Weekend");
  expect(app.shows("id:watch-" + second)).toBe(false);
  expect(text()).not.toContain("over budget");
  await app.press("id:wish-budget");
  await app.type("id:wish-amount", "22");
  await app.press("id:wish-save-budget");
  await app.waitUntil(() => text().includes("USD 2.00 left"));
  if (!app.shows("id:goal-" + id + "-US")) await app.press("id:watch-manage-" + id);
  for (const n of [50, 75, 90]) {
    await app.press("id:goal-" + id + "-US");
    await app.press("id:sale-" + id + "-US-" + n);
    await app.press("id:goal-save-" + id + "-US");
    await app.waitUntil(() => saved().wishlist[id].regions.US.discount === n);
    expect(app.shows("id:drop-dot")).toBe(n === 50);
  }
  app.onDialog(d => d.buttons[1]);
  await app.press("id:wish-delete-list");
  await app.waitFor("id:watch-" + second);
  expect(saved().wishLists.Weekend).toBe(undefined);
  expect(saved().wishLists.Racing.ids).toEqual([id]);
  expect(saved().wishlist[id].regions.US.discount).toBe(90);
  expect(saved().wishlist[id].regions.US.prices).toEqual(price.prices);
  expect(app.requests()).toEqual([]);
});

test("a Game Pass transition alerts even without a buyable SKU, acknowledgement survives polling and re-entry alerts again", async () => {
  let pass = false, fail = false;
  const app = await open("../App.tsx", { ...size, storage: storage({ lang: "en", wishlist: { [id]: { title: "Watch", regions: {} } } }),
    network: { [feed]: () => fail ? { status: 502 } : { body: { productSummaries: [{ productId: id,
      specificPrices: { purchaseable: [] }, includedWithPassesProductIds: pass ? ["CFQ7TTC0P85B"] : [] }] } } } });
  const entry = () => JSON.parse(app.storage().testLibrary).wishlist[id].regions.US;
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  await app.waitUntil(() => entry()?.pass === false);
  expect(app.shows("id:drop-dot")).toBe(false);
  pass = true;
  await app.press("id:wish-refresh");
  await app.waitFor(english["wish.newPass"]);
  expect(app.shows("id:drop-dot")).toBe(true);
  fail = true;
  await app.press("id:wish-refresh");
  await app.waitFor(english["wish.unavailable"]);
  await app.press("id:pass-read-" + id + "-US");
  await app.waitFor(english["wish.pass"]);
  expect(app.shows("id:drop-dot")).toBe(false);
  fail = false;
  await app.press("id:wish-refresh");
  await app.waitUntil(() => app.enabled("id:wish-refresh"));
  expect(app.shows("id:drop-dot")).toBe(false);
  pass = false;
  await app.press("id:wish-refresh");
  await app.waitUntil(() => entry().pass === false);
  pass = true;
  await app.press("id:wish-refresh");
  await app.waitFor("id:drop-dot");
});

test("a confirmed Xbox licence archives a watch without deleting its history, a restored watch remains active", async () => {
  const app = await open("../App.tsx", { ...size, storage: storage({ lang: "en", wishlist: { [id]: game } }), network: { ...auth, ...owned } });
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.press("Connect with Xbox");
  await app.waitUntil(() => saved().wishlist[id].archived === true);
  await app.press("id:discover");
  await app.press("id:discover-wishlist");
  expect(app.shows("id:watch-" + id)).toBe(false);
  expect(app.enabled("id:wish-refresh")).toBe(false);
  await app.press("id:wish-archived");
  await app.press("id:watch-manage-" + id);
  await app.press("id:history-" + id + "-JP");
  await app.waitFor("id:price-chart-" + id + "-JP");
  await app.press("id:wish-archive-" + id);
  await app.waitUntil(() => saved().wishlist[id].archived === false);
  expect(saved().wishlist[id].regions.US.prices).toEqual(price.prices);
  const offline = await open("../App.tsx", { ...size, storage: storage({ ...saved(), settings: { online: false } }) });
  await offline.press("id:discover-wishlist");
  expect(offline.shows("id:watch-" + id)).toBe(true);
});

test("device exports carry the active profile's wishes, budgets, regions and removals, never receipts", async () => {
  await Storage.setItem("test.redb", "memory");
  await Library.restore(backup({ ...basic, account: { xuid: "1" } }));
  await Library.edit("wishList", { name: "Favorites", create: true });
  await Library.edit("wishList", { name: "Favorites", id, member: true });
  await Library.edit("wishList", { name: "Favorites", market: "JP", budget: 5800 });
  await Library.edit("wish", { id, market: "JP", goal: { targetMinor: 2900 } });
  await Library.edit("wish", { id: second, archived: true });
  const file = await Library.personalData();
  await Library.edit("wish", { id, add: false });
  const deletion = await Library.personalData();
  await Library.restore(backup({ account: { xuid: "1" } }));
  expect((await Library.mergePersonal(file, "preview")).count).toBe(3);
  expect(JSON.parse(await Library.backup()).data.wishlist).toEqual({});
  await Library.mergePersonal(file, "remote");
  const data = JSON.parse(await Library.backup()).data;
  expect(data.wishLists.Favorites).toEqual({ ids: [id], budgets: { JP: 5800 } });
  expect(data.wishlist[id].regions.JP.targetMinor).toBe(2900);
  expect(data.wishlist[id].regions.US.prices).toEqual(price.prices);
  expect(data.wishlist[second].archived).toBe(true);
  expect((await Library.mergePersonal(file, "preview")).count).toBe(0);
  await Library.mergePersonal(deletion, "remote");
  await Library.mergePersonal(file, "remote");
  const after = JSON.parse(await Library.backup()).data;
  expect(after.wishLists.Favorites.ids).toEqual([]);
  expect(Object.keys(after.wishlist)).toEqual([second]);
  expect(JSON.parse(file).orders).toBe(undefined);
});
