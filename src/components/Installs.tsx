import { computed, linkedSignal, List, platform, signal, Text, View } from "nsh";
import { Button, Checkbox } from "nsh/base";
import { t } from "nsh/i18n";
import { Installs as Native, Xbox, type InstallConsole, type InstallDrive, type InstallSnapshot } from "xbox-native";
import { dateS, nf, nGames } from "../core/i18n.js";
import { games, index, state } from "../core/state";
import { catalogResource } from "../services/catalog-cache";
import { bySize, byTitle, departures, duplicateInstalls, inactive, installBytes, installIndex, lastActivity,
  matchInstalls, releasedSpace, type InstallRow } from "../services/installs";
import { leavingCatalog } from "../services/leaving";
import { connect } from "../services/sync";
import { busy, details, previewProduct, sessionEpoch } from "../store";
import { Action, Caption, Field, Heading, Icon, Meter, Toggle } from "../ui/controls";

const pc = ":pc", all = ":all";
const size = (bytes: number) => bytes < 1e6 ? nf(bytes) + " B" : bytes < 1e9 ? nf(bytes / 1e6) + " MB" : nf(bytes / 1e9, 1) + " GB";
type Report = InstallConsole & { data?: InstallSnapshot; error?: string | null };
type Filter = "installed" | "missing" | "old" | "finished" | "duplicates" | "leaving";

function Disk(p: { drive: InstallDrive; released: number; needed?: number }) {
  const free = () => p.drive.free + p.released;
  return <View class="gap-1">
    <Caption text={t("installs.space", { drive: p.drive.name, free: size(p.drive.free), total: size(p.drive.total) })} />
    <Meter fraction={1 - p.drive.free / p.drive.total} />
    {Number.isNaN(p.released) ? <Text role="alert" class="text-sm text-destructive">{t("installs.conflict")}</Text> : <>
      {p.released > 0 && <Caption text={t("installs.projection", { amount: size(p.released), free: size(free()) })} />}
      {p.needed != null && (free() >= p.needed ? <Text class="text-sm text-primary">{t("installs.fits")}</Text> :
        <Text class="text-sm text-warning">{t("installs.short", { amount: size(p.needed - free()) })}</Text>)}
    </>}
  </View>;
}

export function Installs() {
  const online = computed(() => state().settings.online !== false);
  const switching = computed(() => busy() === "profile" || busy() === "xbox");
  const account = computed(() => state().accountId ?? "");
  const session = computed(() => ({ epoch: sessionEpoch(), account: account(), enabled: online() && !switching(),
    cache: new Map<string, InstallSnapshot>() }));
  const selected = linkedSignal<string>(() => { session(); return ""; });
  const includePC = linkedSignal(() => { session(); return false; });
  const local = () => selected() === pc;
  const consoles = computed(async ({ signal }) => {
    const scope = session();
    if (!scope.enabled || !scope.account || !await Xbox.signedIn() || signal.aborted) return null;
    return Native.consoles(scope.account, signal);
  });
  const devices = computed(() => {
    const list = consoles.state() === "ready" ? consoles() ?? [] : [];
    return list.filter((d, i) => list.findIndex(other => other.id === d.id) === i).map((d, i) =>
      list.some(other => other.id !== d.id && other.name === d.name) ? { ...d, name: d.name + " #" + (i + 1) } : d);
  });
  const multiple = computed(() => devices().length + Number(includePC()) > 1);
  const comparing = () => selected() === all && multiple();
  const machine = computed<InstallConsole>(() => ({ id: pc, name: t("installs.pc"), model: "PC", drives: [], storagePartial: false }));
  const targets = computed(() => {
    if (local()) return [machine()];
    const list = devices();
    if (comparing()) return includePC() ? [...list, machine()] : list;
    const device = list.find(d => d.id === selected()) ?? list[0];
    return device ? [device] : [];
  });
  const scan = computed(async ({ signal }) => {
    const scope = session(), reports: Report[] = [];
    if (!scope.enabled) return reports;
    // Live tickets are serialized by the native login gate. Stop scheduling on cancellation.
    for (const device of targets()) {
      if (signal.aborted) break;
      const id = device.id;
      try {
        const data = scope.cache.get(id) ?? await (id === pc ? Native.pcGames(scope.account, signal) :
          Native.consoleGames(scope.account, id, !device.drives.length, signal));
        if (signal.aborted) break;
        if (!data.error) scope.cache.set(id, data);
        const drives = device.drives.length ? device.drives : data.drives;
        reports.push({ ...device, data, error: data.error, storagePartial: device.drives.length ? device.storagePartial : data.storagePartial,
          drives: drives.map((disk, i) => !disk.name || drives.some(other => other !== disk && other.name === disk.name)
            ? { ...disk, name: (disk.name || device.model) + " #" + (i + 1) } : disk) });
      } catch (e) {
        if (signal.aborted) break;
        const error = e instanceof Error ? e.message : String(e);
        if (error === "auth.expired" || error === "auth.cancelled" || error === "account.mismatch") {
          scope.cache.clear();
          throw e;
        }
        reports.push({ ...device, error });
      }
    }
    return reports;
  });
  const reports = computed(() => scan.state() === "ready" ? scan() ?? [] : []);
  const failure = computed(() => {
    const e = (!local() && consoles.error()) || scan.error();
    return e instanceof Error ? e.message : e;
  });
  const signIn = computed(() => !local() && (failure() === "auth.expired" || (consoles.state() === "ready" && consoles() === null)));
  const loading = computed(() => switching() || (!local() && consoles.loading()) || scan.loading());
  const readable = computed(() => reports().some(d => d.data && !d.error));
  const complete = computed(() => reports().length === 1 && readable() && !reports()[0].data?.partial && !comparing());
  const requested = linkedSignal<Filter>(() => { session(); return "installed"; });
  const filter = computed(() => {
    const mode = requested();
    if ((mode === "duplicates" && !comparing()) || (mode === "missing" && !complete())) return "installed";
    return mode;
  });
  const missing = () => filter() === "missing";
  const owned = signal(false), largest = signal(false);
  const amount = linkedSignal<string>(() => { session(); return ""; });
  const needed = computed(() => installBytes(amount()));
  const library = computed(() => installIndex(games()));
  const matches = computed(() => {
    const installed: InstallRow[] = [];
    for (const d of reports()) {
      if (!d.data || d.error) continue;
      const result = matchInstalls(library(), d.data.games, d.model, d.id, d.drives, complete());
      if (complete()) return result;
      for (const row of result.installed) installed.push(row);
    }
    return { installed: installed.sort(byTitle), missing: [] };
  });
  const selection = linkedSignal(() => { matches(); return new Set<InstallRow>(); });
  const released = computed(() => releasedSpace(selection()));
  const leaving = computed(() => filter() === "leaving" && session().enabled && readable());
  const { catalog, now, refresh: refreshLeaving } = catalogResource(leaving, leavingCatalog);
  const departuresList = computed(() => catalog.state() === "ready" ? catalog()?.games ?? [] : []);
  const links = computed(() => departuresList().length ? index().leavingMatches(departuresList().map(item => item.id)) : []);
  const departure = computed(() => departures(departuresList(), links(), now()));
  const rows = computed(() => {
    let items = missing() ? matches().missing : matches().installed;
    if (filter() === "duplicates") items = duplicateInstalls(items);
    if (filter() === "old") {
      const time = Date.now();
      items = items.filter(row => inactive(row, time));
    }
    if (filter() === "finished") items = items.filter(row => row.game?.mark?.status === "finished");
    if (leaving()) {
      const match = departure();
      items = items.filter(row => match(row, row.device === pc));
    }
    if (owned()) items = items.filter(row => row.game?.owned === true);
    if (!largest() || missing()) return items;
    return (items === matches().installed ? items.slice() : items).sort(bySize);
  });
  function select(id: string) {
    if (id === pc) includePC.set(true);
    selected.set(id);
    requested.set("installed");
  }
  function toggle(row: InstallRow) {
    const next = new Set(selection());
    if (!next.delete(row)) next.add(row);
    selection.set(next);
  }
  function refresh() {
    if (local()) {
      session().cache.delete(pc);
      scan.refetch();
    } else {
      session().cache.clear();
      consoles.refetch();
    }
  }
  function open(row: InstallRow) {
    if (row.game) details(row.game);
    else if (row.productId) previewProduct({ id: row.productId, title: row.title, platforms: [row.device === pc ? "PC" : "Xbox"] });
  }
  function description(row: InstallRow) {
    const item = leaving() && departure()(row, row.device === pc);
    return [comparing() && reports().find(d => d.id === row.device)?.name, row.drive?.name || t("installs.unknownDrive"),
      row.bytes == null ? t("installs.unknownSize") : size(row.bytes), row.game?.owned && t("export.columns.owned"),
      filter() === "old" && dateS(lastActivity(row)), item && t("leaving.departure", { date: item.day == null ? "–" :
        dateS(item.day, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) })].filter(Boolean).join(" · ");
  }
  return <View class="rounded-lg bg-card p-5 gap-3" testID="installs">
    <View class="flex-row flex-wrap items-center gap-2">
      <View class="flex-1"><Heading text={t("installs.title")} /></View>
      {online() && signIn() ? <Action id="installs-connect" label={t("setup.connect")} disabled={!!busy()} tap={connect} /> :
        <Action id="installs-refresh" icon="sync" label={t(failure() || reports().some(d => d.error) ? "details.retry" : "leaving.refresh")}
          disabled={!online() || loading()} tap={refresh} />}
    </View>
    {!online() ? <Caption text={t("leaving.offline")} /> : <>
      {platform.os === "windows" && <Caption text={t("installs.scope")} />}
      <View class="flex-row flex-wrap items-center gap-2">
        {devices().map((d, i) => <Button testID={"installs-console-" + i} accessibilityLabel={d.name}
            selected={!comparing() && targets()[0]?.id === d.id} onPress={() => select(d.id)}
            class="max-w-full rounded-md min-h-10 px-3 py-2 bg-secondary justify-center focus-visible:ring-2 focus-visible:ring-ring">
          <Text class={!comparing() && targets()[0]?.id === d.id ? "text-sm font-semibold text-primary" : "text-sm font-semibold text-foreground"}>{d.name}</Text>
        </Button>)}
        {platform.os === "windows" && <Action id="installs-pc" label={t("installs.pc")} active={local()} tap={() => select(local() ? "" : pc)} />}
        {multiple() && <Action id="installs-all" label={t("installs.scanAll")} active={comparing()} tap={() => select(all)} />}
      </View>
      {loading() ? <Caption text={t("installs.loading")} /> : signIn() ? <Caption text={t("installs.signIn")} /> :
        failure() ? <Text role="alert" class="text-sm text-destructive">{t(failure() === "auth.cancelled" ? "installs.cancelled" :
          failure() === "account.mismatch" ? "account.mismatch" : failure() === "installs.remote" ? "installs.remote" : "installs.failed")}</Text> :
        !reports().length ? <Caption text={t("installs.none")} /> : <>
          {reports().some(d => d.drives.length) && <View class="gap-1">
            <Caption text={t("installs.simulation")} />
            {!!amount() && <Caption text={t("installs.required")} />}
            <Field id="installs-gb" label={t("installs.required")} value={amount()} edit={amount.set} max={24} />
            {!!amount().trim() && !needed() && <Text class="text-sm text-destructive" role="alert">{t("installs.invalid")}</Text>}
            {!!selection().size && <View class="items-start"><Action id="installs-clear" label={t("installs.clear", { count: selection().size })}
              tap={() => selection.set(new Set())} /></View>}
          </View>}
          {reports().map(d => <View class="gap-2">
            <Text class="text-sm font-semibold text-foreground">{[comparing() && d.name, d.model].filter(Boolean).join(" · ")}</Text>
            {!!d.error && <Text role="alert" class="text-sm text-destructive">{t(d.error === "installs.remote" ? "installs.remote" : "installs.failed")}</Text>}
            {(!d.drives.length || d.storagePartial) && <Caption text={t(d.drives.length ? "installs.partialStorage" : d.id === pc ? "installs.pcStorage" : "installs.noStorage")} />}
            {d.drives.map(disk => <Disk drive={disk} released={released().get(disk) ?? 0} needed={needed()} />)}
            {!!d.data?.partial && <Caption text={t("installs.partial")} />}
          </View>)}
          {readable() && <>
            <View class="flex-row flex-wrap items-center gap-2">
              <Action id="installs-installed" label={t("installs.installed")} active={filter() === "installed"} tap={() => requested.set("installed")} />
              {!comparing() && <Action id="installs-missing" label={t("installs.missing")} active={missing()} disabled={!complete()} tap={() => requested.set("missing")} />}
              <Action id="installs-old" label={t("installs.old")} active={filter() === "old"} tap={() => requested.set("old")} />
              <Action id="installs-finished" label={t("play.finished")} active={filter() === "finished"} tap={() => requested.set("finished")} />
              {multiple() && <Action id="installs-duplicates" label={t("installs.duplicates")} active={filter() === "duplicates"}
                tap={() => { selected.set(all); requested.set("duplicates"); }} />}
              <Action id="installs-leaving" label={t("leaving.title")} active={leaving()} tap={() => requested.set("leaving")} />
            </View>
            <View class="flex-row flex-wrap items-center gap-3">
              {!missing() && <Action id="installs-size" label={t("installs.largest")} active={largest()} tap={() => largest.set(!largest())} />}
              <Toggle label={t("filters.owned")} checked={owned()} tap={() => owned.set(!owned())} />
            </View>
            {leaving() && <View class="gap-1 items-start">
              <Caption text={t("leaving.scope")} />
              {catalog.loading() ? <Caption text={t("leaving.loading")} /> : catalog.error() ? <Text role="alert" class="text-sm text-destructive">{t("leaving.failed")}</Text> :
                catalog()?.partial && <Caption text={t("leaving.partial")} />}
              <Action id="installs-leaving-refresh" icon="sync" label={t(catalog.error() ? "details.retry" : "leaving.refresh")} disabled={catalog.loading()} tap={refreshLeaving} />
            </View>}
            {(!leaving() || catalog.state() === "ready" && !!catalog()) && <>
              {rows().length ? <Caption text={nGames(rows().length)} /> :
                !reports().some(d => d.error || d.data?.partial) && !(leaving() && catalog()?.partial) && <Caption text={t("library.noMatches")} />}
              <List viewport="parent" each={rows()} estimatedItemSize={76}>
                {(row, i) => {
                  const caption = computed(() => description(row()));
                  return <View class="w-full flex-row items-center gap-2 py-2 border-t border-border">
                    <Button testID={"installs-game-" + i()} accessibilityLabel={row().title} disabled={!row().game && !row().productId}
                        onPress={() => open(row())} class="flex-1 min-w-0 items-start gap-1 py-1 focus-visible:ring-2 focus-visible:ring-ring">
                      <Text class="text-sm font-semibold text-foreground">{row().title}</Text>
                      {!missing() && <Caption text={caption()} />}
                    </Button>
                    {!!row().drive && !!row().bytes && <Checkbox testID={"installs-simulate-" + i()} checked={selection().has(row())}
                      accessibilityLabel={t("installs.simulate", { title: row().title + " · " + caption() })} onChange={() => toggle(row())}
                      class="size-10 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring"
                      indicatorClass="size-6 items-center justify-center rounded border border-border checked:border-primary"
                      indicator={<Icon name="check" />} />}
                  </View>;
                }}
              </List>
            </>}
          </>}
        </>}
    </>}
  </View>;
}
