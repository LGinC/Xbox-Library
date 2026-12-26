import { afterEach, expect, test } from "nsh/test";
import { firstAvailableUrl } from "../src/core/urls";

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
