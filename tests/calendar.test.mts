import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { spawnSync } from "node:child_process";
import vm from "node:vm";

if (!process.env.CALENDAR_TEST_ZONE) {
  for (const zone of ["Asia/Shanghai", "America/New_York", "Pacific/Auckland"]) {
    const result = spawnSync(process.execPath, [import.meta.filename], {
      env: { ...process.env, TZ: zone, CALENDAR_TEST_ZONE: zone }, encoding: "utf8",
    });
    assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join("\n"));
    process.stdout.write(result.stdout);
  }
} else {
  const context = vm.createContext({ localeSettings: () => ({ timeZone: process.env.TZ }), locale: () => "en" });
  const source = readFileSync(new URL("../src/services/calendar.ts", import.meta.url), "utf8");
  vm.runInContext(stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm, "").replace(/\bexport /g, "")), context);
  const formatter = readFileSync(new URL("../src/core/i18n.js", import.meta.url), "utf8");
  vm.runInContext(formatter.replace(/^import .*;\r?\n/gm, "").replace(/\bexport /g, ""), context);
  const expected = {
    "Asia/Shanghai": ["2026-12-31T16:00:00Z", "2027-02-28T16:00:00Z", "2027-03-31T16:00:00Z"],
    "America/New_York": ["2027-01-01T05:00:00Z", "2027-03-01T05:00:00Z", "2027-04-01T04:00:00Z"],
    "Pacific/Auckland": ["2026-12-31T11:00:00Z", "2027-02-28T11:00:00Z", "2027-03-31T11:00:00Z"],
  }[process.env.CALENDAR_TEST_ZONE]!;
  for (const [i, month] of [1, 3, 4].entries()) {
    assert.equal(context.monthStart(2027, month), Date.parse(expected[i]));
  }
  assert.equal(context.monthStart(2026, 13), context.monthStart(2027, 1));
  assert.equal(new Date(context.monthStart(95, 1)).getFullYear(), 95);
  const start = context.monthStart(2027, 1);
  assert.equal(new Date(start - 1).getFullYear(), 2026);
  assert.equal(new Date(start).getFullYear(), 2027);
  if (process.env.CALENDAR_TEST_ZONE === "America/New_York") {
    assert.equal(context.monthStart(2027, 4) - context.monthStart(2027, 3), 31 * 86400000 - 3600000);
  }
  for (const lang of ["en", "zh-CN", "ar"]) {
    context.locale = () => lang;
    const fields = { dateStyle: "medium", timeStyle: "short" };
    const local = new Date(2027, 0, 1, 0, 30);
    const displayed = context.dateS(local, fields);
    assert.equal(context.dateS(local.toISOString(), fields), displayed);
    assert.equal(context.dateS(local.getTime(), fields), displayed);
    assert.notEqual(context.dateS(start - 1), context.dateS(start));
  }
  console.log("PASS " + process.env.CALENDAR_TEST_ZONE + ": local display, UTC month boundaries, year rollover and DST");
}
