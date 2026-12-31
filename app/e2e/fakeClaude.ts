// The core's fake `claude` executable (core/tests/server/fake_claude.py) wired for e2e: a wrapper script the core
// finds through EKARA_CLAUDE_CLI, a script of turns, and a mode file that switches what `--version` and
// `auth status` report without restarting the core. It never runs the real CLI and has no credentials.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO } from "./server";

export type Step = Record<string, unknown>;
export interface FakeTurn { match: string; steps: Step[] }

export class FakeClaude {
  readonly dir = mkdtempSync(join(process.env.EKARA_E2E_TMP ?? tmpdir(), "ekara-fake-claude-"));
  readonly cli = join(this.dir, "claude");
  readonly script = join(this.dir, "script.json");
  readonly modeFile = join(this.dir, "mode.env");

  constructor() {
    writeFileSync(this.cli, `#!/bin/sh\n[ -f "${this.modeFile}" ] && . "${this.modeFile}"\nexec python3 "${join(REPO, "core/tests/server/fake_claude.py")}" "$@"\n`);
    this.installed(true);
    this.turns([]);
    this.mode({});
  }

  /** The env for startServer: the core finds this wrapper, and the fake reads its script and state from here. */
  get env(): Record<string, string> {
    return { EKARA_CLAUDE_CLI: this.cli, FAKE_CLAUDE_SCRIPT: this.script, FAKE_CLAUDE_STATE: join(this.dir, "state") };
  }

  turns(turns: FakeTurn[]) { writeFileSync(this.script, JSON.stringify({ turns })); }

  /** version: what `--version` prints; auth: "yes" | "no" (signed out) | "missing" (an older CLI without `auth`). */
  mode(m: { version?: string; auth?: "yes" | "no" | "missing" }) {
    writeFileSync(this.modeFile, `export FAKE_CLAUDE_VERSION=${m.version ?? "2.1.0"}\nexport FAKE_CLAUDE_AUTH=${m.auth ?? "yes"}\n`);
  }

  /** Not executable reads as not installed (EKARA_CLAUDE_CLI is the only place the core looks). */
  installed(on: boolean) { chmodSync(this.cli, on ? 0o755 : 0o644); }
}
