// Checks the desktop package's npm dependencies (only build tooling: the Tauri CLI) against the
// same allowed list as app/scripts/check-licenses.mjs. Rust crates: scripts/check_cargo_licenses.py.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED = /^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|0BSD|Apache-2\.0|CC0-1\.0|Unlicense)$/;
const nm = fileURLToPath(new URL("../node_modules", import.meta.url));
const bad = [];
let count = 0;
function check(dir) {
  const pj = join(dir, "package.json");
  if (!existsSync(pj)) return;
  const p = JSON.parse(readFileSync(pj, "utf8"));
  if (!p.name || !p.version) return;
  count++;
  const lic = String(p.license ?? "UNKNOWN").replace(/[()]/g, "");
  if (!lic.split(/\s+OR\s+/).some((x) => ALLOWED.test(x.trim()))) bad.push(`${p.name}@${p.version}: ${lic}`);
}
for (const e of existsSync(nm) ? readdirSync(nm) : []) {
  if (e.startsWith(".")) continue;
  if (e.startsWith("@")) for (const s of readdirSync(join(nm, e))) check(join(nm, e, s));
  else check(join(nm, e));
}
for (const b of bad) console.log(b);
console.log(`${count} packages checked, ${bad.length} disallowed`);
// No packages found means the check looked in the wrong place, not that everything is allowed.
process.exit(bad.length || !count ? 1 : 0);
