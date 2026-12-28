// Starts `ekara serve` for a test file on its own temp project and stops it by PID.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
export const SHOTS = process.env.EKARA_SHOTS ?? "/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui";

export interface Server { url: string; project: string; proc: ChildProcess; stop(): Promise<void> }

export async function startServer(port = Number(process.env.EKARA_E2E_PORT ?? 8766)): Promise<Server> {
  mkdirSync(SHOTS, { recursive: true });
  const project = mkdtempSync(join(process.env.EKARA_E2E_TMP ?? tmpdir(), "ekara-uidev-e2e-"));
  const proc = spawn("uv", ["run", "--project", "core", "ekara", "serve", "--project", project, "--port", String(port), "--no-browser"], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const url = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`ekara serve did not start:\n${log}`)), 60_000);
    const onData = (b: Buffer) => {
      log += b.toString();
      const m = /\{"port": ?(\d+), ?"token": ?"([^"]+)"\}/.exec(log);
      if (!m) return;
      clearTimeout(timer);
      ok(`http://127.0.0.1:${m[1]}/?token=${m[2]}`);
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
