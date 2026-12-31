// Fills src-tauri/resources/ with what the app bundles:
//   bin/uv[.exe]          the uv binary (EKARA_UV_BIN, or the `uv` found on PATH; UV_VERSION names it
//                         when it cannot run here)
//   wheels/ekara_core-*.whl  built from ../core with `uv build`
//   wheels/constraints.txt   the versions pinned by core/uv.lock
//   licenses/             licence texts (desktop/licenses, the repo LICENSE, the uv version)
// and refreshes ui/tokens.css from app/src/theme/tokens.css.
// Usage: node scripts/prepare-resources.mjs
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const repo = resolve(desktop, "..");
const res = join(desktop, "src-tauri", "resources");
const win = process.platform === "win32";
const uvName = win ? "uv.exe" : "uv";

function which(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir && existsSync(p)) return p;
  }
  return null;
}

function fresh(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

// 0. the app's own pages use the UI's design tokens: keep ui/tokens.css a copy of the app's
copyFileSync(join(repo, "app", "src", "theme", "tokens.css"), join(desktop, "ui", "tokens.css"));

// 1. uv: the binary to bundle (EKARA_UV_BIN, e.g. a release download for the target architecture;
//    default the `uv` on PATH) and the uv that runs here (always the one on PATH).
const hostUv = which(uvName);
const uvSrc = process.env.EKARA_UV_BIN || hostUv;
if (!uvSrc || !hostUv) {
  console.error(`prepare-resources: no ${uvName} on PATH; install uv (and set EKARA_UV_BIN to bundle another one)`);
  process.exit(1);
}
fresh(join(res, "bin"));
const uvDst = join(res, "bin", uvName);
copyFileSync(uvSrc, uvDst);
if (!win) chmodSync(uvDst, 0o755);
let uvVersion = process.env.UV_VERSION ? `uv ${process.env.UV_VERSION}` : "";
try {
  uvVersion = execFileSync(uvDst, ["--version"], { encoding: "utf8" }).trim();
} catch {
  // A binary for another architecture (cross build): keep UV_VERSION.
}
if (process.platform === "darwin") {
  // Apple Silicon only runs signed code: give the bundled uv an ad-hoc signature too.
  try {
    execFileSync("codesign", ["--force", "--sign", "-", uvDst], { stdio: "inherit" });
  } catch (e) {
    console.warn("prepare-resources: codesign of uv failed:", e.message);
  }
}
console.log(`bundled ${uvVersion || "uv (unknown version)"} from ${uvSrc}`);

// 2. the ekara-core wheel (the built web UI in core/src/ekara_core/web is part of it)
fresh(join(res, "wheels"));
execFileSync(hostUv, ["build", "--wheel", "--out-dir", join(res, "wheels"), join(repo, "core")], { stdio: "inherit" });
// Only the wheel is bundled (uv build also leaves a .gitignore in the folder).
for (const f of readdirSync(join(res, "wheels"))) if (!f.endsWith(".whl")) rmSync(join(res, "wheels", f));
const wheels = readdirSync(join(res, "wheels")).filter((f) => f.startsWith("ekara_core-") && f.endsWith(".whl"));
if (wheels.length !== 1) {
  console.error("prepare-resources: expected one ekara_core wheel, got", wheels);
  process.exit(1);
}
console.log(`bundled wheel ${wheels[0]}`);
// The versions core/uv.lock pins, as constraints: first-launch installs get the tested versions.
execFileSync(hostUv, ["export", "--project", join(repo, "core"), "--frozen", "--no-dev", "--no-emit-project", "--no-hashes",
  "--format", "requirements-txt", "--output-file", join(res, "wheels", "constraints.txt")], { stdio: ["ignore", "ignore", "inherit"] });
console.log("bundled constraints.txt (from core/uv.lock)");

// 3. licences
fresh(join(res, "licenses"));
for (const f of readdirSync(join(desktop, "licenses"))) copyFileSync(join(desktop, "licenses", f), join(res, "licenses", f));
copyFileSync(join(repo, "LICENSE"), join(res, "licenses", "Ekara-LICENSE"));
writeFileSync(join(res, "licenses", "uv-VERSION.txt"), `${uvVersion}\n`);
console.log("resources ready in", res);
