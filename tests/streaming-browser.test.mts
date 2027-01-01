import test from "node:test";
import assert from "node:assert/strict";
import { streamMessage, streamScript } from "../src/services/streaming.ts";

const expect = (value: unknown) => ({
  toBe: (expected: unknown) => assert.strictEqual(value, expected),
  toEqual: (expected: unknown) => assert.deepStrictEqual(value, expected),
});

const japan = { name: "JapanEast", baseUri: "https://japaneast.gssv-play-prod.xboxlive.com", isDefault: true };
const korea = { name: "KoreaCentral", baseUri: "https://koreacentral.gssv-play-prod.xboxlive.com", isDefault: false };
const login = "https://xgpuweb.gssv-play-prod.xboxlive.com/v2/login/user";
const offering = () => ({ gsToken: "private-token", offeringSettings: { regions: [japan, korea], other: true } });

function browser(region: string, respond: (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>, page = "https://play.xbox.com/") {
  const messages: string[] = [];
  const requests: { input: Parameters<typeof fetch>[0]; init?: RequestInit }[] = [];
  let pagehide = () => {};
  const window = { top: null as unknown, addEventListener: (name: string, listener: () => void) => { if (name === "pagehide") pagehide = listener; },
    fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) => { requests.push({ input, init }); return respond(input, init); },
    nsh: { postMessage: (data: string) => messages.push(data) } };
  window.top = window;
  new Function("window", "location", streamScript(region))(window, new URL(page));
  return { fetch: window.fetch, messages, requests, hasProbe: () => "__xboxLibraryProbe" in window, hide: () => pagehide(),
    sample: (id: number, origin: string) => (window as unknown as { __xboxLibrarySample: (id:number, origin:string) => Promise<void> }).__xboxLibrarySample(id,origin) };
}

test("native-requested samples are anonymous and restricted to offered origins", async () => {
  const client = browser("auto", async (_input, init) => init?.method === "HEAD" ? new Response(null, { status: 404 }) : Response.json(offering()));
  await client.fetch(login);
  await client.sample(1,"https://evil.example/");
  expect(client.requests.filter(request => request.init?.method === "HEAD").length).toBe(0);
  await client.sample(2,japan.baseUri + "/");
  const requests = client.requests.filter(request => request.init?.method === "HEAD");
  expect(requests.length).toBe(1);
  expect(requests[0].init?.credentials).toBe("omit");
  expect(requests[0].init?.referrerPolicy).toBe("no-referrer");
  expect(requests[0].init?.redirect).toBe("error");
  expect(requests[0].init?.cache).toBe("no-store");
  expect(requests[0].init?.headers).toBe(undefined);
  const report = JSON.parse(client.messages.at(-1)!);
  expect(report.channel).toBe("xbox-library-sample");
  expect(report.latency >= 0).toBe(true);
});

test("chooses only an offered region and reports the actual session server without sending credentials", async () => {
  const client = browser("KOREACENTRAL", async () => Response.json(offering()));
  const response = await client.fetch(new Request(login, { method: "POST" }));
  expect((await response.clone().json()).offeringSettings.regions).toEqual([{ ...korea, isDefault: true }]);
  expect(JSON.parse(await response.text()).gsToken).toBe("private-token");
  expect(streamMessage(client.messages[0])).toEqual({ type: "regions", regions: [
    { name: "JapanEast", baseUri: japan.baseUri + "/" }, { name: "KoreaCentral", baseUri: korea.baseUri + "/" },
  ] });
  await client.fetch(new URL(korea.baseUri + "/sessions/cloud/play"), { method: "POST" });
  expect(client.messages.map(streamMessage).find(message => message?.type === "server")).toEqual({ type: "server", region: "KoreaCentral" });
  expect(client.messages.join("").includes("private-token")).toBe(false);
});

test("only offered HTTPS origins cross the bridge without credentials or webpage probes", async () => {
  const client = browser("auto", async () => Response.json({ gsToken: "private-token", offeringSettings: { regions: [
    { ...japan, baseUri: japan.baseUri + "/private?key=private-query#fragment" }, korea,
    { name: "Evil", baseUri: "https://evil.example/" },
    { name: "User", baseUri: "https://user:secret@japaneast.gssv-play-prod.xboxlive.com/" },
    { name: "Port", baseUri: japan.baseUri + ":444/" },
    { name: "Plain", baseUri: japan.baseUri.replace("https:", "http:") },
  ] } }));
  await client.fetch(login);
  expect(client.messages.map(streamMessage)).toEqual([{ type: "regions", regions: [
    { name: "JapanEast", baseUri: japan.baseUri + "/" }, { name: "KoreaCentral", baseUri: korea.baseUri + "/" },
  ] }]);
  expect(client.messages.join("").includes("private-token")).toBe(false);
  expect(client.messages.join("").includes("private-query")).toBe(false);
  expect(client.requests.length).toBe(1);
  expect(client.requests.some(request => request.init?.method === "HEAD")).toBe(false);
  expect(client.hasProbe()).toBe(false);
});

test("automatic and unavailable regions leave the response intact, including server restrictions", async () => {
  for (const preference of ["auto", "WestUS"]) {
    const original = Response.json(offering());
    const client = browser(preference, async () => original);
    expect(await client.fetch(login)).toBe(original);
    expect((await original.json()).offeringSettings.regions).toEqual([japan, korea]);
    expect(client.messages.map(streamMessage).some(message => message?.type === "unavailable")).toBe(preference !== "auto");
  }
  const denied = new Response("not eligible", { status: 403 });
  const client = browser("KOREACENTRAL", async () => denied);
  expect(await client.fetch(login)).toBe(denied);
  expect(await denied.text()).toBe("not eligible");
  expect(client.messages).toEqual([]);
});

test("server restrictions expose only defaults and never rewrite the login response", async () => {
  for (const preferred of ["auto", "JapanEast", "KoreaCentral"]) {
    const data = offering();
    const restricted = { ...data, offeringSettings: { ...data.offeringSettings, allowRegionSelection: false } };
    const original = Response.json(restricted);
    const client = browser(preferred, async () => original);
    expect(await client.fetch(login)).toBe(original);
    expect(await original.json()).toEqual(restricted);
    const reports = client.messages.map(streamMessage);
    expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "JapanEast"))).toBe(true);
    expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "KoreaCentral"))).toBe(false);
    expect(reports.some(message => message?.type === "unavailable")).toBe(preferred === "KoreaCentral");
    expect(client.requests.some(request => request.init?.method === "HEAD")).toBe(false);
  }
  const noDefault = Response.json({ offeringSettings: { regions: [{ ...japan, isDefault: false }, korea], allowRegionSelection: false } });
  const client = browser("KoreaCentral", async () => noDefault);
  expect(await client.fetch(login)).toBe(noDefault);
  expect(client.messages.map(streamMessage)).toEqual([{ type: "regions", regions: [] }, { type: "unavailable" }]);
  const multiple = Response.json({ offeringSettings: { regions: [japan, { ...korea, isDefault: true }], allowRegionSelection: false } });
  const second = browser("KoreaCentral", async () => multiple);
  expect(await second.fetch(login)).toBe(multiple);
  const secondReports = second.messages.map(streamMessage);
  expect(secondReports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "KoreaCentral"))).toBe(false);
  expect(secondReports.some(message => message?.type === "unavailable")).toBe(true);
  const invalidFirst = Response.json({ offeringSettings: { regions: [{ ...japan, baseUri: "https://evil.example" }, { ...korea, isDefault: true }], allowRegionSelection: false } });
  const invalid = browser("KoreaCentral", async () => invalidFirst);
  expect(await invalid.fetch(login)).toBe(invalidFirst);
  expect(invalid.messages.map(streamMessage)).toEqual([{ type: "regions", regions: [] }, { type: "unavailable" }]);
});

test("does not modify other services, sign-in pages, console sessions or invalid region responses", async () => {
  const urls = ["https://login.live.com/v2/login/user", "https://evil.example/v2/login/user",
    "https://xhome.gssv-play-prod.xboxlive.com/v2/login/user", korea.baseUri + "/sessions/home/play"];
  for (const url of urls) {
    const original = Response.json(offering());
    const client = browser("KOREACENTRAL", async () => original);
    expect(await client.fetch(url)).toBe(original);
    expect(client.messages).toEqual([]);
  }
  const original = Response.json(offering());
  const signIn = browser("KOREACENTRAL", async () => original, "https://login.live.com/");
  expect(await signIn.fetch(login)).toBe(original);
  expect(signIn.messages).toEqual([]);
  const invalid = Response.json({ offeringSettings: { regions: [{ ...korea, baseUri: "https://evil.example" }] } });
  const client = browser("KOREACENTRAL", async () => invalid);
  expect(await client.fetch(login)).toBe(invalid);
  expect(client.messages.map(streamMessage)).toEqual([{ type: "regions", regions: [] }, { type: "unavailable" }]);
});

test("changed login formats and network errors retain the original behavior with a recoverable status", async () => {
  const malformed = new Response("not json");
  const client = browser("KOREACENTRAL", async () => malformed);
  expect(await client.fetch(login)).toBe(malformed);
  expect(await malformed.text()).toBe("not json");
  expect(client.messages.map(streamMessage)).toEqual([{ type: "unavailable" }]);
  const failure = new Error("private request details");
  const offline = browser("auto", async () => { throw failure; });
  let caught: unknown;
  try { await offline.fetch(login); } catch (error) { caught = error; }
  expect(caught).toBe(failure);
  expect(offline.messages.map(streamMessage)).toEqual([{ type: "network" }]);
  expect(offline.messages.join("").includes("private")).toBe(false);
});

test("a new failed login clears previous regions", async () => {
  for (const kind of ["denied", "malformed", "missing", "offline"]) {
    let logins = 0;
    const failure = new Error("offline");
    const client = browser("auto", async () => {
      if (++logins === 1) return Response.json(offering());
      if (kind === "offline") throw failure;
      if (kind === "denied") return new Response("denied", { status: 403 });
      if (kind === "malformed") return new Response("not json");
      return Response.json({ offeringSettings: {} });
    });
    await client.fetch(login);
    client.messages.length = 0;
    let response: Response | undefined;
    let caught: unknown;
    try { response = await client.fetch(login); } catch (error) { caught = error; }
    expect(caught).toBe(kind === "offline" ? failure : undefined);
    if (kind === "denied") {
      expect(response?.status).toBe(403);
      expect(await response?.text()).toBe("denied");
    }
    if (kind === "malformed") expect(await response?.text()).toBe("not json");
    const reports = client.messages.map(streamMessage);
    expect(reports.some(message => message?.type === "regions")).toBe(true);
    expect(reports.every(message => message?.type !== "regions" || message.regions.length === 0)).toBe(true);
    expect(reports.some(message => message?.type === "network")).toBe(kind === "offline");
    expect(client.requests.length).toBe(2);
  }
});

test("older login responses and errors cannot replace newer regions or survive pagehide", async () => {
  for (const kind of ["response", "error", "pagehide"]) {
    let logins = 0;
    let release = () => {};
    const failure = new Error("old login failed");
    const original = Response.json({ offeringSettings: { regions: [japan] } });
    const client = browser("auto", async () => {
      if (++logins === 1) return new Promise<Response>((resolve, reject) => {
        release = () => kind === "error" ? reject(failure) : resolve(original);
      });
      return Response.json({ offeringSettings: { regions: [korea] } });
    });
    const older = client.fetch(login).catch(error => error);
    if (kind === "pagehide") client.hide();
    else await client.fetch(login);
    release();
    expect(await older).toBe(kind === "error" ? failure : original);
    if (kind === "pagehide") expect(client.messages).toEqual([]);
    else {
      const reports = client.messages.map(streamMessage);
      expect(reports.some(message => message?.type === "network")).toBe(false);
      expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "JapanEast"))).toBe(false);
      expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "KoreaCentral"))).toBe(true);
    }
  }
});

test("a login superseded while its body is parsed cannot publish old regions", async () => {
  let logins = 0;
  let release: (value: ReturnType<typeof offering>) => void = () => {};
  let started = () => {};
  const parsing = new Promise<void>(resolve => { started = resolve; });
  const original = { ok: true, clone: () => ({ json: () => new Promise(resolve => { release = resolve; started(); }) }) } as unknown as Response;
  const client = browser("auto", async () => {
    return ++logins === 1 ? original : Response.json({ offeringSettings: { regions: [korea] } });
  });
  const older = client.fetch(login);
  await parsing;
  await client.fetch(login);
  release(offering());
  expect(await older).toBe(original);
  const reports = client.messages.map(streamMessage);
  expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "JapanEast"))).toBe(false);
  expect(reports.some(message => message?.type === "regions" && message.regions.some(region => region.name === "KoreaCentral"))).toBe(true);
});
