import { readdirSync, writeFileSync } from "node:fs";

const codes = Intl.supportedValuesOf("currency");
const assets = new Set(readdirSync("node_modules/flag-icons/flags/4x3"));
const flag = code => code.slice(0, 2).toLowerCase() + ".svg";
// ISO 4217 X codes have no single issuing country. EUR uses the EU flag.
const flagged = codes.filter(code => !code.startsWith("X") && assets.has(flag(code)));

// NSH 0.10.1 lacks Intl.DisplayNames. Resolve the names with Node's ICU during setup.
const names = {};
for (const file of readdirSync("locales").filter(file => file.endsWith(".json"))) {
  const locale = file.slice(0, -5);
  const region = new Intl.DisplayNames(locale, { type: "region" });
  const short = new Intl.DisplayNames(locale, { type: "region", style: "short" });
  const currency = new Intl.DisplayNames(locale, { type: "currency" });
  names[locale] = Object.fromEntries(codes.map(code => {
    const display = code === "HKD" || code === "MOP" ? short : region;
    return [code, [flagged.includes(code) ? display.of(code.slice(0, 2)) : "", currency.of(code)]];
  }));
}

writeFileSync("src/core/recapCurrencies.generated.ts", [
  ...flagged.map(code => `import ${code} from "flag-icons/flags/4x3/${flag(code)}";`),
  `export const flags: Record<string, import("nsh").ImageAsset | undefined> = { ${flagged.join(", ")} };`,
  `export const names: Record<string, Record<string, [string, string]>> = ${JSON.stringify(names)};`,
  "",
].join("\n"));
