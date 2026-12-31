// Fills src-tauri/resources/ with what the app bundles:
//   bin/uv[.exe]          the uv binary (EKARA_UV_BIN, or the `uv` found on PATH)
//   wheels/ekara_core-*.whl  built from ../core with `uv build`
//   licenses/             licence texts (desktop/licenses, the repo LICENSE, the uv version)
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

// 1. uv
const uvSrc = process.env.EKARA_UV_BIN || which(uvName);
if (!uvSrc) {
  console.error(`prepare-resources: no ${uvName} found; install uv or set EKARA_UV_BIN`);
  process.exit(1);
}
fresh(join(res, "bin"));
const uvDst = join(res, "bin", uvName);
copyFileSync(uvSrc, uvDst);
if (!win) chmodSync(uvDst, 0o755);
const uvVersion = execFileSync(uvDst, ["--version"], { encoding: "utf8" }).trim();
if (process.platform === "darwin") {
  // Apple Silicon only runs signed code: give the bundled uv an ad-hoc signature too.
  try {
    execFileSync("codesign", ["--force", "--sign", "-", uvDst], { stdio: "inherit" });
  } catch (e) {
    console.warn("prepare-resources: codesign of uv failed:", e.message);
  }
}
console.log(`bundled ${uvVersion} from ${uvSrc}`);

// 2. the ekara-core wheel (the built web UI in core/src/ekara_core/web is part of it)
fresh(join(res, "wheels"));
execFileSync(uvDst, ["build", "--wheel", "--out-dir", join(res, "wheels"), join(repo, "core")], { stdio: "inherit" });
const wheels = readdirSync(join(res, "wheels")).filter((f) => f.startsWith("ekara_core-") && f.endsWith(".whl"));
if (wheels.length !== 1) {
  console.error("prepare-resources: expected one ekara_core wheel, got", wheels);
  process.exit(1);
}
console.log(`bundled wheel ${wheels[0]}`);

// 3. licences
fresh(join(res, "licenses"));
for (const f of readdirSync(join(desktop, "licenses"))) copyFileSync(join(desktop, "licenses", f), join(res, "licenses", f));
copyFileSync(join(repo, "LICENSE"), join(res, "licenses", "Ekara-LICENSE"));
writeFileSync(join(res, "licenses", "uv-VERSION.txt"), `${uvVersion}\n`);
console.log("resources ready in", res);
