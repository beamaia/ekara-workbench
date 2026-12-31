/*
 * The Claude Code driver's UI (docs 08 and 08b, contract v0.8): the provider card with its disclosure and status,
 * the model menu entry, the permission prompt (keyboard-first, overlay isolation, axe zero in both themes), and how
 * a Claude Code turn renders (denied notebook write -> proposal, API-equivalent usage).
 *
 * These run the built app against its in-memory fake backend (?fake=1), which plays the same scripted turn as the
 * core's fake `claude` executable. The core's own Claude Code path is covered in cc-core.spec.ts.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { startServer, SHOTS, type Server } from "./server";

const DISCLOSURE = "Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.";
let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });

async function open(page: Page, theme: "light" | "dark", cc?: string) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${server.url}&fake=1${cc ? `&cc=${cc}` : ""}`);
  await expect(page.getByTestId("project-name")).toBeVisible();
  await page.getByTestId(`theme-${theme}`).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

/** Sends a message and returns the new turn (not the previous last one, which may already be finished). */
async function send(page: Page, text: string) {
  const turns = page.getByTestId("turn");
  const n = await turns.count();
  await page.getByTestId("composer").fill(text);
  await page.keyboard.press("Enter");
  await expect(turns).toHaveCount(n + 1);
  return turns.nth(n);
}

async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude(".vega-host").analyze();
  return r.violations.map((v) => `${label}: [${v.impact}] ${v.id} (${v.nodes.length}) ${v.help} :: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ") + (v.id === "color-contrast" ? ` {${n.any[0]?.message?.slice(0, 120)}}` : "")).join(" | ")}`);
}

test("CC: the provider card shows status, the CLI path and the disclosure verbatim; no sign-in of its own", async ({ page }) => {
  await open(page, "dark");
  await page.getByTestId("open-settings").click();
  const card = page.getByTestId("cc-card");
  await expect(card).toContainText("Claude Code (your install)");
  await expect(card.getByTestId("cc-disclosure")).toHaveText(DISCLOSURE);
  await expect(card.getByTestId("cc-status")).toHaveText(/installed · v2\.1\.4/);
  await expect(card.getByTestId("cc-path")).toHaveText("/usr/local/bin/claude");
  await expect(card.getByRole("button", { name: /sign in|log in|login/i })).toHaveCount(0);
  await expect(card.locator("input[type=password]")).toHaveCount(0);
  // Picking an alias fills the agent model; Save applies it.
  await card.getByTestId("cc-model-sonnet").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("model-name")).toHaveText("claude-code/sonnet");
});

for (const [cc, status, reason] of [
  ["signed_out", "not signed in", "Run claude once in a terminal and sign in"],
  ["missing", "not installed", "was not found on PATH"],
  ["old", "v1.0.31 · needs 2.0.0+", "older than the minimum"],
] as const) {
  test(`CC: the card explains a CLI that is ${cc.replace("_", " ")}, and the model menu can't pick it`, async ({ page }) => {
    await open(page, "light", cc);
    await page.getByTestId("open-settings").click();
    const card = page.getByTestId("cc-card");
    await expect(card.getByTestId("cc-status")).toHaveText(status);
    await expect(card.getByTestId("cc-reason")).toContainText(reason);
    await expect(card.getByTestId("cc-model-opus")).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.locator(".model-btn").click();
    await expect(page.getByTestId("model-cc-heading")).toContainText(status);
    await expect(page.getByTestId("model-cc-opus")).toBeDisabled();
    await expect(page.getByTestId("model-cc-setup")).toBeVisible();
  });
}

test("CC: the model menu has the entry with default / opus / sonnet", async ({ page }) => {
  await open(page, "dark");
  await page.locator(".model-btn").click();
  await expect(page.getByTestId("model-cc-heading")).toHaveText(/Claude Code \(your install\)\s*installed · v2\.1\.4/);
  for (const a of ["default", "opus", "sonnet"]) await expect(page.getByTestId(`model-cc-${a}`)).toBeEnabled();
  await page.screenshot({ path: join(SHOTS, "e2e-cc-model-menu.png") });
  await page.keyboard.press("ArrowDown"); // the heading is skipped by the arrow keys
  await page.getByTestId("model-cc-opus").click();
  await expect(page.getByTestId("model-name")).toHaveText("claude-code/opus");
});

for (const theme of ["dark", "light"] as const) {
  test(`CC: the permission prompt is keyboard-first and isolated; a Claude Code turn renders (${theme})`, async ({ page }) => {
    await open(page, theme);
    await page.locator(".model-btn").click();
    await page.getByTestId("model-cc-default").click();
    const cells = page.getByTestId("cell");
    const nCells = await cells.count();
    const turn = await send(page, "Summarise churn and save the summary");
    const prompt = page.getByTestId("permission-prompt");
    await expect(prompt).toBeVisible({ timeout: 15_000 });
    await expect(prompt).toHaveAttribute("role", "alertdialog");
    await expect(prompt.getByTestId("perm-path")).toHaveText("/home/you/projects/exports/churn-summary.md");
    await expect(prompt).toContainText("Outside the project");
    await expect(prompt.getByTestId("perm-summary")).toHaveText("Write a summary file outside the project folder.");
    // Focus starts on Deny (Enter is the safe answer), and Tab stays inside the prompt.
    await expect(prompt.getByTestId("perm-deny")).toBeFocused();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      expect(await prompt.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    // Notebook command-mode keys are inert behind it (b would add a cell below).
    await page.keyboard.press("b");
    await page.keyboard.press("j");
    await expect(cells).toHaveCount(nCells);
    const out = await axe(page, `prompt ${theme}`);
    await page.screenshot({ path: join(SHOTS, `e2e-cc-prompt-${theme}.png`) });
    // A allows once.
    await page.keyboard.press("a");
    await expect(prompt).toHaveCount(0);
    await expect(turn).toHaveAttribute("data-status", "ok", { timeout: 15_000 });
    await expect(turn.getByTestId("permission-row")).toHaveAttribute("data-status", "allowed");
    await expect(turn.getByTestId("steered-note")).toHaveText(/Direct write to analysis\.py denied → proposed instead/);
    await expect(turn.locator(".proposal.card")).toBeVisible();
    await expect(turn.getByTestId("tool-call").filter({ hasText: "ekara_propose_cells" })).toBeVisible();
    await expect(turn.getByTestId("api-equivalent")).toHaveText(/API-equivalent \$0\.073 \(not billed by Ekara\)/);
    out.push(...await axe(page, `turn ${theme}`));
    // Escape denies.
    const t2 = await send(page, "Save it again");
    await expect(prompt).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(t2).toHaveAttribute("data-status", "ok", { timeout: 15_000 });
    await expect(t2.getByTestId("permission-row")).toHaveAttribute("data-status", "denied");
    await expect(t2.getByTestId("tool-call").filter({ hasText: "denied by you" })).toBeVisible();
    // Allow for this session: the next turn doesn't ask.
    const t3 = await send(page, "Once more");
    await expect(prompt).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("s");
    await expect(t3).toHaveAttribute("data-status", "ok", { timeout: 15_000 });
    await expect(t3.getByTestId("permission-row")).toHaveAttribute("data-status", "allowed_session");
    const t4 = await send(page, "And again");
    await expect(t4).toHaveAttribute("data-status", "ok", { timeout: 15_000 });
    await expect(t4.getByTestId("permission-row")).toHaveCount(0);
    await expect(t4.getByTestId("tool-call").filter({ hasText: "wrote 1 file" })).toBeVisible();
    await page.screenshot({ path: join(SHOTS, `e2e-cc-turn-${theme}.png`) });
    // Usage: API-equivalent, kept out of today's spend; plan limits "not reported".
    await page.getByTestId("rail-usage").click();
    await expect(page.getByTestId("usage-api-equivalent")).toContainText("API-equivalent");
    await expect(page.getByTestId("usage-limits-none")).toContainText("not reported");
    out.push(...await axe(page, `usage ${theme}`));
    await page.keyboard.press("Escape");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("cc-card")).toBeVisible();
    out.push(...await axe(page, `settings ${theme}`));
    expect(out, out.join("\n")).toEqual([]);
  });
}
