import { Canvas, computed, locale, OffscreenCanvas, signal, Text, untracked, View, type CanvasRenderingContext2D } from "nsh";
import { t } from "nsh/i18n";
import { dateS, fmtMin, fmtPct, nf } from "../core/i18n.js";
import { games, index, libraryRevision, orders, state } from "../core/state";
import { formatSpending, spendingSummary } from "../services/money";
import { recap, recapRows, type History } from "../services/recap";
import { attempt, saveFile } from "../store";
import { Action, Caption, Choice, Heading, Toggle } from "../ui/controls";
import { Bars } from "./Reports";

const history = computed<History>(() => libraryRevision() ? untracked(() => index().activity() as History) : {});
const stamp = (at: number) => dateS(at, { dateStyle: "medium", timeStyle: "short" });

export function SyncHistory() {
  const limit = signal(8);
  const log = computed(() => [...(history()?.log ?? [])].reverse());
  const entry = signal(0);
  return <View class="gap-3 rounded-lg bg-card p-4">
    <Heading text={t("activity.title")} />
    <Caption text={t("activity.baseline")} />
    {log().slice(0,limit()).map((item,i) => <View class="gap-2 border-t border-border pt-2">
      <Action id={"sync-entry-" + i} label={stamp(item.at) + " · " + item.changes.length}
        active={entry() === i} tap={() => entry.set(entry() === i ? -1 : i)} />
      {entry() === i && <View class="gap-2">
        {!item.changes.length && <Caption text={t("activity.noChange")} />}
        {item.changes.map(c => <View class="flex-row items-center gap-3">
          <Text class="text-sm text-foreground flex-1 line-clamp-2">{c.name}</Text>
          <Caption text={[c.added && t("activity.added"), c.minutes && "+" + fmtMin(c.minutes),
            c.achievements && "+" + c.achievements + " " + t("app.achievements"), c.points && "+" + c.points + " G"].filter(Boolean).join(" · ")} />
        </View>)}
      </View>}
    </View>)}
    {limit() < log().length && <Action label={t("activity.more")} tap={() => limit.set(limit()+8)} />}
  </View>;
}

const rowsTop = (name: string) => name ? 216 : 178;
const posterHeight = (name: string, count: number) => rowsTop(name) + 52 + count * 83;

function poster(ctx: CanvasRenderingContext2D, period: string, name: string, rows: [string,string][], note: string) {
  const width = 640;
  const rtl = locale() === "ar";
  ctx.textAlign = rtl ? "right" : "left";
  const x = rtl ? width - 42 : 42;
  const bg = ctx.createLinearGradient(0, 0, width, 1000);
  bg.addColorStop(0, "#172f27");
  bg.addColorStop(0.38, "#10211d");
  bg.addColorStop(1, "#101415");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, posterHeight(name, rows.length));
  ctx.fillStyle = "#b4f55a";
  ctx.fillRect(42,42,56,5);
  ctx.fillRect(105,42,12,5);
  ctx.font = "600 20px sans-serif";
  ctx.fillText("XBOX LIBRARY    /    " + period, x, 90, 556);
  ctx.fillStyle = "#eef6f1";
  ctx.font = "bold 40px sans-serif";
  ctx.fillText(t("activity.recap"), x, 148, 556);
  ctx.font = "22px sans-serif";
  ctx.fillStyle = "#a4bcb1";
  ctx.fillText(name, x, 186, 556);
  for (const [i, [label, value]] of rows.entries()) {
    const y = rowsTop(name) + i * 83;
    ctx.fillStyle = "#30423b";
    ctx.fillRect(42,y,556,1);
    ctx.fillStyle = "#aec5ba";
    ctx.font = "18px sans-serif";
    ctx.fillText(label, x, y+26, 556);
    ctx.fillStyle = i ? "#f0f6f3" : "#b4f55a";
    ctx.font = "bold 29px sans-serif";
    ctx.fillText(value, x, y+62, 556);
  }
  ctx.fillStyle = "#a4bcb1";
  ctx.font = "16px sans-serif";
  ctx.fillText(note, x, posterHeight(name, rows.length) - 34, 556);
}

export function Recap() {
  const year = signal(new Date().getFullYear());
  const month = signal(0);
  const withMoney = signal(false);
  const withName = signal(false);
  const exporting = signal(false);
  const years = computed(() => {
    const values = new Set([new Date().getFullYear()]);
    for (const {at} of history()?.log ?? []) values.add(new Date(at).getFullYear());
    for (const g of games()) if (g.mark?.statusAt) values.add(new Date(g.mark.statusAt).getFullYear());
    for (const order of orders()) if (order.orderDate) values.add(new Date(order.orderDate).getUTCFullYear());
    return Object.fromEntries([...values].filter(Number.isFinite).map(y => [y, String(y)]));
  });
  const months = () => Object.fromEntries([["0", t("activity.year")], ...Array.from({length:12}, (_,i) =>
    [String(i+1),dateS(new Date(year(),i,1),{month:"long"})])]);
  const report = computed(() => recap(history(), games(), year(), month(), state().statsScope === "owned"));
  const period = () => month() ? dateS(report().start,{month:"long",year:"numeric"}) : String(year());
  const spending = computed(() => withMoney() ? spendingSummary(orders(), []) : null);
  const data = computed(() => recapRows(report(), spending() ? formatSpending(spending()!, year(), month() || undefined) : ""));
  const name = () => withName() ? state().gamertag ?? "" : "";
  const note = () => !report().observed ? t("activity.noTracking") :
    history()?.since ? t("activity.since",{ date: dateS(history().since!) }) : t("activity.baseline");
  const height = () => posterHeight(name(), data().length);
  const render = (ctx: CanvasRenderingContext2D) => poster(ctx,period(),name(),data(),note());
  function save() {
    exporting.set(true);
    attempt(async () => {
      const image = new OffscreenCanvas(640,height());
      render(image.getContext("2d"));
      const file = await image.convertToBlob({ type:"image/png", scale:2 });
      await saveFile("Xbox-Recap-" + year(), "png", new Uint8Array(await file.arrayBuffer()));
    }).finally(() => exporting.set(false));
  }
  return <View class="gap-4">
    <View class="flex-row gap-2 flex-wrap">
      <Choice id="recap-year" label={t("sort.year")} width={104} options={years()} value={String(year())} change={v => year.set(+v)} />
      <Choice id="recap-month" label={t("activity.year")} width={162} options={months()} value={String(month())} change={v => month.set(+v)} />
    </View>
    <Caption text={t("activity.hint")} />
    <View class="gap-2 items-start">
      {!!state().gamertag && <Toggle label={t("activity.name")} checked={withName()} tap={() => withName.set(!withName())} />}
      {!!orders().length && <Toggle label={t("activity.money")} checked={withMoney()} tap={() => withMoney.set(!withMoney())} />}
    </View>
    <View class="items-center gap-3">
      <Canvas style={{ width:"100%", maxWidth:420, aspectRatio:640/height() }}
        accessibilityLabel={[period(),name(),...data().flat(),note()].join(" ")} draw={(ctx,{width}) => {
          ctx.scale(width/640,width/640);
          render(ctx);
        }} />
      <Action id="export-recap" label={t("activity.share")} primary icon="save" disabled={exporting()} tap={save} />
    </View>
    {!month() && <Bars title={t("activity.trend")} data={report().months.map((value,i) => ({
      label:dateS(new Date(year(),i,1),{month:"short"}),value,text:fmtMin(value) || "0",
    })).filter(bar=>bar.value > 0)} />}
  </View>;
}

export function PlayStats() {
  const all = () => games().filter(g => state().statsScope !== "owned" || g.owned !== false);
  const played = () => all().filter(g => g.played).length;
  return <Bars title={t("play.status")} max={Math.max(1,played())} data={([ "playing","finished","paused","dropped" ] as const).map(status => {
    const value = all().filter(g => g.mark?.status === status).length;
    const rate = status === "finished" ? t("play.completion") : status === "dropped" ? t("play.abandon") : "";
    return {label:t(`play.${status}`), value, text:nf(value) + (rate && played() ? " · " + rate + " " + fmtPct(100*value/played()) : "")};
  })} />;
}
