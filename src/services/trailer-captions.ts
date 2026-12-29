export type TrailerCue = { start: number; end: number; text: string };

type Segment = { url: string; start: number; map?: string };

function trusted(raw: string, base?: string) {
  if (!raw || /[\\"@\s]/.test(raw)) return;
  const url = URL.parse(raw, base);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return;
  const xbox = url.hostname === "cdn.trailers.xboxservices.com";
  const dynamic = url.hostname === "cdn-dynmedia-1.microsoft.com" &&
    url.pathname.startsWith("/is/content/microsoftassets/") &&
    (!base || base.startsWith("https://cdn-dynmedia-1.microsoft.com/is/content/microsoftassets/"));
  if (xbox || dynamic) return url.href;
}

async function text(url: string, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const response = await fetch(url, { signal: timeout, redirect: "error", credentials: "omit" });
  if (!response.ok || Number(response.headers.get("content-length")) > 256 * 1024) throw new Error("Invalid captions");
  const content = await response.text();
  if (timeout.aborted || content.length > 256 * 1024) throw new Error("Invalid captions");
  return content;
}

function time(value: string) {
  const parts = value.split(":").map(Number);
  const seconds = parts.pop();
  const minutes = parts.pop();
  const hours = parts.pop() ?? 0;
  if (seconds === undefined || minutes === undefined || seconds >= 60 || minutes >= 60) return NaN;
  return hours * 3600 + minutes * 60 + seconds;
}

function parse(text: string) {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(source)) throw new Error("Invalid captions");
  const mapping = /^X-TIMESTAMP-MAP\s*=\s*(?:LOCAL:([^,\n]+),MPEGTS:(\d+)|MPEGTS:(\d+),LOCAL:([^,\n]+))/m.exec(source);
  const local = mapping ? time(mapping[1] ?? mapping[4]) : 0;
  const mpeg = mapping ? Number(mapping[2] ?? mapping[3]) / 90000 : 0;
  const cues: TrailerCue[] = [];
  const timestamp = /^(\d{2,}:)?\d{2}:\d{2}\.\d{3}$/;
  for (const block of source.split(/\n[ \t]*\n/).slice(1)) {
    const lines = block.split("\n");
    if (/^(NOTE(?:\s|$)|STYLE$|REGION$)/.test(lines[0])) continue;
    const index = lines.findIndex(line => line.includes("-->"));
    if (index < 0) continue;
    const match = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines[index].trim());
    if (!match || !timestamp.test(match[1]) || !timestamp.test(match[2])) continue;
    const start = time(match[1]);
    const end = time(match[2]);
    const words = lines.slice(index + 1).join("\n")
      .replace(/<\/?(?:c(?:\.[^ >]*)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|b|i|u|ruby|rt)>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "")
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, entity: string) => ({
        amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", lrm: "\u200e", rlm: "\u200f",
      } as Record<string, string>)[entity]);
    if (Number.isFinite(start) && end > start && words.trim()) cues.push({ start, end, text: words });
  }
  if (!Number.isFinite(local) || !Number.isFinite(mpeg)) throw new Error("Invalid captions");
  return { cues, mapping: mapping ? { local, mpeg } : undefined };
}

function segments(url: string, manifest: string) {
  const lines = manifest.replace(/\r\n?/g, "\n").split("\n").map(line => line.trim());
  if (lines[0] !== "#EXTM3U" || !lines.includes("#EXT-X-ENDLIST")) throw new Error("Invalid captions");
  const result: Segment[] = [];
  let start = 0;
  let duration: number | undefined;
  let map: string | undefined;
  for (const line of lines.slice(1)) {
    // shortcut: encrypted and byte-range subtitles need a media parser when encountered.
    if (line.startsWith("#EXT-X-BYTERANGE") || line.startsWith("#EXT-X-STREAM-INF") ||
        line.startsWith("#EXT-X-KEY:") && !line.includes("METHOD=NONE")) throw new Error("Unsupported captions");
    if (line.startsWith("#EXT-X-MAP:")) {
      if (line.includes("BYTERANGE=")) throw new Error("Unsupported captions");
      const raw = /(?:^|,)URI="([^"\n]+)"/.exec(line.slice(11))?.[1];
      map = raw && trusted(raw, url);
      if (!map || !/\.(?:vtt|webvtt)$/i.test(URL.parse(map)?.pathname ?? "")) throw new Error("Invalid captions");
    } else if (line.startsWith("#EXTINF:")) {
      duration = Number(line.slice(8).split(",")[0]);
      if (!Number.isFinite(duration) || duration < 0) throw new Error("Invalid captions");
    } else if (line && !line.startsWith("#")) {
      const uri = trusted(line, url);
      if (duration === undefined || !uri || !/\.(?:vtt|webvtt)$/i.test(URL.parse(uri)?.pathname ?? "")) {
        throw new Error("Invalid captions");
      }
      result.push({ url: uri, start, map });
      if (result.length > 512) throw new Error("Invalid captions");
      start += duration;
      duration = undefined;
    }
  }
  return result;
}

export async function loadTrailerCaptions(url: string, signal: AbortSignal): Promise<TrailerCue[]> {
  const source = trusted(url);
  if (!source || !/\.(?:m3u8|vtt|webvtt)$/i.test(URL.parse(source)?.pathname ?? "") || signal.aborted) return [];
  const content = await text(source, signal);
  if (!content.trimStart().startsWith("#EXTM3U")) return parse(content).cues;
  const files = segments(source, content);
  const maps = new Map<string, Promise<string>>();
  const parsed: ReturnType<typeof parse>[] = [];
  let total = 0;
  for (let index = 0; index < files.length; index += 8) {
    const group = await Promise.all(files.slice(index, index + 8).map(async file => {
      if (file.map && !maps.has(file.map)) maps.set(file.map, text(file.map, signal));
      const header = file.map ? await maps.get(file.map) : "";
      const body = await text(file.url, signal);
      total += body.length;
      if (total > 4 * 1024 * 1024) throw new Error("Invalid captions");
      return parse(body.replace(/^\uFEFF/, "").startsWith("WEBVTT") ? body : `${header}\n${body}`);
    }));
    parsed.push(...group);
  }
  const first = parsed.findIndex(item => item.mapping);
  const origin = first < 0 ? undefined : parsed[first].mapping;
  const cues: TrailerCue[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < parsed.length; index++) {
    const { mapping } = parsed[index];
    let offset = 0;
    if (mapping && origin) {
      const period = 2 ** 33 / 90000;
      let difference = mapping.mpeg - origin.mpeg;
      if (difference < -period / 2) difference += period;
      if (difference > period / 2) difference -= period;
      offset = difference - mapping.local + origin.local + files[first].start;
    }
    for (const cue of parsed[index].cues) {
      const start = Math.round((cue.start + offset) * 1000) / 1000;
      const end = Math.round((cue.end + offset) * 1000) / 1000;
      const key = `${start}\n${end}\n${cue.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        cues.push({ ...cue, start, end });
      }
    }
  }
  return cues.sort((left, right) => left.start - right.start || left.end - right.end);
}

export function trailerCaptionText(cues: TrailerCue[], position: number) {
  return cues.filter(cue => cue.start <= position && position < cue.end).map(cue => cue.text).join("\n");
}
