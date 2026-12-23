import { Animated, computed, createAnimatedValue, effect, lifecycle, reduceMotion, token } from "nsh";

const light = createAnimatedValue(0.5);
const shade = (dark: string, bright: string) =>
  light.interpolate({ inputRange: [0, 1], outputRange: [dark, bright] });

export const edge = shade(token("primary-dim"), token("primary-lit"));
export const button = shade(token("button"), token("button-lit"));
export const selection = shade(token("selected"), token("selected-lit"));

export function animateAccent() {
  const visible = computed(() => lifecycle() !== "background");
  effect(() => {
    if (reduceMotion()) {
      light.set(0.5);
      return;
    }
    if (!visible()) return;
    const glow = Animated.keyframes(light, {
      keyframes: [0, 1], duration: 4000, direction: "alternate",
      iterations: "infinite", easing: "easeInOut", frameRate: 24,
    });
    void glow.start();
    return () => glow.stop();
  });
}
