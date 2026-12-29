import { afterEach, expect, test } from "nsh/test";
import { alternateStoreImage, firstAvailableUrl, storeImage } from "../src/core/urls";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("URL probing tries HEAD in order and stops at the first success", async () => {
  const requests: [string, string | undefined, string | undefined][] = [];
  globalThis.fetch = async (input, init) => {
    requests.push([String(input), init?.method, init?.redirect]);
    return new Response(null, { status: requests.length === 1 ? 404 : 200 });
  };
  const urls = ["https://first.example/", "https://second.example/", "https://third.example/"];
  expect(await firstAvailableUrl(urls, new AbortController().signal)).toBe(urls[1]);
  expect(requests).toEqual([[urls[0], "HEAD", "error"], [urls[1], "HEAD", "error"]]);
});

test("URL probing returns nothing when every request fails", async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    if (++requests === 1) throw new Error("offline");
    return new Response(null, { status: 503 });
  };
  expect(await firstAvailableUrl(["https://first.example/", "https://second.example/"], new AbortController().signal)).toBe(undefined);
  expect(requests).toBe(2);
});

test("URL probing stops when the caller cancels", async () => {
  const controller = new AbortController();
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    controller.abort();
    return new Response(null, { status: 200 });
  };
  expect(await firstAvailableUrl(["https://first.example/", "https://second.example/"], controller.signal)).toBe(undefined);
  expect(requests).toBe(1);
  expect(await firstAvailableUrl(["https://first.example/"], controller.signal)).toBe(undefined);
  expect(requests).toBe(1);
});

test("store images use the alternate Microsoft host and keep an explicit size query", () => {
  expect(storeImage("https://store-images.s-microsoft.com/image/a.png", 400))
    .toBe("https://store-images.microsoft.com/image/a.png?w=400");
  expect(storeImage("https://store-images.microsoft.com/image/a.png"))
    .toBe("https://store-images.microsoft.com/image/a.png");
  expect(storeImage("https://store-images.s-microsoft.com/image/a.png?q=90&w=480", 400))
    .toBe("https://store-images.microsoft.com/image/a.png?q=90&w=480");
  expect(storeImage("https://images-eds-ssl.xboxlive.com/image?url=abc", 160))
    .toBe("https://images-eds-ssl.xboxlive.com/image?url=abc");
});

test("store image alternates swap only the Microsoft image host", () => {
  expect(alternateStoreImage("https://store-images.microsoft.com/image/a.png?w=400"))
    .toBe("https://store-images.s-microsoft.com/image/a.png?w=400");
  expect(alternateStoreImage("https://store-images.s-microsoft.com/image/a.png?w=400"))
    .toBe("https://store-images.microsoft.com/image/a.png?w=400");
  expect(alternateStoreImage("https://images-eds-ssl.xboxlive.com/image?url=abc")).toBe("");
});
