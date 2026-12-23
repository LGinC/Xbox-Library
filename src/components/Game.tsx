import { Image, Text, token, View } from "nsh";
import { fmtH, HU, nf } from "../core/i18n.js";
import type { Game } from "../core/state";
import { muted, primary } from "../ui/controls";

export const hours = (v?: number | null) => v == null ? "—" : fmtH(v) + " " + HU();

export function Cover(p: { game: Game; width?: number; height: number }) {
  const title = () => p.game.title;
  const palette = [token("cover-1"), token("cover-2"), token("cover-3"), token("cover-4"), token("cover-5")];
  return <View class="items-center justify-center overflow-hidden rounded-md"
      style={{ width: p.width ?? "100%", height: p.height, backgroundColor: palette[title().codePointAt(0)! % palette.length] }}>
    <Text class="font-bold text-foreground/80" style={{ fontSize: p.height > 80 ? 30 : 16 }}>
      {title().split(/\s+/).slice(0, 2).map((s: string) => Array.from(s)[0]).join("").toUpperCase()}
    </Text>
    {p.game.image && <Image class="absolute inset-0 w-full h-full" style={{ objectFit: "cover" }} src={p.game.image!} />}
  </View>;
}

export function Score(p: { n?: number; critic?: boolean }) {
  const tone = () => {
    if (p.n == null) return muted;
    const score = p.critic ? p.n : p.n * 10;
    return score >= 75 ? primary : score >= 50 ? token("warning") : token("destructive");
  };
  return <Text class="font-bold text-base" style={{ color: tone() }}>{p.n == null ? "—" : nf(p.n, p.critic ? 0 : 1)}</Text>;
}
