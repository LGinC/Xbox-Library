import { expect, test, type ViewLayout } from "nsh/test";
import { open } from "./openApp";

function contains(parent: ViewLayout, child: ViewLayout) {
  return child.x >= parent.x - 1 && child.y >= parent.y - 1 &&
    child.x + child.width <= parent.x + parent.width + 1 && child.y + child.height <= parent.y + parent.height + 1;
}

function overlap(first: ViewLayout, second: ViewLayout) {
  return first.x < second.x + second.width - 1 && second.x < first.x + first.width - 1 &&
    first.y < second.y + second.height - 1 && second.y < first.y + first.height - 1;
}

for (const [width, lang, fontScale] of [[320, "zh-CN", 1], [360, "de", 1], [640, "zh-CN", 1], [1220, "ar", 1], [360, "de", 1.6]] as const) {
  test(`catalog metadata stays inside its row at ${width}px in ${lang} with font scale ${fontScale}`, async () => {
    const productId = "9NBFGKQLMV33", now = Date.UTC(2026, 11, 31);
    const app = await open("../App.tsx", { platform: width < 640 ? "android" : "windows", width, height: 1200, fontScale, reducedMotion: true, clock: { time: now },
      storage: { testLibrary: JSON.stringify({ lang, games: [{ id: "one", name: "《战地风云™ 2042》Xbox One", productId, source: "manual", owned: true }],
        mc: { one: { status: "ok", meta: 68, genres: [], ts: now } }, hltb: { one: { status: "ok", main: 43, ts: now } } }) },
      network: { "POST https://emerald.xboxservices.com/xboxcomfd/browse*": { body: {
        channels: { LIST: { products: [{ productId }], encodedCT: "" } },
        productSummaries: [{ productId, title: "《战地风云™ 2042》Xbox One", availableOn: ["XboxOne", "XboxSeriesX"],
          preferredSkuId: "0010", specificPrices: { purchaseable: [{ skuId: "0010", eligibilityInfo: { eligibility: "None" },
            availabilityActions: ["Purchase"], listPrice: 2.99, msrp: 59.99, currency: "USD", endDateUtc: "2099-01-01T00:00:00Z" }] } }],
      } } },
    });
    await app.waitFor("id:discover");
    await app.press("id:discover");
    await app.waitFor("id:discover-store");
    const navigation = app.layout("id:discover-navigation")!;
    await app.press("id:discover-store");
    await app.waitFor("id:ranking-" + productId);
    const row = app.layout("id:ranking-open-" + productId)!;
    const time = app.layout("text:" + app.texts().find(text => text.startsWith("HLTB")))!;
    const platforms = app.layout("text:Xbox One · Xbox Series X|S")!;
    const tab = app.layout("id:discover-store")!;
    expect(tab.y >= navigation.y - 1 && tab.y + tab.height <= navigation.y + navigation.height + 1).toBe(true);
    const card = app.layout("id:ranking-catalog")!;
    expect(card.x >= -1 && card.x + card.width <= width + 1).toBe(true);
    expect(app.layout("id:ranking-catalog")!.y >= navigation.y + navigation.height - 1).toBe(true);
    expect(contains(row, time)).toBe(true);
    expect(contains(row, platforms)).toBe(true);
    expect(platforms.y >= time.y + time.height - 1).toBe(true);
  }, 60000);
}

for (const fontScale of [1, 1.6]) {
  test(`long action and dialog title fit with font scale ${fontScale}`, async () => {
    const app = await open("./fixtures/Layout.tsx", { width: 360, height: 800, fontScale });
    const action = app.layout("id:long-action")!;
    const label = app.layout("text:A very long translated action label that needs multiple lines")!;
    expect(contains(action, label)).toBe(true);
    await app.press("id:open-sheet");
    const heading = app.layout("text:A very long translated dialog title that needs multiple lines")!;
    const close = app.layout("id:close")!;
    expect(overlap(heading, close)).toBe(false);
    expect(close.x >= 0 && close.x + close.width <= 360).toBe(true);
  }, 60000);
}
