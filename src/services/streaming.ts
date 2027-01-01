export type StreamMode = "cloud" | "console";
export type StreamRegion = { name: string; baseUri?: string; latency?: number | null };
export type StreamMessage = { type: "regions"; regions: StreamRegion[] } |
  { type: "server"; region: string } | { type: "unavailable" | "network" };

export const validStreamRegion = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

export function sortedStreamRegions(regions: StreamRegion[]) {
  return regions.slice().sort((a, b) => ((a.latency ?? Infinity) - (b.latency ?? Infinity)) || a.name.localeCompare(b.name));
}

export function streamUrl(mode: StreamMode, productId?: string) {
  if (mode === "console") return "https://play.xbox.com/remoteplay";
  return "https://www.xbox.com/play" + (productId && /^[A-Z0-9]{12}$/.test(productId) ? "/games/" + productId : "");
}

export function enhancedStreamUrl(productId?: string) {
  return "https://play.xbox.com/migration/clear?returnUrl=" + encodeURIComponent(streamUrl("cloud", productId));
}

export function streamPage(url: string) {
  try {
    const page = new URL(url);
    return page.protocol === "https:" && !page.username && !page.password && !page.port &&
      (page.hostname === "play.xbox.com" || (page.hostname === "www.xbox.com" &&
        /^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:play|remoteplay)(?:\/|$)/i.test(page.pathname)));
  } catch { return false; }
}

export function streamMessage(raw: string): StreamMessage | undefined {
  if (raw.length > 32768) return;
  try {
    const data = JSON.parse(raw);
    if (!data || data.channel !== "xbox-library-stream") return;
    if (data.type === "regions" && Array.isArray(data.regions) && data.regions.length <= 64 &&
        data.regions.every((region: StreamRegion) => region && validStreamRegion(region.name) &&
          (region.baseUri === undefined || streamOrigin(region.baseUri)) &&
          (region.latency == null || (typeof region.latency === "number" && Number.isFinite(region.latency) && region.latency >= 0 && region.latency <= 30000)))) {
      return { type: "regions", regions: sortedStreamRegions([...new Map<string, StreamRegion>(data.regions.map((region: StreamRegion) =>
        [region.name, { name: region.name, ...(region.baseUri !== undefined ? { baseUri: streamOrigin(region.baseUri) } : {}),
          ...(region.latency !== undefined ? { latency: region.latency } : {}) }] as const)).values()]) };
    }
    if (data.type === "server" && validStreamRegion(data.region)) return { type: "server", region: data.region };
    if (data.type === "unavailable" || data.type === "network") return { type: data.type };
  } catch { }
}

function streamOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 256) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        url.hostname.endsWith(".gssv-play-prod.xboxlive.com")) return url.origin + "/";
  } catch { }
}

// Region selection follows Better xCloud's login-response contract; see docs/webview-play.md.
export function streamScript(region: string) {
  const preferred = validStreamRegion(region) ? region : "auto";
  return String.raw`(function (preferred) {
    if (window.top !== window || location.protocol !== "https:" ||
        !["www.xbox.com", "play.xbox.com"].includes(location.hostname) || window.__xboxLibraryStream) return;
    if (location.hostname === "www.xbox.com" && !/^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:play|remoteplay)(?:\/|$)/i.test(location.pathname)) return;
    window.__xboxLibraryStream = true;
    const request = window.fetch.bind(window);
    let regions = [];
    let loginAttempt = 0;
    const send = (type, fields = {}) => {
      try { window.nsh.postMessage(JSON.stringify({ channel: "xbox-library-stream", type, ...fields })); } catch (_) {}
    };
    const endpoint = value => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
          url.hostname.endsWith(".gssv-play-prod.xboxlive.com") ? url : null;
      } catch (_) { return null; }
    };
    const sendRegions = () => send("regions", { regions: regions.map(item => ({ name: item.name,
      baseUri: endpoint(item.baseUri).origin + "/" })) });
    const samples = new Map();
    window.__xboxLibraryCancelSamples = () => { for (const controller of samples.values()) controller.abort(); samples.clear(); };
    window.__xboxLibrarySample = async (id, origin) => {
      let latency = null;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        if (!Number.isSafeInteger(id) || samples.size >= 4 || !regions.some(region => endpoint(region.baseUri).origin + "/" === origin)) return;
        samples.set(id, controller);
        const started = performance.now();
        await request(origin, {method:"HEAD",mode:"no-cors",credentials:"omit",referrerPolicy:"no-referrer",
          cache:"no-store",redirect:"error",signal:controller.signal});
        latency = Math.max(0, performance.now() - started);
      } catch (_) { }
      finally {
        clearTimeout(timeout);
        samples.delete(id);
        try { window.nsh.postMessage(JSON.stringify({channel:"xbox-library-sample",id,latency})); } catch (_) {}
      }
    };
    window.addEventListener("pagehide", () => { loginAttempt++; window.__xboxLibraryCancelSamples(); });
    window.fetch = async function (input, init) {
      const url = endpoint(typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url);
      const login = url && !url.hostname.startsWith("xhome.") && url.pathname.endsWith("/v2/login/user");
      const play = url && url.pathname.endsWith("/sessions/cloud/play");
      const attempt = login ? ++loginAttempt : 0;
      if (login) {
        window.__xboxLibraryCancelSamples();
        if (regions.length) { regions = []; sendRegions(); }
      }
      let response;
      try { response = await request(input, init); }
      catch (error) { if (play || (login && attempt === loginAttempt)) send("network"); throw error; }
      if (login && attempt !== loginAttempt) return response;
      if (!login && !play) return response;
      if (!response.ok) return response;
      if (play) {
        const actual = regions.find(item => endpoint(item.baseUri).origin === url.origin);
        if (actual) send("server", { region: actual.name });
        else if (preferred !== "auto") send("unavailable");
        return response;
      }
      try {
        const data = await response.clone().json();
        if (attempt !== loginAttempt) return response;
        const offered = data && data.offeringSettings && data.offeringSettings.regions;
        if (!Array.isArray(offered) || offered.length > 64) {
          if (preferred !== "auto") send("unavailable");
          return response;
        }
        const selectable = data.offeringSettings.allowRegionSelection !== false;
        const defaultRegion = selectable ? undefined : offered.find(item => item && item.isDefault === true);
        regions = offered.filter(item => item && typeof item.name === "string" &&
          /^[A-Za-z0-9_-]{1,64}$/.test(item.name) && typeof item.baseUri === "string" && item.baseUri.length <= 256 &&
          endpoint(item.baseUri) && (selectable || item === defaultRegion));
        sendRegions();
        if (preferred === "auto") return response;
        const selected = regions.find(item => item.name.toUpperCase() === preferred.toUpperCase());
        if (!selected) { send("unavailable"); return response; }
        if (!selectable) return response;
        data.offeringSettings.regions = [{ ...selected, isDefault: true }];
        const body = JSON.stringify(data);
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        headers.delete("content-encoding");
        const result = new Response(body, { status: response.status, statusText: response.statusText, headers });
        Object.defineProperty(result, "url", { value: response.url });
        return result;
      } catch (_) {
        if (attempt === loginAttempt && preferred !== "auto") send("unavailable");
        return response;
      }
    };
  })(` + JSON.stringify(preferred) + ");";
}
