import { monthStart } from "../services/calendar";
import { Canvas, computed, Image, locale, OffscreenCanvas, signal, Text, untracked, View, type CanvasRenderingContext2D, type ImageAsset } from "nsh";
import { t } from "nsh/i18n";
import { dateS, fmtMin, fmtPct, nf } from "../core/i18n.js";
import { index, libraryRevision, state } from "../core/state";
import { formatMinor } from "../services/money";
import { recapBounds, recapRows } from "../services/recap";
import { attempt } from "../store";
import { saveFile } from "../services/backup";
import { Action, Caption, Choice, Heading, Toggle } from "../ui/controls";
import { currencyInfo } from "../ui/currency";
import { Bars } from "./Reports";

const stamp = (at: number) => dateS(at, { dateStyle: "medium", timeStyle: "short" });

function pages<T>(first: T[], load: (offset: number) => T[]) {
  const items = signal(first);
  return { items, more: () => items.set(items().concat(load(items().length))) };
}

export function SyncHistory() {
  const entry = signal(0);
  const log = computed(() => {
    libraryRevision();
    const load = (offset: number) => untracked(index).activityPage(offset, 8);
    const { entries, total } = load(0);
    return { total, ...pages(entries, offset => load(offset).entries) };
  });
  const details = computed(() => {
    libraryRevision();
    const selected = entry();
    const load = (offset: number) => untracked(index).activityChanges(selected, offset, 32);
    return pages(selected < 0 ? [] : load(0), load);
  });
  return <View class="gap-3 rounded-lg bg-card p-4">
    <Heading text={t("activity.title")} />
    <Caption text={t("activity.baseline")} />
    {log().items().map((item,i) => <View class="gap-2 border-t border-border pt-2">
      <Action id={"sync-entry-" + i} label={stamp(item.at) + " · " + item.count}
        active={entry() === i} tap={() => entry.set(entry() === i ? -1 : i)} />
      {entry() === i && <View class="gap-2">
        {!item.count && <Caption text={t("activity.noChange")} />}
        {details().items().map(c => <View class="flex-row items-center gap-3">
          <Text class="text-sm text-foreground flex-1 line-clamp-2">{c.name}</Text>
          <Caption text={[c.added && t("activity.added"), c.minutes && "+" + fmtMin(c.minutes),
            c.achievements && "+" + c.achievements + " " + t("app.achievements"), c.points && "+" + c.points + " G"].filter(Boolean).join(" · ")} />
        </View>)}
        {details().items().length < item.count && <Action id="sync-more-changes" label={t("activity.more")} tap={details().more} />}
      </View>}
    </View>)}
    {log().items().length < log().total && <Action id="sync-more" label={t("activity.more")} tap={log().more} />}
  </View>;
}

type SpendingRow = { code: string; flag: ImageAsset | undefined; region: string; unit: string; amount: string };

const rowsTop = (name: string) => name ? 216 : 178;
const spendingHeader = 48, currencyHeight = 74;
const posterHeight = (name: string, count: number, currencies: number) =>
  rowsTop(name) + 52 + count * 83 + (currencies ? spendingHeader + currencies * currencyHeight : 0);

function poster(ctx: CanvasRenderingContext2D, period: string, name: string, rows: [string,string][],
  spending: SpendingRow[], note: string) {
  const width = 640;
  const height = posterHeight(name, rows.length, spending.length);
  const rtl = locale() === "ar";
  ctx.textAlign = rtl ? "right" : "left";
  const x = rtl ? width - 42 : 42;
  const bg = ctx.createLinearGradient(0, 0, width, 1000);
  bg.addColorStop(0, "#172f27");
  bg.addColorStop(0.38, "#10211d");
  bg.addColorStop(1, "#101415");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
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
  if (spending.length) {
    const top = rowsTop(name) + rows.length * 83;
    ctx.fillStyle = "#30423b";
    ctx.fillRect(42,top,556,1);
    ctx.fillStyle = "#b4f55a";
    ctx.font = "600 21px sans-serif";
    ctx.fillText(t("activity.spent"), x, top+34, 556);
    for (const [i, { flag, region, unit, code, amount }] of spending.entries()) {
      const y = top + spendingHeader + i * currencyHeight;
      if (i) {
        ctx.fillStyle = "#263832";
        ctx.fillRect(42,y,556,1);
      }
      ctx.textAlign = rtl ? "left" : "right";
      ctx.fillStyle = "#f0f6f3";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText(amount, width-x, y+46, 250);
      const labelWidth = 556 - 18 - Math.min(250, ctx.measureText(amount).width);
      ctx.textAlign = rtl ? "right" : "left";
      ctx.font = "600 22px sans-serif";
      const currency = unit ? unit + " · " + code : code;
      if (!flag) {
        ctx.fillText(currency, x, y+45, labelWidth);
        continue;
      }
      ctx.drawImage(flag, rtl ? x-48 : x, y+19, 48,36);
      const labelX = x + (rtl ? -64 : 64);
      ctx.fillText(region, labelX, y+32, labelWidth-64);
      ctx.fillStyle = "#aec5ba";
      ctx.font = "18px sans-serif";
      ctx.fillText(currency, labelX, y+56, labelWidth-64);
    }
  }
  ctx.fillStyle = "#a4bcb1";
  ctx.font = "16px sans-serif";
  ctx.fillText(note, x, height - 34, 556);
}

export function Recap() {
  const year = signal(new Date().getFullYear());
  const month = signal(0);
  const withMoney = signal(false);
  const withName = signal(false);
  const exporting = signal(false);
  const years = computed(() => Object.fromEntries(index().recapYears(new Date().getFullYear(), at => new Date(at).getFullYear())
    .map(y => [y, String(y)])));
  const months = () => Object.fromEntries([["0", t("activity.year")], ...Array.from({length:12}, (_,i) =>
    [String(i+1),dateS(new Date(year(),i,1),{month:"long"})])]);
  const bounds = computed(() => recapBounds(year(), month()));
  const report = computed(() => index().recap(bounds()));
  const lastPlayed = computed(() => (report().library?.byMonth ?? []).flatMap((value, i) =>
    value ? [{ label: dateS(new Date(year(), i, 1), { month: "short" }), value }] : []));
  const period = () => month() ? dateS(bounds()[0],{month:"long",year:"numeric"}) : String(year());
  const spending = computed(() => withMoney() && state().orderCount ? index().spending(year(), month(), "", monthStart).totals
    .map(({ currency, minor }) => ({ ...currencyInfo(currency), amount: formatMinor(minor, currency) })) : []);
  const data = computed(() => recapRows(report()));
  const name = () => withName() ? state().gamertag ?? "" : "";
  const note = () => report().library ? t("activity.libraryTotals") : !report().observed ? t("activity.noTracking") :
    report().since ? t("activity.since",{ date: dateS(report().since!) }) : t("activity.hint");
  const height = () => posterHeight(name(), data().length, spending().length);
  const render = (ctx: CanvasRenderingContext2D) => poster(ctx,period(),name(),data(),spending(),note());
  const label = () => [period(),name(),...data().flat(),spending().length ? t("activity.spent") : "",
    ...spending().flatMap(row => [row.region,row.unit,row.code,row.amount]),note()].filter(Boolean).join(" ");
  function save() {
    exporting.set(true);
    attempt(async () => {
      const image = new OffscreenCanvas(640,height());
      render(image.getContext("2d"));
      await Promise.all(spending().map(({ flag }) => flag && Image.prefetch(flag)));
      const file = await image.convertToBlob({ type:"image/png", scale:Math.min(2, 16384 / image.height) });
      await saveFile("Xbox-Recap-" + year(), "png", new Uint8Array(await file.arrayBuffer()));
    }).finally(() => exporting.set(false));
  }
  return <View class="gap-4">
    <View class="flex-row gap-2 flex-wrap">
      <Choice id="recap-year" label={t("columns.year")} width={104} options={years()} value={String(year())} change={v => year.set(+v)} />
      <Choice id="recap-month" label={t("activity.year")} width={162} options={months()} value={String(month())} change={v => month.set(+v)} />
    </View>
    <Caption text={t(report().library ? "activity.libraryTotals" : "activity.hint")} />
    <View class="gap-2 items-start">
      {!!state().gamertag && <Toggle label={t("activity.name")} checked={withName()} tap={() => withName.set(!withName())} />}
      {!!state().orderCount && <Toggle label={t("activity.money")} checked={withMoney()} tap={() => withMoney.set(!withMoney())} />}
    </View>
    <View class="items-center gap-3">
      <Canvas testID="recap-poster" style={{ width:"100%", maxWidth:420, aspectRatio:640/height() }}
        accessibilityLabel={label()} draw={(ctx,{width}) => {
          ctx.scale(width/640,width/640);
          render(ctx);
        }} />
      <Action id="export-recap" label={t("activity.share")} primary icon="save" disabled={exporting()} tap={save} />
    </View>
    {lastPlayed().length > 0 && <Bars title={t("activity.lastPlayedByMonth")} data={lastPlayed()} />}
  </View>;
}

export function PlayStats(p: { played: number; counts: number[] }) {
  return <Bars title={t("play.status")} max={Math.max(1,p.played)} data={([ "playing","finished","paused","dropped" ] as const).map((status, i) => {
    const value = p.counts[i];
    const rate = status === "finished" ? t("play.completion") : status === "dropped" ? t("play.abandon") : "";
    return {label:t(`play.${status}`), value, text:nf(value) + (rate && p.played ? " · " + rate + " " + fmtPct(100*value/p.played) : "")};
  })} />;
}
