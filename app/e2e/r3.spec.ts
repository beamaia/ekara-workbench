/* Round 3 (docs/v1/round3-triage.md) against the real core. */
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
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 90_000 });
  return cell;
}

test("T8: an edit on the notebook card is what Accept & run on the chat card runs (MLE-r2-03)", async ({ page }) => {
  await open(page, "t8.py");
  await run(page, 0, 'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3]})\ndf');
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  const ghost = page.locator(".proposal.ghost[data-status=pending]");
  const card = page.locator(".proposal.card[data-status=pending]");
  await expect(ghost).toBeVisible();
  await ghost.getByTestId("edit-proposal").click();
  const editor = ghost.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText('print("edited", int(df.x.sum()))');
  // The chat card shows the same draft and offers the edited accept.
  await expect(card.getByTestId("accept-run")).toHaveText(/Accept edited & run/);
  await expect(card.locator(".cm-content")).toContainText('print("edited"');
  await card.getByTestId("accept-run").click();
  const accepted = page.locator(".proposal.card[data-status=accepted]");
  await expect(accepted).toContainText("Accepted with your edits");
  await accepted.getByTestId("compare-edits").click();
  await expect(accepted.locator(".diff")).toContainText("df.describe()");
  const newCell = page.getByTestId("cell").filter({ hasText: 'print("edited"' });
  await expect(newCell.getByTestId("cell-outputs")).toContainText("edited 6", { timeout: 60_000 });
  await page.screenshot({ path: join(SHOTS, "e2e-t8-edited-accepted.png") });
});

test("T9: the run log shows each tool call once, also after reload and Run all (DA-r2-02)", async ({ page }) => {
  await open(page, "t9.py");
  await run(page, 0, 'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3]})\ndf');
  // The run log is project-wide and other tests share this core, so count relative to what's there.
  const toolRows = () => page.getByTestId("log-tool").filter({ hasText: "cell_read_output" });
  // Clicking the active tab collapses the panel, so go via another tab.
  const showLog = async () => { await page.getByTestId("tab-usage").click(); await page.getByTestId("tab-runlog").click(); };
  await showLog();
  const before = await toolRows().count();
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  await page.locator(".proposal.card[data-status=pending]").getByTestId("accept-run").click();
  await expect(page.locator(".ek-cite").last()).toBeVisible({ timeout: 60_000 });
  await expect(toolRows()).toHaveCount(before + 1);
  await page.reload();
  await showLog();
  await expect(page.getByTestId("log-tool").first()).toBeVisible();
  await expect(toolRows()).toHaveCount(before + 1);
  await page.getByTestId("run-all").click();
  await page.waitForTimeout(4000);
  await expect(toolRows()).toHaveCount(before + 1);
  const times = await page.locator(".tl-item .tl-time").allInnerTexts();
  expect([...times].sort().reverse()).toEqual(times);
  await page.screenshot({ path: join(SHOTS, "e2e-t9-runlog.png") });
});

test("T2: 200 images all kept; truncated text shows 'ok · truncated' (CV-r2-01)", async ({ page }) => {
  await open(page, "t2.py");
  const g = await run(page, 0, 'from PIL import Image\nimport numpy as np\nrng = np.random.default_rng(2)\nfor i in range(200):\n    display(Image.fromarray((rng.random((256, 256, 3)) * 255).astype("uint8")))\nprint("all shown")');
  await expect(g.getByTestId("image-gallery")).toContainText("200 images");
  await expect(g.getByTestId("cell-outputs")).toContainText("all shown");
  await expect(g.getByTestId("truncated-banner")).toHaveCount(0);
  await g.getByTestId("gallery-toggle").click();
  await expect(g.locator(".thumb")).toHaveCount(200);
  await page.screenshot({ path: join(SHOTS, "e2e-t2-gallery200.png") });
  const t = await run(page, 1, 'for i in range(60000):\n    print("line", i, "x" * 20)');
  await expect(t.getByTestId("truncated-badge")).toBeVisible();
  await expect(t.getByTestId("truncated-banner")).toBeVisible();
});

test("T3: sorted rows keep the DataFrame index (MLE-r2-01)", async ({ page }) => {
  await open(page, "t3.py");
  const cell = await run(page, 0, 'import numpy as np, pandas as pd\ndf = pd.DataFrame({"v": (np.arange(200000) * 7919) % 200003})\ndf');
  const v = cell.locator(".gh-name", { hasText: "v" });
  await v.click();
  await v.click();
  await expect(cell.getByTestId("grid-badge")).toContainText("sorted over 200,000 rows");
  // max of (i * 7919) % 200003 over i < 200000; its index is not 0.
  const first = cell.locator(".grid-row").first();
  await expect(first.locator(".gc.idx")).not.toHaveText("0");
  await expect(first.locator(".gc.idx")).not.toHaveClass(/positional/);
  const label = await first.locator(".gc.idx").innerText();
  const value = Number((await first.locator(".gc.numc").last().innerText()).replace(/,/g, ""));
  expect((Number(label) * 7919) % 200003).toBe(value);
  await page.screenshot({ path: join(SHOTS, "e2e-t3-sorted-index.png") });
});

test("T10: restart offers to clean up scratch files (FS-06)", async ({ page }) => {
  await open(page, "t10.py");
  await run(page, 0, 'import tempfile\np = tempfile.mktemp(suffix=".txt")\nopen(p, "w").write("tmp")\nprint(p)');
  await page.getByTestId("restart").click();
  const box = page.getByTestId("scratch-cleanup");
  await expect(box).toBeVisible();
  await box.getByTestId("scratch-trash").click();
  await page.getByTestId("confirm-restart").click();
  await expect(page.locator(".toast")).toContainText(/to \.ekara\/trash|restarted/);
});

test("T7: preview offers Open in new tab and Download through /raw (MLE-r1-05)", async ({ page }) => {
  await open(page, "t7.py");
  await run(page, 0, 'open("notes.txt", "w").write("hello raw")');
  const row = page.locator('[data-testid=file-row][data-path="notes.txt"]').first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.locator(".file-name").click();
  const drawer = page.getByTestId("file-preview");
  await expect(drawer).toContainText("hello raw");
  const href = await page.getByTestId("open-raw").getAttribute("href");
  expect(href).toMatch(/^\/raw\/notes\.txt\?token=/);
  const res = await page.request.get(new URL(href!, server.url).toString());
  expect(res.status()).toBe(200);
  expect(await res.text()).toBe("hello raw");
  expect(await page.getByTestId("download-raw").getAttribute("download")).toBe("notes.txt");
  // Without the token the core refuses.
  expect((await page.request.get(new URL("/raw/notes.txt", server.url).toString())).status()).toBeGreaterThanOrEqual(400);
});
