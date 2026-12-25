import { computed, Image, openUrl, signal, Text, token, View } from "nsh";
import { fmtH, HU, nf } from "../core/i18n.js";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { sameData, state, type Game } from "../core/state";
import { storeImage, XBOX_STORE } from "../core/urls";
import { attempt, languages } from "../store";
import { Action, muted, primary } from "../ui/controls";

export const hours = (v?: number | null) => v == null ? "—" : fmtH(v) + " " + HU();

const languageNames: Record<string, string> = {
  "zh-Hans": "简体中文", "zh-Hant": "繁體中文", az: "Azərbaycanca", cs: "Čeština", sk: "Slovenčina",
  id: "Bahasa Indonesia", ms: "Bahasa Melayu", bs: "Bosanski", hr: "Hrvatski", sr: "Srpski",
  no: "Norsk", nb: "Bokmål", nn: "Nynorsk", da: "Dansk", sv: "Svenska", fi: "Suomi",
  ja: "日本語", ko: "한국어", th: "ไทย", vi: "Tiếng Việt", hi: "हिन्दी", ar: "العربية", he: "עברית",
  de: "Deutsch", fr: "Français", it: "Italiano", es: "Español", pt: "Português", nl: "Nederlands",
  pl: "Polski", hu: "Magyar", ro: "Română", el: "Ελληνικά", ru: "Русский", uk: "Українська",
  bg: "Български", sl: "Slovenščina", et: "Eesti", lv: "Latviešu", lt: "Lietuvių", ca: "Català",
  ...languages,
};
export const languageName = (tag: string) => languageNames[tag] ?? tag;

export function LanguageBadge(p: { id: string; tag: string }) {
  const local = () => p.tag === state().lang;
  return <View testID={p.id} class="rounded px-1.5 py-0.5"
      style={{ backgroundColor: local() ? token("button-lit") : token("warning") }}>
    <Text class="text-xs font-semibold line-clamp-1" style={{ color: local() ? token("button-foreground") : token("primary-foreground") }}>
      {languageName(p.tag)}
    </Text>
  </View>;
}

export function Cover(p: { game: Game; width?: number; height: number }) {
  const title = () => p.game.title;
  const image = computed(() => {
    const url = p.game.image;
    return url && p.width && p.width <= 64 ? storeImage(url, 160) : url;
  });
  const palette = [token("cover-1"), token("cover-2"), token("cover-3"), token("cover-4"), token("cover-5")];
  return <View class="items-center justify-center overflow-hidden rounded-md"
      style={{ width: p.width ?? "100%", height: p.height, backgroundColor: palette[title().codePointAt(0)! % palette.length] }}>
    <Text class="font-bold text-foreground/80" style={{ fontSize: p.height > 80 ? 30 : 16 }}>
      {title().split(/\s+/).slice(0, 2).map((s: string) => Array.from(s)[0]).join("").toUpperCase()}
    </Text>
    {image() && <Image class="absolute inset-0 w-full h-full" style={{ objectFit: "cover" }} src={image()!} />}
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

export function Extras(p: { game?: Game }) {
  const open = signal(!!p.game);
  const items = computed(() => {
    const game = p.game;
    return game ? state().extras.filter(extra => game.productId === extra.parentProductId ||
      game.baseProductIds?.includes(extra.parentProductId)) : state().extras;
  });
  const visible = computed(() => open() ? items() : [], { equals: sameData });
  return <View class={items().length ? "gap-2 items-start" : "hidden"}>
    <Action label={t("app.extras", { count: items().length })} active={open()} tap={() => open.set(!open())} />
    {visible().map(extra => <Button class="w-full py-2 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
        onPress={() => attempt(() => openUrl(XBOX_STORE + encodeURIComponent(extra.productId)))}>
      <Text class="text-sm text-foreground">{extra.subscription === "GamesWithGold" ? "Games with Gold  ·  " : ""}{extra.igdbId ? "DLC  ·  " : ""}{!p.game && extra.parentName && !extra.name.startsWith(extra.parentName) ? extra.parentName + "  ·  " : ""}{extra.name}</Text>
    </Button>)}
  </View>;
}
