import { expect, open, test } from "nsh/test";
import english from "../locales/en.json";

const search = "GET https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest*";
const id = "9NKX70BBCDRN", other = "9P1HX37NMJLT";
const product = { ProductId: id, Title: "Forza", Type: "Game", Icon: "//store-images.s-microsoft.com/image/cover" };
const body = { Results: [{ Products: [product] }, { Products: [{ ...product, ProductId: other }] }] };
const storage = { testLibrary: JSON.stringify({ lang: "en", games: [], settings: { online: true } }) };

test("manual Store selections survive switching to offline and combine with pasted titles", async () => {
  const app = await open("../App.tsx", { storage, width: 1220, height: 900, network: { [search]: { body } } });
  await app.type("id:titles", "Forza\nHades");
  await app.press("id:store-platform");
  await app.press("PC");
  await app.type("id:store-query", "Forza & 5");
  await app.press("id:store-find");
  await app.waitFor("id:store-add-" + id);
  expect(app.shows("id:store-add-" + other)).toBe(true);
  await app.press("id:store-add-" + id);
  expect(app.value("id:titles")).toBe("Forza\nHades");
  expect(app.requests().some(req => req.url.includes("platformdependencyname=Windows.Desktop") && req.url.includes("query=Forza%20%26%205"))).toBe(true);
  await app.press(english.source);
  expect(app.shows("id:store-find")).toBe(false);
  expect(app.shows("id:store-selected-" + id)).toBe(true);
  await app.press("id:submit");
  await app.waitFor("id:game-p:" + id);
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games.map((game: { id: string }) => game.id)).toEqual(["p:" + id, "m:hades"]);
  expect(data.games[0].productId).toBe(id);
  expect(data.games[0].img).toBe("https://store-images.s-microsoft.com/image/cover");
  expect(data.games[0].devices).toEqual(["PC"]);
  expect(data.settings.online).toBe(false);
  await app.press("id:game-p:" + id);
  expect(app.shows(english["tag.history"])).toBe(false);
});

test("Discover retries failed searches and keeps the page open when adding an edition", async () => {
  let failed = true;
  const app = await open("../App.tsx", { storage, width: 1220, height: 900, network: {
    [search]: () => failed ? { status: 503 } : { body },
  } });
  await app.press("id:discover");
  await app.press("id:discover-search");
  await app.type("id:store-query", "Forza");
  await app.press("id:store-find");
  await app.waitFor(english["store.failed"]);
  failed = false;
  await app.press("id:store-find");
  await app.waitFor("id:store-add-" + id);
  await app.press("id:store-preview-" + id);
  await app.waitFor("id:catalog-details");
  await app.press("id:close");
  expect(JSON.parse(app.storage().testLibrary).games).toEqual([]);
  await app.press("id:store-add-" + id);
  await app.waitFor(english["storeSearch.inLibrary"]);
  expect(app.shows("id:store-add-" + other)).toBe(true);
  expect(app.shows("id:discover-page")).toBe(true);
  const data = JSON.parse(app.storage().testLibrary);
  expect(data.games[0].devices).toEqual(["Xbox"]);
  expect(data.games[0].owned).toBe(false);
  expect(app.requests().filter(req => req.url.includes("/autosuggest?")).length).toBe(2);
});
