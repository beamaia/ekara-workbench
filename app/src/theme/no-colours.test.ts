import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// UI-01: tokens.css is the only file that holds colours. The fake backend is exempt: its colours are
// sample output data (a simulated matplotlib figure), not UI.
const SRC = resolve(__dirname, "..");
const EXEMPT = new Set(["theme/tokens.css", "rpc/fake.ts"]);
const COLOUR = /#[0-9a-fA-F]{3,8}\b(?![\w-])|rgba?\(|hsla?\(/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("colours live only in tokens.css", () => {
  for (const file of walk(SRC).filter((f) => /\.(css|tsx?|html)$/.test(f) && !/\.test\.tsx?$/.test(f))) {
    const rel = relative(SRC, file);
    if (EXEMPT.has(rel)) continue;
    it(rel, () => {
      const lines = readFileSync(file, "utf8").split("\n");
      const bad = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => COLOUR.test(l.replace(/&#\w+;|"#[\w-]+"|'#[\w-]+'|\[data-cell-id|url\(#/g, "")));
      expect(bad.map(([n, l]) => `${n}: ${l.trim()}`)).toEqual([]);
    });
  }
});
