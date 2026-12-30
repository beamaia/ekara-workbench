/* Round 6 (pre-tag) against the real core: notebook.import, the files overlay, small selects, per-column
   number grouping, exact quartiles and Cell In[n] in tracebacks. */
import { test, expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });

async function open(page: Page, name: string) {
  await page.goto(server.url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText(name);
  await pinFiles(page); // Night shift: the files panel is a rail flyout
}
async function run(page: Page, i: number, code: string, state = "ok") {
  const cell = page.getByTestId("cell").nth(i);
  await cell.locator(".cm-content").click();
  await page.keyboard.insertText(code);
  await page.keyboard.press("Shift+Enter");
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 90_000 });
  return cell;
}

const NB = `import json
nb = {"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [
  {"cell_type": "markdown", "metadata": {}, "source": ["# Imported"]},
  {"cell_type": "code", "metadata": {}, "execution_count": 1, "source": ["x = 40 + 2\\n", "x"],
   "outputs": [{"output_type": "execute_result", "execution_count": 1, "metadata": {}, "data": {"text/plain": ["42"]}}]}]}
open("legacy.ipynb", "w").write(json.dumps(nb))
print("wrote")`;

test("DES-r1-19: import a .ipynb, then re-import asks before overwriting", async ({ page }) => {
  await open(page, "maker.py");
  await run(page, 0, NB);
  await page.getByTestId("import-notebook").click();
  await page.getByTestId("import-path").fill("legacy");
  await expect(page.getByTestId("import-submit")).toBeDisabled();
  await page.getByTestId("import-path").fill("legacy.ipynb");
  await expect(page.getByTestId("import-dst")).toHaveAttribute("placeholder", "legacy.py");
  await page.screenshot({ path: join(SHOTS, "e2e-r6-import-dialog.png") });
  await page.getByTestId("import-submit").click();
  await expect(page.getByTestId("notebook-path")).toHaveText("legacy.py");
  await expect(page.getByTestId("cell").nth(1)).toContainText("x = 40 + 2");
  await expect(page.getByTestId("cell").nth(1).getByTestId("cell-outputs")).toContainText("42");

  await page.getByTestId("import-notebook").click();
  await page.getByTestId("import-path").fill("legacy.ipynb");
  await page.getByTestId("import-submit").click();
  const ow = page.getByTestId("import-overwrite");
  await expect(ow).toBeVisible();
  await expect(page.locator(".dialog")).toContainText("legacy.py already exists");
  await page.screenshot({ path: join(SHOTS, "e2e-r6-import-overwrite.png") });
  await ow.click();
  await expect(page.locator(".dialog")).toHaveCount(0);
  await expect(page.getByTestId("notebook-path")).toHaveText("legacy.py");
});

test("DES-r2-02/03/01: the files overlay is wide enough, Escape closes it; small selects keep room for the chevron", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(server.url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const toggle = page.getByRole("button", { name: "Toggle files column" });
  await toggle.click();
  const panel = page.getByRole("dialog", { name: "Notebooks and files" });
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(290);
  const sel = panel.locator("select.select.sm").first();
  const pad = await sel.evaluate((e) => parseFloat(getComputedStyle(e).paddingRight));
  expect(pad).toBeGreaterThanOrEqual(24);
  await page.screenshot({ path: join(SHOTS, "e2e-r6-overlay-1024.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator(".col-left")).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test("DES-r2-04/05 and exact quartiles: one grouping per column, cell refs in tracebacks", async ({ page }) => {
  await open(page, "fmt.py");
  const g = await run(page, 0, 'import pandas as pd\nimport numpy as np\ndf = pd.DataFrame({"order_id": np.arange(100001, 100201), "amount": np.linspace(5, 20000, 200)})\ndf.describe()');
  const col = (name: string) => g.locator(".grid-row").evaluateAll((rows, n) => rows.map((r) => (r.querySelectorAll(".gc")[n] as HTMLElement | undefined)?.innerText ?? ""), name === "order_id" ? 1 : 2);
  const ids = await col("order_id");
  expect(ids.filter((t) => /\d{5}/.test(t.replace(/,/g, "")) && !t.includes(","))).toEqual([]);
  expect(ids.filter((t) => t.includes(",")).length).toBeGreaterThanOrEqual(5); // min, 25%, 50%, 75%, max all grouped

  const d = await run(page, 1, 'big = pd.DataFrame({"v": np.arange(1, 101)})\nbig');
  await d.locator(".gh").filter({ hasText: "v" }).locator(".gh-meta").click();
  const drawer = page.getByTestId("profile-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".stat-l", { hasText: /^Median$/ })).toBeVisible({ timeout: 10_000 });
  await expect(drawer).not.toContainText("≈");
  await expect(drawer.locator(".stat", { hasText: "Median" }).locator(".stat-v")).toHaveText("50.5");
  await page.keyboard.press("Escape");

  const err = await run(page, 2, 'undefined_name + 1', "error");
  await err.getByRole("button", { name: /Traceback/ }).click();
  await expect(err.locator(".tb .path-tag").filter({ hasText: /^cell c[0-9a-z]+ \(#3\), line 1$/ })).toHaveCount(1);
  await expect(err.locator(".tb")).not.toContainText("In[");
});
