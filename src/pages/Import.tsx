import { Image, safeArea, Scroll, signal, Text, View, WebView, windowSize } from "nsh";
import { state, games } from "../core/state";
import { t } from "nsh/i18n";
import { add, busy, captureSession, connect, loginFailed, loginUrl, restore } from "../store";
import { Action, Caption, compact, Field, primary, Heading, Icon, pad, Toggle, wide } from "../ui/controls";
import lookout from "../../assets/lookout.png";

export function Manual() {
  const titles = signal("");
  const append = signal(true);
  const online = signal(state().settings.online);
  return <View class="gap-4">
    <Caption text={t("offline")} />
    <Field id="titles" label={t("setup.manualTitle")} hint={"Forza Horizon 5\nHalo Infinite\nHades"} value={titles()} edit={titles.set} lines={136} />
    {games().length > 0 && <Toggle label={t("setup.append")} checked={append()} tap={() => append.set(!append())} />}
    <View class={compact() ? "gap-3" : "flex-row flex-wrap gap-3 items-center justify-between"}>
      <Toggle label={t("source")} checked={online()} tap={() => online.set(!online())} />
      <Action label={t("importTitle")} icon="plus" primary disabled={!titles().trim() || !!busy()} id="submit"
        tap={() => add(titles(), append(), online())} />
    </View>
  </View>;
}

const CAPTURE = `(function(){
  const send = () => {
    const params = new URLSearchParams((location.hash || location.search).replace(/^[#?]/, ""));
    const error = params.get("error");
    const access = params.get("access_token");
    const refresh = params.get("refresh_token");
    const tok = error ? JSON.stringify({ error })
      : access && refresh ? JSON.stringify({ access_token: access, refresh_token: refresh })
      : null;
    if (tok && window.nsh) window.nsh.postMessage(tok);
  };
  send();
  addEventListener("hashchange", send);
})();`;

export function Connect() {
  const loaded = signal(false);
  return <View class="gap-3">
    <Caption text={t(loginUrl() ? "accountHelp" : "authorizing")} />
    {!!loginUrl() && <View class="justify-center items-center" style={{
      height: Math.max(160, Math.min(550, windowSize().height - safeArea().top - safeArea().bottom - 230)),
    }}>
      {!loaded() && <Caption text={t("authorizing")} />}
      <WebView testID="microsoft-login" class="absolute inset-0 w-full h-full" src={loginUrl()}
        injectedJavaScript={CAPTURE}
        onMessage={e => captureSession(e.data)}
        onLoad={() => loaded.set(true)}
        onError={e => loginFailed(e.code)} />
    </View>}
  </View>;
}

export function Welcome() {
  return <Scroll class="flex-1" contentStyle={{ paddingHorizontal: pad(), paddingTop: compact() ? 16 : 30, paddingBottom: 32 }}>
    <View class="w-full self-center" style={{ maxWidth: 1260, gap: compact() ? 20 : 32 }}>
      <View class="rounded-xl overflow-hidden bg-banner justify-center" style={{ height: compact() ? undefined : wide() ? 264 : 206 }}>
        <Image src={lookout} class={compact() ? "w-full h-28" : "absolute inset-0 w-full h-full"}
          style={{ objectFit: "cover", objectPosition: compact() ? "76% 50%" : "38% 50%" }} />
        <View class="items-start gap-3" style={{ paddingHorizontal: compact() ? 16 : wide() ? 38 : 22, paddingVertical: compact() ? 16 : 0, maxWidth: compact() ? "100%" : "44%" }}>
          <Text role="header" class="font-bold text-foreground" style={{ fontSize: wide() ? 34 : 24 }}>{t("welcome")}</Text>
          <Text class="text-secondary-foreground" style={{ fontSize: wide() ? 16 : 14 }}>{t("intro")}</Text>
          <View class="flex-row flex-wrap gap-3 mt-3">
            <Action icon="pad" label={t("setup.connect")} primary disabled={!!busy()} tap={connect} />
            {wide() && <Action icon="restore" label={t("restore")} tap={restore} />}
          </View>
        </View>
      </View>
      <View class="gap-3">
        <View class="flex-row items-center gap-3">
          <Icon name="list" size={21} color={primary} />
          <Heading text={t("manual")} />
          <View class="flex-1" />
          {!wide() && <Action icon="restore" label={t("restore")} tap={restore} />}
        </View>
        <Manual />
      </View>
      <View class="flex-row gap-2 items-center pt-5 border-t border-divider">
        <Icon name="shield" size={16} />
        <Caption text={t("local")} />
      </View>
    </View>
  </Scroll>;
}
