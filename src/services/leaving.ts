import type { Game } from "../core/state";

const catalog = "https://catalog.gamepass.com/sigls/v3?language=en-us&market=US";
const feeds = {
  console: ["393f05bf-e596-4ef6-9487-6d4fa0eab987", "ConsoleGen8%3BConsoleGen9", "cfq7ttc0khs0"],
  pc: ["cc7fc951-d00f-410e-9e02-5e4628e04163", "pc", "cfq7ttc0kgq8"],
} as const;

type Platform = keyof typeof feeds;
export type LeavingCatalog = { console: string[] | null; pc: string[] | null; checkedAt: number };

export function catalogIds(body: unknown, expected: string): string[] {
  if (!Array.isArray(body) || !body.length || body.length > 5000 || body[0]?.siglId?.toLowerCase() !== expected) {
    throw new Error("Invalid Game Pass catalog");
  }
  return body.slice(1).map(item => {
    if (typeof item?.id !== "string" || !/^[a-z0-9]{12}$/i.test(item.id)) throw new Error("Invalid product ID");
    return item.id.toUpperCase();
  });
}

async function loadPlatform(platform: Platform): Promise<string[]> {
  const [id, context, subscription] = feeds[platform];
  const response = await fetch(`${catalog}&id=${id}&platformContext=${context}&subscriptionContext=${subscription}`, {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Game Pass catalog request failed");
  const body = await response.text();
  if (body.length > 1_000_000) throw new Error("Game Pass catalog response too large");
  return catalogIds(JSON.parse(body), id);
}

export async function leavingCatalog(): Promise<LeavingCatalog> {
  const [console, pc] = await Promise.all([
    loadPlatform("console").catch(() => null), loadPlatform("pc").catch(() => null),
  ]);
  if (!console && !pc) throw new Error("Game Pass catalog unavailable");
  return { console, pc, checkedAt: Date.now() };
}

export function needsLeavingCheck(game: Game) {
  return game.gamePass === true && game.owned === false && game.mark?.status !== "finished";
}

export function leavingMatches(games: readonly Game[], data: LeavingCatalog) {
  const console = new Set(data.console ?? []);
  const pc = new Set(data.pc ?? []);
  return games.filter(needsLeavingCheck).flatMap(game => {
    const product = typeof game.productId === "string" ? game.productId.toUpperCase() : undefined;
    const base = game.baseProductIds?.length === 1 && typeof game.baseProductIds[0] === "string"
      ? game.baseProductIds[0].toUpperCase() : undefined;
    const matches = (id?: string) => !!id && (console.has(id) || pc.has(id));
    const selected = matches(product) ? product : matches(base) ? base : undefined;
    if (!selected) return [];
    return [{ game, console: console.has(selected), pc: pc.has(selected), base: selected !== product }];
  });
}
