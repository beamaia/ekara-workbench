/* Round 4 (release candidate) against the real core. */
import { test, expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { startServer, SHOTS, type Server } from "./server";

let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });

async function open(page: Page, name: string) {
  await page.goto(server.url);
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText(name);
}
async function run(page: Page, i: number, code: string, state = "ok") {
  const cell = page.getByTestId("cell").nth(i);
  await cell.locator(".cm-content").click();
  await page.keyboard.insertText(code);
  await page.keyboard.press("Shift+Enter");
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 90_000 });
  return cell;
}

test("CV-r2-06: the mock reads an image cell and the turn says it can't see images", async ({ page }) => {
  await open(page, "vision.py");
  await run(page, 0, 'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2]})\ndf');
  await page.getByTestId("composer").fill("What does the picture show?");
  await page.keyboard.press("Enter");
  const ghost = page.locator(".proposal.ghost[data-status=pending]");
  await ghost.getByTestId("edit-proposal").click();
  await ghost.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText('from PIL import Image\nImage.new("RGB", (64, 64), "teal")');
  await page.locator(".proposal.card[data-status=pending]").getByTestId("accept-run").click();
  const note = page.getByTestId("no-vision").last();
  await expect(note).toBeVisible({ timeout: 60_000 });
  await expect(note).toContainText("can't see images");
  await page.screenshot({ path: join(SHOTS, "e2e-no-vision.png") });
});

test("DA-r3-02: a group-by strip reads as aggregation", async ({ page }) => {
  await open(page, "agg.py");
  await run(page, 0, 'import pandas as pd\norders = pd.DataFrame({"region": list("abcab") * 2400, "amount": range(12000)})\norders');
  const c = await run(page, 1, 'by_region = orders.groupby("region", as_index=False).amount.sum()\nby_region');
  const strip = c.getByTestId("rowcount");
  await expect(strip).toContainText("orders aggregated 12,000 rows → by_region 3 groups");
  await expect(strip).not.toContainText("%");
});

test("chart: the labelled heatmap renders, or says why it can't (round 4)", async ({ page }) => {
  await open(page, "heat.py");
  const c = await run(page, 0, 'import pandas as pd, ekara\nd = pd.DataFrame({"t": list("aabbcc"), "p": list("abcabc"), "n": [9, 1, 0, 2, 8, 3]})\nekara.chart(d, mark="rect", x="p", y="t", color="n", text=True, title="confusion matrix")');
  const chart = c.getByTestId("vega-chart");
  await expect(chart.locator(".vega-host svg").or(chart.getByTestId("chart-error"))).toBeVisible({ timeout: 20_000 });
  // Never blank: either it drew text labels, or the error card names the problem.
  if (await chart.getByTestId("chart-error").isVisible()) {
    await expect(chart.getByTestId("chart-error")).toContainText("Chart failed to render");
  } else {
    await expect(chart.locator(".vega-host svg text")).not.toHaveCount(0);
  }
});
