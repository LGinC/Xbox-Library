import { expect, test } from "nsh/test";
import { open } from "./openApp";
import { catalog, productId } from "./fixtures/xbox";

const endpoint = "POST https://emerald.xboxservices.com/xboxcomfd/products*";

test("oversized store responses fail before display and a slow retry times out", async () => {
  const body = JSON.stringify({ productSummaries: [{ productId, ratingCount: 10 }] });
  let attempts = 0;
  const app = await open("../App.tsx", { width: 1220, height: 800, clock: { time: Date.UTC(2026, 11, 29) },
    storage: { testLibrary: JSON.stringify({ lang: "en", settings: { online: true },
      games: [{ id: "game", productId, name: "Game", source: "manual", owned: true }] }) },
    network: { [catalog]: { body: { Products: [] } },
      [endpoint]: () => ++attempts === 1 ? { body: body.padEnd(2_000_001) } : { delay: 11_000, body },
    } });
  app.clock!.pause();
  await app.press("id:game-game");
  await app.waitFor("id:store-product-retry");
  await app.press("id:store-product-retry");
  await app.waitUntil(() => attempts === 2);
  await app.clock!.runFor(10_001);
  await app.waitFor("id:store-product-retry");
  await app.clock!.runFor(1_000);
  expect(app.shows("id:store-rating")).toBe(false);
  expect(attempts).toBe(2);
});
