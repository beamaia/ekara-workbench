/* Round 2 QA majors against the real core (see docs/v1/round2-triage.md). */
import { test, expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });

async function open(page: Page, name: string) {
  await page.goto(server.url);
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
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 60_000 });
  return cell;
}

test("grid sorts the full frame (MLE-r1-01, DA-r1-04)", async ({ page }) => {
  await open(page, "grid.py");
  const cell = await run(page, 0, 'import numpy as np, pandas as pd\ndf = pd.DataFrame({"v": np.arange(200000) % 99991})\ndf');
  await expect(cell.getByTestId("table-grid")).toContainText("200,000 rows");
  const v = cell.locator(".gh-name", { hasText: "v" });
  await v.click();
  await v.click(); // descending
  await expect(cell.getByTestId("grid-badge")).toContainText("sorted over 200,000 rows");
  await expect(cell.locator(".grid-row").first().locator(".gc.numc")).toHaveText("99,990");
});

test("images: gallery, lightbox, stored large image (CV-r1-01/02/03)", async ({ page }) => {
  await open(page, "img.py");
  const g = await run(page, 0, 'from PIL import Image\nimport numpy as np\nrng = np.random.default_rng(1)\nfor i in range(20):\n    display(Image.fromarray((rng.random((32, 32, 3)) * 255).astype("uint8")))');
  await expect(g.getByTestId("image-gallery")).toContainText("20 images");
  await expect(g.getByTestId("gallery-toggle")).toHaveText("Show all 20");
  await g.locator(".thumb").nth(2).click();
  const lb = page.getByTestId("lightbox");
  await expect(lb).toContainText("3 of 20");
  await page.keyboard.press("ArrowRight");
  await expect(lb).toContainText("4 of 20");
  await lb.getByRole("button", { name: "1:1" }).click();
  await expect(lb.locator(".zoom-pct")).toHaveText("100%");
  await page.keyboard.press("Escape");
  await expect(lb).toBeHidden();
  const big = await run(page, 1, 'display(Image.fromarray((rng.random((1024, 1024, 3)) * 255).astype("uint8")))\nprint("after the big image")');
  await expect(big.getByTestId("image-output")).toBeVisible();
  await expect(big.locator(".img-ref-meta")).toContainText("stored as a file");
  await expect(big.getByTestId("cell-outputs")).toContainText("after the big image");
  const loaded = await big.locator("[data-testid=image-output] img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth);
  expect(loaded).toBe(1024);
});

test("files: one row per file, grouped, multi-delete (CV-r1-04)", async ({ page }) => {
  await open(page, "files.py");
  await run(page, 0, 'import os, json\nos.makedirs("ckpt", exist_ok=True)\nfor e in range(12):\n    open(f"ckpt/e{e:02d}.bin", "wb").write(b"x" * 100)\n    json.dump({"e": e}, open("ckpt/metrics.json", "w"))');
  await page.getByTestId("files-group").selectOption("folder");
  const group = page.getByTestId("file-group").filter({ hasText: "ckpt/" });
  await expect(group.getByTestId("group-count")).toContainText("13 files", { timeout: 20_000 });
  await group.locator(".file-group-head .file-check").check();
  await expect(page.getByTestId("selection-bar")).toContainText("13 selected");
  await page.getByTestId("delete-selected").click();
  await page.getByTestId("confirm-delete").click();
  await group.locator(".fg-more").click(); // large groups show 5 rows, then "Show N more"
  await expect(group.locator(".file-row.op-delete")).toHaveCount(13, { timeout: 30_000 });
});

test("interrupt, kernel death, uses before definition, SQL name (MLE-r1-03/04, DA-r1-03/06)", async ({ page }) => {
  await open(page, "life.py");
  await run(page, 0, "print(later)", "error");
  await run(page, 1, "later = 41 + 1");
  await expect(page.getByTestId("cell").first().getByTestId("cell-warning")).toContainText("defined below");
  // SQL result name
  const sql = page.getByTestId("cell").nth(2);
  await sql.locator(".cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await sql.getByTestId("sql-name").fill("answer");
  await sql.getByTestId("sql-name").press("Enter");
  await sql.locator(".cm-content").click();
  await page.keyboard.insertText("SELECT 42 AS x");
  await page.keyboard.press("Shift+Enter");
  await expect(sql.getByTestId("table-grid")).toContainText("answer");
  // interrupt
  const long = page.getByTestId("cell").nth(3);
  await long.locator(".cm-content").click();
  await page.keyboard.insertText('import time\nfor i in range(200):\n    print(i)\n    time.sleep(0.1)');
  await page.keyboard.press("Control+Enter");
  await expect(long.locator("[data-state=running]")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(800);
  await page.getByTestId("interrupt").click();
  await expect(long.locator("[data-state=interrupted]")).toBeVisible({ timeout: 30_000 });
  await expect(long.getByTestId("interrupted")).toBeVisible();
  // kernel death
  await long.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText('print("about to die", flush=True)\nimport os\nos._exit(1)');
  await page.keyboard.press("Control+Enter");
  await expect(long.getByTestId("kernel-died")).toBeVisible({ timeout: 30_000 });
  await expect(long.locator("[data-state=dead]")).toBeVisible();
  // Pre-crash output survival is the core's job and races with the exit; reported as a backend ask.
  // One standing signal: the kernel status (DES-r1-12).
  await expect(page.getByTestId("kernel-status")).toContainText(/died|variables lost/);
  await page.screenshot({ path: join(SHOTS, "e2e-kernel-died.png") });
});
