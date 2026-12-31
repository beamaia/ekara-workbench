// Starts `ekara serve` for a test file on its own temp project and stops it by PID.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
export const SHOTS = process.env.EKARA_SHOTS ?? "/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui";

export interface Server { url: string; project: string; proc: ChildProcess; stop(): Promise<void> }

/**
 * `env` is added to the core's environment. Unless a test sets EKARA_CLAUDE_CLI (cc-core.spec.ts points it at the
 * core's fake `claude`), it points at a path that does not exist, so no e2e test ever runs the real Claude Code CLI.
 */
export async function startServer(port = Number(process.env.EKARA_E2E_PORT ?? 8766), opts: { env?: Record<string, string>; files?: Record<string, string>; onboarding?: boolean } = {}): Promise<Server> {
  mkdirSync(SHOTS, { recursive: true });
  const project = mkdtempSync(join(process.env.EKARA_E2E_TMP ?? tmpdir(), "ekara-uidev-e2e-"));
  for (const [name, text] of Object.entries(opts.files ?? {})) {
    mkdirSync(dirname(join(project, name)), { recursive: true });
    writeFileSync(join(project, name), text);
  }
  // Keys go to a config folder of this run (never the OS keychain or ~/.config), and no real key leaks in.
  const config = mkdtempSync(join(process.env.EKARA_E2E_TMP ?? tmpdir(), "ekara-uidev-config-"));
  const env: Record<string, string | undefined> = { ...process.env, EKARA_CLAUDE_CLI: join(project, ".no-claude-in-e2e"), EKARA_CONFIG_DIR: config, EKARA_NO_KEYRING: "1", ...opts.env };
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DEEPSEEK_API_KEY", "GEMINI_API_KEY"]) delete env[k];
  const proc = spawn("uv", ["run", "--project", "core", "ekara", "serve", "--project", project, "--port", String(port), "--no-browser"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const url = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`ekara serve did not start:\n${log}`)), 60_000);
    const onData = (b: Buffer) => {
      log += b.toString();
      const m = /\{"port": ?(\d+), ?"token": ?"([^"]+)"\}/.exec(log);
      if (!m) return;
      clearTimeout(timer);
      // The "Connect a model" screen opens by itself on a new project; only its own spec wants that.
      ok(`http://127.0.0.1:${m[1]}/?token=${m[2]}${opts.onboarding ? "" : "&onboarding=0"}`);
    };
    proc.stdout!.on("data", onData);
    proc.stderr!.on("data", onData);
    proc.on("exit", (code) => fail(new Error(`ekara serve exited with ${code}:\n${log}`)));
  });
  return {
    url, project, proc,
    async stop() {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
      if (proc.exitCode === null) proc.kill("SIGKILL");
    },
  };
}

/**
 * Night shift: the notebooks & files panel is a flyout from the icon rail and starts closed. Tests that work
 * with the file list open it and pin it, which docks it beside the notebook as the old left column was.
 */
export async function pinFiles(page: import("@playwright/test").Page) {
  const panel = page.locator(".col-left");
  if (!(await panel.isVisible())) await page.getByTestId("rail-files").click();
  const pin = page.getByTestId("flyout-pin");
  if ((await pin.count()) && (await pin.getAttribute("aria-pressed")) !== "true") await pin.click();
  await panel.waitFor({ state: "visible" });
}
