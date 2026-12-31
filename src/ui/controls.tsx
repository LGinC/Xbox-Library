import { token, Image, linkedSignal, safeArea, Scroll, Text, View, windowSize, type JSX, type InputRef } from "nsh";
import { Button, Dialog, Input, Select, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";
import { alternateStoreImage } from "../core/urls";
import { button, edge, selection } from "./accent";
import { icons } from "./icons";

export const primary = token("primary");
export const ink = token("foreground");
export const muted = token("muted-foreground");
export const wide = () => windowSize().width >= 940;
export const compact = () => windowSize().width < 640;
export const pad = () => wide() ? 38 : compact() ? 16 : 20;
type IconName = keyof typeof icons;

export function Icon(p: { name: IconName; color?: string; size?: number }) {
  return <Image src={icons[p.name]} style={{ width: p.size ?? 18, height: p.size ?? 18, tintColor: p.color ?? muted }} />;
}

type ImageSourceProps = Parameters<typeof Image>[0];
// Store images retry once on the alternate Microsoft hostname before reporting a failure.
export function StoreImage(p: Pick<ImageSourceProps, "testID" | "class" | "style" | "accessibilityLabel" | "onLoad" | "onError"> & { src: string }) {
  const failed = linkedSignal<string[]>(() => { p.src; return []; });
  const current = () => {
    if (!failed().includes(p.src)) return p.src;
    const alternate = alternateStoreImage(p.src);
    return alternate && !failed().includes(alternate) ? alternate : p.src;
  };
  const error = (e: { message: string; code?: string }) => {
    const src = current();
    if (src === p.src) {
      const alternate = alternateStoreImage(src);
      if (alternate) {
        failed.set([src]);
        return;
      }
    }
    p.onError?.(e);
  };
  return <Image testID={p.testID} class={p.class} style={p.style} accessibilityLabel={p.accessibilityLabel}
    src={current()} onLoad={p.onLoad} onError={error} />;
}

export function Action(p: { label: string; hint?: string; tap: () => void; icon?: IconName; iconOnly?: boolean; primary?: boolean; active?: boolean; danger?: boolean; flat?: boolean; disabled?: boolean; id?: string }) {
  const fg = () => p.primary ? token("button-foreground") : p.danger ? token("destructive") : p.active ? primary : ink;
  const background = () => {
    if (p.primary) return p.disabled ? token("button") : button;
    if (p.active) return selection;
    return p.flat ? "transparent" : token("secondary");
  };
  return <Button testID={p.id} accessibilityLabel={p.hint ?? p.label} selected={p.active} disabled={p.disabled}
      tooltip={p.iconOnly || p.hint ? <Tooltip class="bg-accent rounded px-3 py-2"><Text class="text-sm text-foreground">{p.hint ?? p.label}</Text></Tooltip> : undefined}
      class="flex-row items-center justify-center gap-2 rounded-md min-h-10 max-w-full py-2 focus-visible:ring-2 focus-visible:ring-ring active:opacity-70 disabled:opacity-40"
      style={{
        paddingHorizontal: (p.iconOnly ? 10 : 14) - (p.primary ? 1 : 0),
        backgroundColor: background(),
        borderWidth: p.primary ? 1 : 0,
        borderColor: p.primary && !p.disabled ? edge : "transparent",
        boxShadow: p.primary && !p.disabled ? "inset 0 0 8px #aaff242e, 0 0 7px #98eb161c" : undefined,
      }}
      hoverStyle={{ backgroundColor: p.primary ? token("button-hover") : p.active ? token("button-lit") : token("accent") }} onPress={() => p.tap()}>
    {p.icon && <Icon name={p.icon} color={fg()} />}
    {!p.iconOnly && <Text class="shrink text-sm font-semibold" style={{ color: fg() }}>{p.label}</Text>}
  </Button>;
}

export function Field(p: { id: string; label: string; value: string; edit: (s: string) => void; submit?: () => void; hint?: string; lines?: number; inputRef?: (el: InputRef) => void; max?: number }) {
  return <Input testID={p.id} accessibilityLabel={p.label} ref={p.inputRef} value={p.value}
      onChange={e => p.edit(e.value)} onSubmit={p.submit} multiline={!!p.lines} placeholder={p.hint ?? p.label} maxLength={p.max}
      autoCorrect={false} autoCapitalize="none"
      class="rounded-md border border-border bg-input px-3 text-[15px] text-foreground focus:border-primary"
      style={{ height: p.lines ?? 40, paddingVertical: p.lines ? 12 : 0, placeholderColor: token("placeholder") }} />;
}

export function Choice(p: { id?: string; label: string; value: string; options: Record<string,string>; change: (v: string) => void; width?: number }) {
  const trigger = <View class="flex-row items-center justify-between gap-2 rounded-md bg-muted h-10 px-3 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      style={{ width: p.width ?? 176, maxWidth: "100%" }}>
      <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>{p.options[p.value] ?? p.label}</Text>
      <Icon name="down" size={15} />
    </View>;
  return <Select testID={p.id} class="max-w-full" accessibilityLabel={p.label} value={p.value} offset={5}
    onChange={e => { if (e.value != null) p.change(e.value); }}
    items={Object.entries(p.options).map(([value, title]) => ({ value, title }))}
    popupClass="rounded-md bg-secondary p-1 border border-border text-foreground"
    itemClass="px-3 py-2 rounded-sm text-sm text-foreground focus:bg-accent selected:text-primary"
    trigger={trigger} />;
}

export function Toggle(p: { label: string; checked: boolean; tap: () => void }) {
  const mark = <View class="size-5 rounded items-center justify-center border" style={{ backgroundColor: p.checked ? edge : token("background"), borderColor: p.checked ? primary : token("outline") }}>
      {p.checked && <Icon name="check" color={token("primary-foreground")} size={16} />}
    </View>;
  const text = <Text class="shrink text-sm text-secondary-foreground">{p.label}</Text>;
  return <Button onPress={() => p.tap()} selected={p.checked} accessibilityLabel={p.label}
    class="flex-row gap-3 items-center min-h-9 rounded-md focus-visible:ring-2 focus-visible:ring-ring hover:opacity-80">
    {mark}{text}
  </Button>;
}

export function Caption(p: { text: string }) {
  return <Text class="text-sm text-muted-foreground">{p.text}</Text>;
}

export function Heading(p: { text: string }) {
  return <Text role="header" class="text-lg font-semibold text-foreground">{p.text}</Text>;
}

export function Meter(p: { fraction: number; color?: string }) {
  return <View class="h-1.5 rounded bg-track overflow-hidden">
    <View style={{ height: 6, width: `${Math.round(100 * Math.max(0, Math.min(1, p.fraction || 0)))}%`, backgroundColor: p.color ?? edge }} />
  </View>;
}

export function Sheet(p: { title: string; close: () => void; closeId?: string; children?: JSX.Element; width?: number; open: boolean; fade?: boolean; scroll?: boolean }) {
  return <Dialog open={p.open} animation={p.fade ? "fade" : "slide"} accessibilityLabel={p.title} onOpenChange={e => { if (!e.open) p.close(); }}
      android={{ statusBarTranslucent: true }}
      backdropClass="bg-scrim/65" class="m-auto shrink rounded-xl border border-border bg-popover"
      style={{
        width: Math.min(p.width ?? 560, windowSize().width - 2 * Math.max(compact() ? 8 : 16, safeArea().left, safeArea().right)),
        maxHeight: windowSize().height - 2 * Math.max(24, safeArea().top, safeArea().bottom),
      }}>
    {p.open && <View class="flex-row items-center justify-between gap-3 pe-3 py-3 border-b border-border" style={{ paddingStart: compact() ? 12 : 24 }}>
      <View class="flex-1 min-w-0"><Heading text={p.title} /></View>
      <Action flat iconOnly icon="close" label={t("common.close")} tap={p.close} id={p.closeId ?? "close"} />
    </View>}
    {p.open && (p.scroll === false ? p.children : <Scroll class="shrink" contentClass={compact() ? "p-3 gap-3" : "p-6 gap-4"}>{p.children}</Scroll>)}
  </Dialog>;
}
