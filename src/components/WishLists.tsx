import { computed, linkedSignal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { edit } from "../core/edits";
import { fmtRatio, nf } from "../core/i18n.js";
import { sameData, wishLists, type Wish } from "../core/state";
import { favorites, marketNames, primaryMarket, regions } from "../services/markets";
import { minorDigits, minorMoney, parseMinor } from "../services/money";
import { busy, confirmAction, sessionEpoch } from "../store";
import { Action, Caption, Choice, Field, Meter, Toggle } from "../ui/controls";

const names = computed(() => Object.keys(wishLists()).filter(Boolean), { equals: sameData });

export function ListPicker(p: { name: string; select: (value: string) => void }) {
  const adding = linkedSignal(() => { sessionEpoch(); return false; });
  const draft = linkedSignal(() => { sessionEpoch(); return ""; });
  const options = computed(() => Object.fromEntries([["", t("views.all")], ...names().map(name => [name, name])]));
  function create() {
    const name = draft().trim();
    edit("wishList", { name, create: true }, () => { draft.set(""); adding.set(false); p.select(name); });
  }
  async function remove() {
    const name = p.name, epoch = sessionEpoch();
    if (await confirmAction(t("lists.delete"), t("wish.deleteList", { name }), t("lists.delete")) &&
        epoch === sessionEpoch() && busy() !== "profile") {
      edit("wishList", { name, create: false }, () => p.select(""));
    }
  }
  return <View class="gap-2">
    <View class="flex-row flex-wrap items-center gap-2">
      {!!names().length && <Choice id="wish-list" label={t("wish.lists")} options={options()} value={p.name} change={p.select} />}
      {names().length < 50 && <Action id="wish-create" flat icon="plus" label={t("wish.create")} active={adding()}
        tap={() => adding.set(!adding())} />}
      {!!p.name && <Action flat danger id="wish-delete-list" label={t("lists.delete")} tap={remove} />}
    </View>
    {adding() && <View class="flex-row items-center gap-2">
      <View class="flex-1"><Field id="wish-list-name" label={t("lists.name")} value={draft()} edit={draft.set} max={64} /></View>
      <Action primary id="wish-save-list" label={t("common.save")} disabled={!draft().trim() || draft().trim() in wishLists()} tap={create} />
    </View>}
  </View>;
}

export function Membership(p: { id: string }) {
  const open = linkedSignal(() => { sessionEpoch(); p.id; return false; });
  const has = (name: string) => wishLists()[name]?.ids.includes(p.id);
  return <>{!!names().length && <View class="gap-1">
    <View class="flex-row flex-wrap gap-2 items-center">
      <Action flat icon="list" active={open()} id={"wish-lists-" + p.id} label={t("wish.lists")} tap={() => open.set(!open())} />
      <Text class="text-sm text-secondary-foreground shrink">{names().filter(has).join(" · ")}</Text>
    </View>
    {open() && <View class="flex-row flex-wrap gap-3">
      {names().map(name => <Toggle label={name} checked={has(name)}
        tap={() => edit("wishList", { id: p.id, name, member: !has(name) })} />)}
    </View>}
  </View>}</>;
}

export function ShoppingTotal(p: { name: string; rows: { item: Wish }[] }) {
  const market = linkedSignal(() => { favorites(); return primaryMarket(); });
  const currency = computed(() => regions().get(market())!.currency);
  const scale = () => 10 ** minorDigits(currency());
  const budget = computed(() => wishLists()[p.name]?.budgets[market()]);
  const total = computed(() => {
    const region = market(), factor = scale();
    let count = 0, amount = 0;
    for (const { item } of p.rows) {
      const h = item.regions[region];
      const price = h?.prices.at(-1);
      if (!price || h.unavailable) continue;
      amount += Math.round(price[1] * factor);
      count++;
    }
    return { count, amount, valid: count > 0 && Number.isSafeInteger(amount) };
  });
  const text = (n: number) => minorMoney(n, currency(), "code");
  const editing = linkedSignal(() => { sessionEpoch(); p.name; market(); return false; });
  const draft = linkedSignal(() => {
    p.name; market(); editing();
    return budget() == null ? "" : (budget()! / scale()).toFixed(minorDigits(currency()));
  });
  const value = computed(() => draft().trim() ? parseMinor(draft().trim(), currency()) : null);
  const over = () => total().amount > budget()!;
  return <View class="gap-2 bg-secondary rounded-md p-3" testID="wish-summary">
    <View class="flex-row flex-wrap gap-2 items-center justify-between">
      <Text class="text-base text-foreground font-semibold">{t("orders.total") + "  " + (total().valid ? text(total().amount) : "—")}</Text>
      {favorites().length > 1 && <Choice id="wish-market" value={market()} label={t("market.default")} width={204}
        options={Object.fromEntries(favorites().map(m => [m, marketNames()[m]]))} change={market.set} />}
    </View>
    <View class="flex-row flex-wrap gap-2 items-center">
      <Caption text={t("wish.priced", { count: fmtRatio(nf(total().count), nf(p.rows.length)) })} />
      <Action id="wish-budget" flat active={editing()} label={t("wish.budget") + " · " + (budget() == null ? currency() : text(budget()!))}
        tap={() => editing.set(!editing())} />
      {budget() != null && total().valid && (over() || total().count === p.rows.length) &&
        <Text class={over() ? "text-sm text-warning" : "text-sm text-primary"}>
          {t(over() ? "wish.over" : "wish.left", { amount: text(Math.abs(total().amount - budget()!)) })}
        </Text>}
    </View>
    {budget() != null && budget()! > 0 && total().valid && <Meter fraction={total().amount / budget()!} />}
    {editing() && <View class="flex-row items-center gap-2">
      <View class="flex-1"><Field id="wish-amount" label={t("wish.budget") + " · " + currency()} max={18} value={draft()} edit={draft.set} /></View>
      <Action primary id="wish-save-budget" label={t("common.save")} disabled={value() === undefined}
        tap={() => edit("wishList", { name: p.name, market: market(), budget: value()! }, () => editing.set(false))} />
      {budget() != null && <Action flat label={t("clear.accept")} tap={() => draft.set("")} />}
    </View>}
  </View>;
}
