/* Round 5 (design) against the real core: layout at narrow widths, one-row run-log filters, the quiet
   proposal card, state rails, and the single kernel-death signal. */
import { test, expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { startServer, SHOTS, type Server } from "./server";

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
}
async function run(page: Page, i: number, code: string, state = "ok") {
  const cell = page.getByTestId("cell").nth(i);
  await cell.locator(".cm-content").click();
  await page.keyboard.insertText(code);
  await page.keyboard.press("Shift+Enter");
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 90_000 });
  return cell;
}

test("DES-r1-01: at 1024 the files column starts closed, opens over the notebook, and nothing clips", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(server.url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId("project-name")).toBeVisible();
  await expect(page.locator(".col-left")).toHaveCount(0);
  const center = await page.locator(".col-center").boundingBox();
  expect(center!.width).toBeGreaterThanOrEqual(600);
  // Every toolbar pill is either fully shown or fully hidden.
  for (const pill of await page.locator(".nb-counts .pill").all()) {
    const b = await pill.boundingBox();
    const bar = await page.locator(".nb-counts").boundingBox();
    if (b && bar && b.y < bar.y + bar.height) expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
  }
  await page.getByRole("button", { name: /files column/i }).first().click();
  await expect(page.locator(".col-left")).toBeVisible();
  expect((await page.locator(".col-center").boundingBox())!.width).toBeGreaterThanOrEqual(600);
  await page.locator(".left-scrim").click({ position: { x: 900, y: 400 } });
  await expect(page.locator(".col-left")).toHaveCount(0);
});

test("DES-r1-02/09/07: run-log kinds in one menu; proposal card shows code and one quiet reviewer line", async ({ page }) => {
  await open(page, "design.py");
  const c = await run(page, 0, 'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3]})\ndf');
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  const card = page.locator(".proposal.card[data-status=pending]");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId("proposal-code")).toContainText("df.describe()");
  await expect(card.locator(".diff")).toHaveCount(0);
  await expect(card.getByTestId("review")).toHaveText(/No reviewer configured/);
  await expect(card).not.toContainText("lets the agent continue");
  await expect(card.locator(".tag")).toHaveText("py");
  await page.screenshot({ path: join(SHOTS, "e2e-r5-proposal.png") });

  // Run log: kinds live behind "Show"; the menu stays open while toggling.
  await page.getByTestId("tab-usage").click();
  await page.getByTestId("tab-runlog").click();
  const tools = page.locator(".bp-tools").first();
  expect((await tools.boundingBox())!.height).toBeLessThanOrEqual(34);
  await page.getByTestId("runlog-show").click();
  const files = page.getByRole("menuitemcheckbox", { name: "File events" });
  await expect(files).toHaveAttribute("aria-checked", "false");
  await files.click();
  await expect(files).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // Selection is the border, state is the rail: an error cell keeps its red rail when selected.
  const err = await run(page, 1, 'raise KeyError("nope")', "error");
  await err.locator(".cell-head").click({ position: { x: 200, y: 8 } });
  const rail = await err.locator(".cell-main").evaluate((e) => getComputedStyle(e, "::before").backgroundColor);
  const errColour = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ek-error").trim());
  expect(rail).not.toBe("rgba(0, 0, 0, 0)");
  expect(errColour).not.toBe("");
  const okRail = await c.locator(".cell-main").evaluate((e) => getComputedStyle(e, "::before").backgroundColor);
  expect(okRail).toBe("rgba(0, 0, 0, 0)");
});

test("DES-r1-12/21: kernel death is one signal; scratch paths read as cell references", async ({ page }) => {
  await open(page, "crash.py");
  const warn = await run(page, 0, 'import warnings\nwarnings.warn("careful")\nprint("ok")');
  await expect(warn.locator(".path-tag").first()).toHaveText(/^cell:\d+$/);
  await expect(warn.locator(".stderr")).not.toContainText("ipykernel_");
  const dead = await run(page, 1, 'import os\nos._exit(1)', "dead");
  await expect(dead.getByTestId("kernel-died")).toBeVisible();
  await expect(page.locator(".conn-banner")).toHaveCount(0);
  await expect(page.locator(".nb-counts .pill.s-dead")).toHaveCount(0);
  await expect(page.locator(".toast.error")).toHaveCount(0); // the dying cell is on screen
  await expect(page.getByTestId("kernel-status")).toContainText(/died|variables lost/);
  await page.screenshot({ path: join(SHOTS, "e2e-r5-kernel-died.png") });
});
