// Checks every installed package (prod and dev) against the allowed licence list.
// Usage: node scripts/check-licenses.mjs   (exit 1 on a disallowed licence)
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = /^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|0BSD|Apache-2\.0|BlueOak-1\.0\.0|CC0-1\.0|Unlicense|Python-2\.0|CC-BY-4\.0)$/;
// Reviewed exceptions. Code licences below are not shipped in the built bundle; the two font packages are
// shipped as font files only, under the SIL Open Font License 1.1, which permits bundling and redistribution
// with software (the licence travels with the fonts; DES-r1-23).
const EXCEPTIONS = {
  "@fontsource-variable/inter": "OFL-1.1; Inter (latin, variable) woff2 bundled as a font file; OFL permits bundling",
  "@fontsource/jetbrains-mono": "OFL-1.1; JetBrains Mono (latin 400/600) woff2 bundled as font files; OFL permits bundling",
  argparse: "PSF-2.0 (permissive); used only by markdown-it's CLI entry, not bundled",
  lightningcss: "MPL-2.0; Vite build-time CSS tool, dev dependency, not shipped",
  "axe-core": "MPL-2.0; accessibility checker used only by the Playwright tests (UI-05), not shipped",
  "@axe-core/playwright": "MPL-2.0; Playwright adapter for axe-core, test-only, not shipped",
};
// Platform binaries of lightningcss (lightningcss-linux-x64-gnu, -musl, -darwin-arm64, ...).
const exceptionFor = (name) => EXCEPTIONS[name] ?? (name.startsWith("lightningcss-") ? "MPL-2.0; native binary of lightningcss, build-time only" : undefined);
const root = new URL("..", import.meta.url).pathname;
const nm = join(root, "node_modules");
const bad = [];
let count = 0;

function check(dir) {
  const pj = join(dir, "package.json");
  if (!existsSync(pj)) return;
  const p = JSON.parse(readFileSync(pj, "utf8"));
  if (!p.name || !p.version) return;
  count++;
  let lic = p.license ?? (Array.isArray(p.licenses) ? p.licenses.map((l) => l.type).join(" OR ") : undefined);
  if (typeof lic === "object" && lic) lic = lic.type;
  const parts = String(lic ?? "UNKNOWN").replace(/[()]/g, "").split(/\s+OR\s+/);
  const and = String(lic ?? "").replace(/[()]/g, "").split(/\s+AND\s+/);
  const ok = lic && (parts.some((x) => ALLOWED.test(x.trim())) || (and.length > 1 && and.every((x) => ALLOWED.test(x.trim()))));
  if (!ok && exceptionFor(p.name)) { console.log(`exception ${p.name}@${p.version}: ${exceptionFor(p.name)}`); return; }
  if (!ok) bad.push(`${p.name}@${p.version}: ${lic ?? "UNKNOWN"}`);
}

function walk(base) {
  if (!existsSync(base)) return;
  for (const e of readdirSync(base)) {
    if (e.startsWith(".")) continue;
    const d = join(base, e);
    if (e.startsWith("@")) { for (const s of readdirSync(d)) { check(join(d, s)); walk(join(d, s, "node_modules")); } }
    else { check(d); walk(join(d, "node_modules")); }
  }
}
walk(nm);
console.log(`checked ${count} packages`);
if (bad.length) { console.log("disallowed or unknown licences:\n  " + bad.join("\n  ")); process.exit(1); }
console.log("all licences allowed (MIT/BSD/ISC/Apache family)");
