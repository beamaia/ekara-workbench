/* Sections and agent plans (spec 15: NB-13, NB-14, AG-09) against the real core (contract v0.7). */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.describe.configure({ mode: "serial" });
const NB = "study.py";
const SRC = `# %% [markdown]
# # Study
#
# Orders, three ways.

# %%
import pandas as pd
df = pd.DataFrame({"x": [1, 2, 3], "y": [2.0, 4.0, 6.0]})
df

# %% [markdown]
# ## Part A

# %%
a = int(df.x.sum())
a

# %% [markdown]
# ## Part B

# %%
b = len(df)
b
`;
test.beforeAll(async () => {
  server = await startServer();
  writeFileSync(join(server.project, NB), SRC);
});
test.afterAll(async () => { await server?.stop(); });

const headers = (page: Page) => page.getByTestId("section-header");
const header = (page: Page, title: string) => page.locator(".cell.section-head").filter({ has: page.locator(".section-title", { hasText: new RegExp(`^${title}$`) }) });
const fileText = () => readFileSync(join(server.project, NB), "utf8");

async function openStudy(page: Page) {
  await page.goto(server.url);
  await pinFiles(page);
  await page.getByTestId("notebook-item").filter({ hasText: NB }).click();
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
  await expect(header(page, "Study")).toBeVisible();
}

test("NB-13: headings render as section headers; Run section runs only that block", async ({ page }) => {
  await openStudy(page);
  await expect(headers(page)).toHaveCount(3);
  await expect(header(page, "Study").getByTestId("section-summary")).toContainText("3 not run");
  await header(page, "Study").getByTestId("section-run").click(); // the # section holds every code cell
  await expect(header(page, "Study").getByTestId("section-summary")).toContainText("3 ok", { timeout: 60_000 });
  await expect(header(page, "Part A").getByTestId("section-summary")).toHaveText(/1 ok/);
  // Shift+Enter on a header runs that section again.
  await header(page, "Part B").locator(".section-bar").click({ position: { x: 300, y: 12 } });
  await page.keyboard.press("Shift+Enter");
  await expect(header(page, "Part B").getByTestId("section-summary")).toHaveText(/1 ok/, { timeout: 30_000 });
  await page.screenshot({ path: join(SHOTS, "e2e-sections.png") });
});

test("NB-13: collapse is kept across reload; [ and ] collapse and expand", async ({ page }) => {
  await openStudy(page);
  const a = header(page, "Part A");
  await a.getByTestId("section-toggle").click();
  await expect(a.getByTestId("section-count")).toHaveText("1 cell hidden");
  await expect(page.getByTestId("cell")).toHaveCount(5);
  await page.reload();
  await expect(header(page, "Part A").getByTestId("section-count")).toHaveText("1 cell hidden");
  await expect(page.getByTestId("cell")).toHaveCount(5);
  await header(page, "Part A").locator(".section-bar").click({ position: { x: 300, y: 12 } });
  await page.keyboard.press("]");
  await expect(page.getByTestId("cell")).toHaveCount(6);
  await page.keyboard.press("[");
  await expect(page.getByTestId("cell")).toHaveCount(5);
  await page.keyboard.press("]");
});

test("NB-13: move a section as a block, then delete it and Undo", async ({ page }) => {
  await openStudy(page);
  await header(page, "Part B").getByTestId("section-menu").click();
  await page.getByRole("menuitem", { name: "Move section up" }).click();
  await expect(page.locator(".section-title")).toHaveText(["Study", "Part B", "Part A"]);
  await expect.poll(() => fileText().indexOf("## Part B") < fileText().indexOf("## Part A")).toBe(true);
  const before = await page.getByTestId("cell").count();
  await header(page, "Part A").getByTestId("section-menu").click();
  await page.getByRole("menuitem", { name: /Delete section/ }).click();
  await expect(page.locator(".section-title")).toHaveText(["Study", "Part B"]);
  await expect(page.getByTestId("cell")).toHaveCount(before - 2);
  const toast = page.locator(".toast", { hasText: "Section deleted" });
  await toast.getByTestId("toast-action").click();
  await expect(page.locator(".section-title")).toHaveText(["Study", "Part B", "Part A"]);
  await expect(page.getByTestId("cell")).toHaveCount(before);
  await expect.poll(() => fileText().includes("a = int(df.x.sum())")).toBe(true);
});

test("NB-14: a template inserts a whole section at once; the Outline flyout lists and jumps", async ({ page }) => {
  await openStudy(page);
  await page.getByTestId("add-section").click();
  const picker = page.getByTestId("template-picker");
  await expect(picker.getByTestId("template")).toHaveCount(6);
  await page.screenshot({ path: join(SHOTS, "e2e-template-picker.png") });
  await picker.getByTestId("template").filter({ hasText: "Explore" }).click();
  await expect(headers(page)).toHaveCount(4);
  await page.getByTestId("rail-outline").click();
  const items = page.getByTestId("outline-item");
  await expect(items).toHaveCount(4);
  await page.screenshot({ path: join(SHOTS, "e2e-outline.png") });
  await items.filter({ hasText: "Part B" }).click();
  await expect(header(page, "Part B")).toHaveClass(/selected/);
});

test("AG-09: a plan card; leave out a section, edit a cell, then one Accept & run (a plan is accepted once)", async ({ page }) => {
  await openStudy(page);
  await header(page, "Study").getByTestId("section-run").click();
  await expect(header(page, "Study").getByTestId("section-summary")).toContainText("ok", { timeout: 60_000 });
  const explores = await header(page, "Explore").count(); // test 4 added an "Explore" template section
  await page.getByTestId("composer").fill("Make a plan to explore df step by step");
  await page.keyboard.press("Enter");
  const card = page.getByTestId("plan-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId("plan-section")).toHaveCount(3);
  await expect(card.getByTestId("plan-status")).toHaveText("not accepted yet");
  await expect(card.getByTestId("plan-accept-run")).toHaveText(/Accept all & run/);
  const ghost = page.getByTestId("plan-ghost");
  await expect(ghost).toBeVisible();
  await expect(ghost.getByTestId("plan-section-check")).toHaveCount(3);
  await page.screenshot({ path: join(SHOTS, "e2e-plan.png") });
  // Leave out "Summarise" in the ghost; the card shares the selection.
  await ghost.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-section-check").uncheck();
  await expect(card.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-section-check")).not.toBeChecked();
  await expect(card.getByTestId("plan-status")).toHaveText("2 of 3 sections selected");
  await expect(card.getByTestId("plan-accept-run")).toHaveText(/Accept 2 of 3 & run/);
  // Edit the Explore cell before accepting.
  const explore = card.getByTestId("plan-section").filter({ hasText: "Explore" });
  await explore.locator(".plan-sec-toggle").click();
  await explore.getByTestId("plan-edit-cell").click();
  await explore.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("df.describe().T");
  await page.keyboard.press("Escape");
  await expect(explore.locator(".plan-sec-count")).toContainText("edited");
  await card.getByTestId("plan-accept-run").click();
  await expect(card.getByTestId("plan-status")).toHaveText("2 of 3 sections accepted", { timeout: 20_000 });
  await expect(card.getByTestId("plan-section-check")).toHaveCount(0);
  await expect(card.getByTestId("plan-accept-run")).toHaveCount(0);
  await expect(card.getByTestId("plan-section").filter({ hasText: "Summarise" })).toContainText("skipped");
  await expect(ghost).toHaveCount(0);
  await expect(header(page, "Load and check")).toBeVisible();
  await expect(header(page, "Explore")).toHaveCount(explores + 1);
  await expect(header(page, "Summarise")).toHaveCount(0);
  await expect.poll(() => fileText().includes("df.describe().T")).toBe(true);
  await expect(header(page, "Explore").last().getByTestId("section-summary")).toContainText("1 ok", { timeout: 60_000 });
  await page.screenshot({ path: join(SHOTS, "e2e-plan-accepted.png") });
});
