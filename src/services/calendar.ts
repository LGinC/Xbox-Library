import { localeSettings } from "nsh";

export function monthStart(year: number, month: number) {
  localeSettings().timeZone;
  const date = new Date(0);
  date.setFullYear(year, month - 1, 1);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
