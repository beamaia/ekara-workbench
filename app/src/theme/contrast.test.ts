import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Parses tokens.css and checks WCAG AA (4.5:1 for text, 3:1 for large/UI marks) in both themes (UI-05).
const css = readFileSync(resolve(__dirname, "tokens.css"), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector + " {");
  const body = css.slice(start, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--(ek-[\w-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}
// Dark is the default (:root); light overrides under [data-theme="light"] (Night shift).
const dark = block(":root");
const light = { ...dark, ...block('[data-theme="light"]') };

function lum(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a: string, b: string) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const TEXT_ON = ["ek-surface", "ek-surface-2", "ek-bg"];
const TEXT = ["ek-text", "ek-text-muted", "ek-text-faint", "ek-accent-text", "ek-ok", "ek-stale", "ek-error", "ek-running", "ek-queued",
  "ek-actor-user", "ek-actor-agent", "ek-actor-external", "ek-code-keyword", "ek-code-string", "ek-code-number", "ek-code-comment",
  "ek-code-function", "ek-code-type", "ek-chart-axis"];
const ON_SOFT: [string, string][] = [["ek-ok", "ek-ok-soft"], ["ek-stale", "ek-stale-soft"], ["ek-error", "ek-error-soft"],
  ["ek-running", "ek-running-soft"], ["ek-queued", "ek-queued-soft"], ["ek-never", "ek-never-soft"], ["ek-accent-text", "ek-accent-soft"],
  ["ek-actor-agent", "ek-actor-agent-soft"], ["ek-actor-user", "ek-actor-user-soft"], ["ek-diff-add-text", "ek-diff-add"],
  ["ek-diff-del-text", "ek-diff-del"], ["ek-text-on-accent", "ek-accent"],
  // round 5: path tags (DES-r1-21) and tiles on the raised surface
  ["ek-text-muted", "ek-surface-3"], ["ek-text", "ek-surface-3"]];

for (const [name, t] of [["light", light], ["dark", dark]] as const) {
  describe(`${name} theme contrast`, () => {
    for (const fg of TEXT)
      for (const bg of TEXT_ON)
        it(`${fg} on ${bg} >= 4.5`, () => expect(ratio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5));
    for (const [fg, bg] of ON_SOFT) it(`${fg} on ${bg} >= 4.5`, () => expect(ratio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5));
    for (let i = 1; i <= 8; i++)
      it(`chart-${i} on surface >= 3 (graphical)`, () => expect(ratio(t[`ek-chart-${i}`], t["ek-surface"])).toBeGreaterThanOrEqual(3));
    it("code text on code bg >= 4.5", () => {
      for (const k of ["ek-code-keyword", "ek-code-string", "ek-code-number", "ek-code-comment", "ek-code-function", "ek-code-type"])
        expect(ratio(t[k], t["ek-code-bg"]), k).toBeGreaterThanOrEqual(4.5);
    });
    it("ANSI colours on surface-2 >= 4.5", () => {
      for (let i = 1; i <= 15; i++) if (i !== 0) expect(ratio(t[`ek-ansi-${i}`], t["ek-surface-2"]), `ansi-${i}`).toBeGreaterThanOrEqual(4.5);
    });
  });
}
