/*
 * UI-05: axe-core over every panel, in light and dark, against the real core.
 * Scans the whole page (all three columns and the bottom tabs), then each overlay.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });

async function scan(page: Page, label: string) {
  // Third-party chart SVG and KaTeX MathML are outside our markup; everything else is checked.
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude(".vega-host").analyze();
  return r.violations.map((v) => `${label}: [${v.impact}] ${v.id} (${v.nodes.length}) ${v.help} :: ${v.nodes.slice(0, 4).map((n) => n.target.join(" ") + (v.id === "color-contrast" ? ` {${n.any[0]?.message?.slice(0, 140)}}` : "")).join(" | ")}`);
}

async function setup(page: Page, name: string) {
  await page.goto(server.url);
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText(name);
  const cells = page.getByTestId("cell");
  await cells.first().locator(".cm-content").click();
  await page.keyboard.insertText('import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3, 4], "y": ["a", "b", None, "d"]})\nprint("rows", len(df))\ndf');
  await page.keyboard.press("Shift+Enter");
  await expect(cells.first().locator("[data-state=ok]")).toBeVisible({ timeout: 60_000 });
  await cells.nth(1).locator(".cm-content").click();
  await page.keyboard.insertText('ekara.chart(df, mark="bar", x="y", y="x")');
  await page.keyboard.press("Shift+Enter");
  await expect(cells.nth(1).locator("[data-state=ok]")).toBeVisible({ timeout: 60_000 });
  await cells.nth(2).locator(".cm-content").click();
  await page.keyboard.insertText("1/0");
  await page.keyboard.press("Control+Enter");
  await expect(cells.nth(2).locator("[data-state=error]")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".proposal.card")).toBeVisible();
  await page.waitForTimeout(500);
}

for (const theme of ["light", "dark"] as const) {
  test(`axe: every panel in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await setup(page, `a11y-${theme}.py`);
    // Night shift: dark is the default; pick the theme under test explicitly.
    await page.getByTestId(`theme-${theme}`).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await pinFiles(page);
    const out: string[] = [];
    out.push(...await scan(page, "main"));
    for (const tab of ["context", "usage", "runlog"]) {
      await page.getByTestId(`tab-${tab}`).click();
      await page.waitForTimeout(400);
      out.push(...await scan(page, `tab ${tab}`));
    }
    await page.getByTestId("scratch-tab").click();
    out.push(...await scan(page, "scratch"));
    await page.getByRole("tab", { name: /Files/ }).first().click();
    // The rail's other flyouts (Activity, Run log, Usage) and the bottom Files tab.
    for (const v of ["activity", "runlog", "usage"]) {
      await page.getByTestId(`rail-${v}`).click();
      await page.waitForTimeout(300);
      out.push(...await scan(page, `flyout ${v}`));
    }
    await page.getByTestId("rail-files").click();
    await page.getByTestId("tab-files").click();
    await page.waitForTimeout(300);
    out.push(...await scan(page, "tab files"));
    await page.getByTestId("tab-runlog").click();
    await page.getByTestId("open-settings").click();
    out.push(...await scan(page, "settings"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    out.push(...await scan(page, "palette"));
    await page.keyboard.press("Escape");
    await page.locator(".gh-meta").first().click();
    await expect(page.getByTestId("profile-drawer")).toBeVisible();
    out.push(...await scan(page, "profile drawer"));
    await page.keyboard.press("Escape");
    await page.locator("[data-testid=file-row] .file-name").first().click();
    await expect(page.getByTestId("file-preview")).toBeVisible();
    out.push(...await scan(page, "file drawer"));
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(SHOTS, `a11y-${theme}.png`) });
    expect(out, out.join("\n")).toEqual([]);
  });
}

// Spec 15: section headers (one collapsed), the empty-notebook template strip, the template picker, the Outline
// flyout, and a plan's card and ghost with the selection checkboxes, before and after the one accept.
for (const theme of ["light", "dark"] as const) {
  test(`axe: sections and plans in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto(server.url);
    await page.getByTestId(`theme-${theme}`).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByTestId("new-notebook").click();
    await page.getByTestId("new-notebook-input").fill(`sections-${theme}.py`);
    await page.keyboard.press("Enter");
    const out: string[] = [];
    const strip = page.getByTestId("template-strip");
    await expect(strip).toBeVisible();
    out.push(...await scan(page, "template strip"));
    await strip.getByTestId("template").first().click();
    await expect(page.getByTestId("section-header").first()).toBeVisible();
    await page.getByTestId("add-section").click();
    const picker = page.getByTestId("template-picker");
    await expect(picker).toBeVisible();
    out.push(...await scan(page, "template picker"));
    await picker.getByTestId("template").nth(1).click();
    await expect(page.getByTestId("section-header")).toHaveCount(2);
    await page.getByTestId("section-header").first().getByTestId("section-toggle").click();
    await expect(page.getByTestId("section-count").first()).toBeVisible();
    out.push(...await scan(page, "section headers"));
    await page.getByTestId("rail-outline").click();
    await expect(page.getByTestId("outline")).toBeVisible();
    out.push(...await scan(page, "outline flyout"));
    await page.keyboard.press("Escape");
    await page.getByTestId("composer").fill("Make a plan: load, explore and summarise, step by step");
    await page.keyboard.press("Enter");
    const card = page.getByTestId("plan-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.locator(".plan-sec-toggle").first().click();
    await card.getByTestId("plan-section-check").last().uncheck();
    await page.waitForTimeout(300);
    out.push(...await scan(page, "plan card and ghost"));
    await page.screenshot({ path: join(SHOTS, `a11y-plan-${theme}.png`) });
    await card.getByTestId("plan-accept-all").click();
    await expect(card.getByTestId("plan-status")).toHaveText(/sections accepted/, { timeout: 20_000 });
    out.push(...await scan(page, "plan accepted"));
    expect(out, out.join("\n")).toEqual([]);
  });
}
