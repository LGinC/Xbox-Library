import { computed, locale, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import type { StoreMedia } from "xbox-native";
import english from "../../locales/en.json";
import { compact } from "../ui/controls";

const graphics = new Map([
  ["Capability4k", "4K"], ["CapabilityHDR", "HDR"], ["CapabilityVRR", "VRR"],
  ["60fps", "60 FPS"], ["120fps", "120 FPS"],
]);

function ageLabel(rating?: string | null) {
  switch (rating) {
    case "ESRB E": return rating + " (" + t("details.allAges") + ")";
    case "ESRB E10": return "ESRB E10+";
    case "ESRB T": return "ESRB T (13+)";
    case "ESRB M": return "ESRB M (17+)";
    case "ESRB AO": return "ESRB AO (18+)";
    default: return rating;
  }
}

export function StoreFacts(p: { media: StoreMedia }) {
  const rows = computed(() => {
    const modes: string[] = [], display: string[] = [];
    for (const { name, minimum, maximum, platforms } of p.media.features) {
      const graphic = graphics.get(name);
      let label = graphic ?? t(("feature." + name) as TranslationKey);
      if (!graphic && maximum) {
        const count = minimum && minimum < maximum ? minimum + "–" + maximum : String(maximum);
        label += " " + t(minimum ? "details.playerCount" : "details.upToPlayers", { count });
      }
      if (platforms.length) label += " (" + platforms.join(" / ") + ")";
      (graphic ? display : modes).push(label);
    }
    const warnings = p.media.warnings.map(code => {
      const key = "warning." + code;
      return Object.hasOwn(english, key) ? t(key as TranslationKey) : code;
    });
    return [
      [t("details.modes"), modes.join("  ·  ")],
      [t("details.graphics"), display.join("  ·  ")],
      [t("details.ageRating"), ageLabel(p.media.ageRating)],
      [t("details.contentWarnings"), warnings.join("  ·  ")],
    ].filter(([, value]) => value);
  });
  return <View testID="store-facts" class="gap-3 rounded-lg bg-card px-4 py-3">
    {rows().map(([label, value]) => <View class={compact() ? "gap-1" : "flex-row gap-3"}>
      <Text class="text-sm text-muted-foreground" style={{ width: compact() ? undefined : locale().startsWith("zh-") ? 68 : 132 }}>{label}</Text>
      <Text class={compact() ? "text-sm text-foreground" : "flex-1 text-sm text-foreground"}>{value}</Text>
    </View>)}
  </View>;
}
