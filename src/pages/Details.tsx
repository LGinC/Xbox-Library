import { token, openUrl, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { byId, games, index, type Game } from "../core/state";
import { t } from "nsh/i18n";
import { HU, dateS, fmtMin, genreName, nf } from "../core/i18n.js";
import { HLTB_SITE, MC_GAME, XBOX_STORE } from "../core/urls";
import { deviceName } from "../services/labels";
import { Action, Caption, compact, Field, Heading, Meter } from "../ui/controls";
import { Cover, hours, Score } from "../components/Game";
import { attempt, busy, details, edit, hide, lengthDraft, selected, toggle, updateScores } from "../store";


function LengthEditor(p: { g: Game }) {
  const keys = ["main", "plus", "full"] as const;
  const current = () => p.g.length;
  function commit(auto: boolean) {
    const draft = lengthDraft();
    edit("lengths", auto ? { id: p.g.id } : { id: p.g.id, values: draft }, () => {
      if (lengthDraft() === draft) lengthDraft.set(null);
      if (auto) updateScores(true, p.g);
    });
  }
  return <View class="gap-2">
    <View class={compact() ? "flex-row flex-wrap gap-2" : "flex-row gap-2"}>
      <Action label={t("editLength")} disabled={!!busy()} tap={() => {
        lengthDraft.set(lengthDraft() ? null : Object.fromEntries(keys.map(k => [k, String(current()?.[k] ?? "")])));
      }} />
      {current()?.manual && <Action label={t("match.automatic")} disabled={!!busy()} tap={() => commit(true)} />}
    </View>
    {!!lengthDraft() && <View class="gap-2">
      <View class={compact() ? "gap-3" : "flex-row gap-3"}>
        {keys.map((key, i) => <View class={compact() ? "gap-1" : "flex-1 gap-1"}>
          <Caption text={t((["hltb.main", "hltb.extras", "hltb.complete"] as const)[i])} />
          <Field id={"length-" + key} value={lengthDraft()?.[key] ?? ""} label={HU()} edit={v => lengthDraft.set({ ...lengthDraft(), [key]: v })} />
        </View>)}
      </View>
      <Action label={t("common.save")} primary tap={() => commit(false)} />
    </View>}
  </View>;
}

export function Details() {
  const initial = byId().get(selected());
  if (!initial) return <View />;
  const g = () => byId().get(selected()) ?? initial;
  const m = () => g().score ?? {};
  const h = () => g().length ?? {};
  const mk = () => g().mark ?? {};
  const note = signal(mk().note || "");
  const match = signal(g().slug || "");
  const editing = signal(false);
  const similar = () => index().similar(g().id).map(i => games()[i]);
  const link = (url: string) => attempt(() => openUrl(url));
  const length = (key: "mine" | "main" | "plus" | "full") => key === "mine" ? (g().minutes || 0) / 60 : h()[key] ?? 0;
  const scale = () => Math.max(1, length("mine"), length("main"), length("plus"), length("full"));
  function fix(auto: boolean) {
    edit("match", auto ? { id: g().id } : { id: g().id, input: match() }, () => {
      match.set(g().slug || "");
      editing.set(false);
      updateScores(true, g());
    });
  }
  return <View class="gap-5">
    <View class={compact() ? "gap-3" : "flex-row gap-5 items-center"}>
      <Cover game={g()} height={compact() ? 150 : 110} width={compact() ? undefined : 146} />
      <View class={compact() ? "gap-2" : "flex-1 gap-2"}>
        <Text class="text-xl font-bold text-foreground">{g().title}</Text>
        <Caption text={[g().year, ...(m().genres || []).map(genreName), ...(g().devices || []).map(deviceName), g().gamePass ? "Game Pass" : ""].filter(Boolean).join("  ·  ")} />
        <View class="flex-row gap-3 flex-wrap">
          <View class="gap-1">
            <Caption text={t("sort.user")} />
            <View class="flex-row items-center gap-2"><Score n={m().user} /><Caption text={"(" + nf(m().userCount) + ")"} /></View>
          </View>
          <View class="gap-1">
            <Caption text={t("sort.meta")} />
            <View class="flex-row items-center gap-2"><Score n={m().meta} critic /><Caption text={"(" + nf(m().metaCount) + ")"} /></View>
          </View>
        </View>
      </View>
    </View>
    <View class="flex-row gap-2 flex-wrap">
      <Action label={t("overview.later")} icon="heart" active={!!mk().later} tap={() => toggle(g(), "later")} id="mark-later" />
      <Action label={t("app.played")} active={g().played} icon="check" tap={() => toggle(g(), "played")} id="mark-played" />
      <Action label={t("app.notPlayed")} active={!g().played} tap={() => toggle(g(), "unplayed")} />
      {(!!mk().played || !!mk().unplayed) && <Action label={t(mk().played ? "app.removePlayedMark" : "app.removeNotPlayedMark")}
        flat tap={() => toggle(g(), mk().played ? "played" : "unplayed")} />}
    </View>
    <View class="gap-2">
      <Heading text={t("app.rating")} />
      <View class="flex-row flex-wrap gap-1">
        {Array.from({ length: 10 }, (_, i) => <Action id={"rate-" + (i + 1)} label={String(i + 1)} primary={mk().rating === i + 1} tap={() => edit("rate", { id: g().id, rating: i + 1 })} />)}
      </View>
      <Field label={t("app.myNote")} id="note" hint={t("app.noteAboutGameStaysDevice")} lines={78} value={note()} edit={v => {
        note.set(v);
        edit("note", { id: g().id, note: v });
      }} />
    </View>
    <View class="gap-3 pt-4 border-t border-border">
      <Heading text={t("app.howLong")} />
      {([["mine", "details.you"], ["main", "hltb.main"], ["plus", "hltb.extras"], ["full", "hltb.complete"]] as const).map(([key, label]) =>
        <View class={compact() ? "flex-row flex-wrap items-center gap-2" : "flex-row items-center gap-4"}>
          <View class={compact() ? "flex-1" : "w-[122px]"}><Caption text={t(label)} /></View>
          {!compact() && <View class="flex-1"><Meter fraction={length(key) / scale()} color={key === "mine" ? undefined : token("info")} /></View>}
          <Text class={compact() ? "text-right text-sm text-foreground" : "w-[88px] text-right text-sm text-foreground"}>{key === "mine" ? fmtMin(g().minutes) || "—" : hours(h()[key])}</Text>
          {compact() && <View class="w-full"><Meter fraction={length(key) / scale()} color={key === "mine" ? undefined : token("info")} /></View>}
        </View>)}
      {h().status === "error" && <Caption text={t("hltb.error", { reason: h().error || "" })} />}
      {h().status === "notfound" && <Caption text={t("details.noMatch")} />}
      <LengthEditor g={g()} />
      {g().ach && <Caption text={t("details.achievementStats", {
        earned: g().ach!.cur ?? 0, total: g().ach!.total ?? "—", points: g().ach!.gs ?? "—", possible: g().ach!.gsTotal ?? "—",
      })} />}
      {g().progress != null && <Meter fraction={g().progress! / 100} />}
      {g().lastPlayed && <Caption text={t("app.lastPlayed") + "  " + dateS(g().lastPlayed!)} />}
      {g().acquired && <Caption text={t("app.purchased") + "  " + dateS(g().acquired!)} />}
    </View>
    {similar().length > 0 && <View class="gap-2">
      <Heading text={t("app.similarLibrary")} />
      {similar().map(x => <Button onPress={() => details(x)}
          class="flex-row items-center justify-between gap-4 h-9 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
        <Text class="flex-1 text-sm text-foreground line-clamp-1">{x.title}</Text><Score n={x.score?.user} />
      </Button>)}
    </View>}
    <View class="gap-2 pt-4 border-t border-border">
      {!!m().title && <Caption text={"Metacritic  ·  " + m().title} />}
      {m().status === "error" && <Caption text={"Metacritic  ·  " + m().error} />}
      {m().status === "notfound" && <Caption text={t("match.notFound")} />}
      {g().sus && <Caption text={t("details.matchWarning", { year: m().year! })} />}
      <View class="flex-row gap-2 flex-wrap">
        {!!m().slug && <Action label="Metacritic" tap={() => link(MC_GAME + encodeURIComponent(m().slug!) + "/")} />}
        <Action label="HowLongToBeat" tap={() => link(HLTB_SITE + (h().id ? "game/" + encodeURIComponent(h().id!) : "?q=" + encodeURIComponent(g().name)))} />
        {!!g().productId && <Action label={t("app.xboxStore")} tap={() => link(XBOX_STORE + encodeURIComponent(g().productId!))} />}
      </View>
      <View class="flex-row gap-2 flex-wrap">
        <Action label={t("details.fix")} disabled={!!busy()} tap={() => editing.set(!editing())} />
        <Action label={t("library.refreshScores")} disabled={!!busy()} icon="sync" tap={() => updateScores(true, g())} />
        <Action label={t("app.hideList")} flat danger tap={() => hide(g())} id="hide" />
      </View>
      {editing() && <View class="gap-2">
        <Field label={t("match.example")} value={match()} edit={match.set} id="match" />
        <View class={compact() ? "flex-row flex-wrap gap-2" : "flex-row gap-2"}>
          <Action label={t("common.save")} primary disabled={!!busy()} tap={() => fix(false)} />
          <Action label={t("match.automatic")} disabled={!!busy()} tap={() => fix(true)} />
        </View>
      </View>}
    </View>
  </View>;
}
