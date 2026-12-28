import { appInfo, computed, openUrl, platform, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { attempt, busy, show } from "../store";
import { releases, updates, version } from "../services/updates";
import { Action, Caption, Meter, Toggle } from "../ui/controls";

const { available, stage, prefs, progress, dismissed } = updates;
function message() {
  const step = stage();
  if (step === "idle") return "";
  if (step === "ready") return t("update.ready", { version: available()!.version });
  if (step === "installFailed") return t("update.failed");
  if (step === "available" || step === "manual") return t("update.available", { version: available()!.version });
  if (step === "downloading") return t("update.downloading") + (progress() ? " " + Math.floor(progress() * 100) + "%" : "");
  return t(`update.${step}`);
}

export function UpdateNotice() {
  const visible = computed(() => !dismissed() && !!available() && ["available", "manual", "downloading", "ready", "installFailed", "permissionRequired", "failed"].includes(stage()));
  return <View class={visible() ? "flex-row items-center gap-2 px-4 py-2 bg-muted" : "hidden"}>
    <Text class="flex-1 text-sm text-foreground" role="status">{visible() ? message() : ""}</Text>
    <Action id="update-notice" label={t("update.title")} tap={() => show("updates")} />
    <Action flat iconOnly icon="close" label={t("common.close")} tap={() => dismissed.set(true)} />
  </View>;
}

export function Updates() {
  const toggle = (key: keyof ReturnType<typeof prefs>) => attempt(() => updates.toggle(key));
  const installer = () => {
    const url = available()?.url;
    return stage() === "manual" && url?.startsWith("https://github.com/LGinC/Xbox-Library/releases/download/") ? url : null;
  };
  const open = (url: string) => attempt(async () => {
    if (!(await openUrl(url)).opened) throw new Error(t("update.failed"));
  });
  return <View class="gap-4" testID="updates-panel">
    <Caption text={"Xbox Library  ·  v" + version} />
    <View class="gap-2">
      <Toggle label={t("update.startup")} checked={prefs().startup} tap={() => toggle("startup")} />
      {platform.desktop && <Toggle label={t("update.auto")} checked={prefs().auto} tap={() => toggle("auto")} />}
      <Toggle label={t("update.mirror")} checked={prefs().mirror} tap={() => toggle("mirror")} />
      <Caption text={prefs().mirror ? "gh-proxy.com → ghproxy.net → GitHub" : "GitHub → gh-proxy.com → ghproxy.net"} />
    </View>
    {!!message() && <Text role="status" class={["failed", "installFailed", "permissionRequired"].includes(stage()) ? "text-sm text-destructive" : "text-sm text-foreground"}>{message()}</Text>}
    {stage() === "downloading" && <Meter fraction={progress()} />}
    {stage() === "manual" && <Caption text={t("update.manual")} />}
    {updates.canInstall() && (platform.desktop || !!busy()) && <View class="gap-2">
      {platform.desktop && <Caption text={t("update.folder")} />}
      {!!busy() && <Caption text={t("update.busy")} />}
    </View>}
    <View class="flex-row flex-wrap items-center gap-2">
      {updates.canCheck() && <Action id="update-check" label={t("update.check")} icon="sync"
        tap={() => appInfo().development ? open(releases) : updates.check()} />}
      {stage() === "available" && <Action id="update-download" primary label={t("update.download")} tap={updates.download} />}
      {!!installer() && <Action id="update-manual" primary label={t("update.download")} tap={() => open(installer()!)} />}
      {stage() === "downloading" && <Action id="update-cancel" label={t("common.cancel")} tap={updates.cancel} />}
      {updates.canInstall() && <Action id="update-restart" primary disabled={!!busy()} label={t(platform.os === "android" ? "update.install" : "update.restart")} tap={() => updates.install(false)} />}
      {stage() === "ready" && platform.desktop && <Action id="update-quit" disabled={!!busy()} label={t("update.onQuit")} tap={() => updates.install(true)} />}
      <Action id="update-releases" flat label={t("update.releases")} tap={() => open(releases)} />
    </View>
  </View>;
}
