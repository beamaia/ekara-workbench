/* Round 7 (release blockers) against the real core.
   CV-rc-01: no overlay lets a click or a key reach the notebook behind it; deleting a cell can be undone.
   MLE-rc-01: an .ipynb opens read-only (core v0.6) and its bytes never change. */
import { test, expect, type Page, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.beforeAll(async () => { server = await startServer(); });
test.afterAll(async () => { await server?.stop(); });
test.describe.configure({ mode: "serial" });

const NB = "ov.py";
const bytes = (name: string) => readFileSync(join(server.project, name));
const cells = (page: Page) => page.getByTestId("cell");

async function run(page: Page, i: number, code: string, state = "ok") {
  const cell = cells(page).nth(i);
  await cell.locator(".cm-content").click();
  await page.keyboard.insertText(code);
  await page.keyboard.press("Escape");
  await cell.getByTestId("run-cell").click();
  await expect(cell.locator(`[data-state=${state}]`)).toBeVisible({ timeout: 90_000 });
  return cell;
}

async function openNb(page: Page, w = 1480, h = 920) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(server.url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  // Night shift: the files panel is a rail flyout; on a wide window pin it, as the old docked column was.
  if (w < 1180) await page.getByRole("button", { name: "Toggle files column" }).click();
  else await pinFiles(page);
  await page.getByTestId("notebook-item").filter({ hasText: NB }).click();
  if (w < 1180) await page.keyboard.press("Escape");
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
  await expect(cells(page)).toHaveCount(4);
}

/** Select a cell in command mode, so leaked keys would act on it. */
async function armCell(page: Page) {
  const c = cells(page).nth(1);
  await c.locator(".cell-head").click({ position: { x: 260, y: 8 } });
  await expect(c).toHaveClass(/selected/);
}

/** The CV-rc-01 check: click inside, press d d, a, m, then Esc; nothing behind changes and Esc closes it. */
async function probe(page: Page, overlay: Locator, clickAt?: Locator, at = { x: 12, y: 12 }) {
  const before = bytes(NB);
  await expect(overlay).toBeVisible();
  await (clickAt ?? overlay).click({ position: at, force: true });
  await expect(overlay).toBeVisible(); // the click itself must not be an action that closes it
  for (const k of ["d", "d", "a", "m"]) await page.keyboard.press(k);
  await page.keyboard.press("Escape");
  await expect(overlay).toBeHidden();
  await expect(cells(page)).toHaveCount(4);
  await page.waitForTimeout(1200); // past the autosave debounce
  expect(bytes(NB).equals(before)).toBe(true);
}

test("setup: a notebook with an image, a table and written files", async ({ page }) => {
  await page.goto(server.url);
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill(NB);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
  await run(page, 0, 'from PIL import Image\nImage.new("RGB", (240, 160), "teal")');
  await page.getByTestId("add-python").click();
  await run(page, 1, 'import pandas as pd\ndf = pd.DataFrame({"v": range(10)})\ndf');
  await page.getByTestId("add-python").click();
  await run(page, 2, 'open("note.txt", "w").write("hello")\nimport json\njson.dump({"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [{"cell_type": "code", "metadata": {}, "execution_count": None, "source": ["y = 1"], "outputs": []}]}, open("legacy.ipynb", "w"))\nopen("legacy.py", "w").write("# %%\\ny = 2\\n")\nprint("ok")');
  await page.getByTestId("add-python").click();
  await expect(cells(page)).toHaveCount(4);
  await page.waitForTimeout(1500);
});

test("CV-rc-01 lightbox: drags on the image and keys stay in the viewer", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await cells(page).nth(0).locator(".img-out").first().click();
  const lb = page.getByTestId("lightbox");
  await expect(lb).toBeVisible();
  const img = lb.locator(".zoom-surface");
  const box = (await img.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20); await page.mouse.up();
  await page.keyboard.press("1");
  await expect(lb.locator(".zoom-pct")).toHaveText("100%");
  await probe(page, lb, img);
});

test("CV-rc-01 run drawer", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await cells(page).nth(1).getByRole("button", { name: "Cell actions" }).click();
  await page.getByRole("menuitem", { name: "View last run" }).click();
  await probe(page, page.locator(".drawer"), page.getByTestId("run-drawer"));
});

test("CV-rc-01 profile drawer", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await cells(page).nth(1).locator(".gh-meta").first().click();
  await probe(page, page.locator(".drawer"), page.getByTestId("profile-drawer"));
});

test("CV-rc-01 file preview drawer", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await page.getByTestId("file-row").filter({ hasText: "note.txt" }).locator(".file-name").click();
  await probe(page, page.locator(".drawer"), page.locator(".drawer-body"));
});

test("CV-rc-01 settings dialog", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await page.getByTestId("open-settings").click();
  await probe(page, page.locator(".dialog"), page.locator(".dialog-body"));
});

test("CV-rc-01 command palette", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await page.keyboard.press("Control+k");
  await probe(page, page.locator(".palette"), page.locator(".palette-list"));
});

test("CV-rc-01 restart dialog with scratch cleanup", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await page.getByTestId("restart").click();
  await probe(page, page.locator(".dialog"), page.locator(".dialog-body"));
});

test("CV-rc-01 import overwrite confirm", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  const py = bytes("legacy.py");
  await page.getByTestId("import-notebook").click();
  await page.getByTestId("import-path").fill("legacy.ipynb");
  await page.getByTestId("import-submit").click();
  // Escape on the confirm is "Back" to the import dialog; a second Escape closes that too.
  await probe(page, page.getByTestId("import-overwrite"), page.locator(".dialog-body"));
  await expect(page.locator(".dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".dialog")).toHaveCount(0);
  expect(bytes("legacy.py").equals(py)).toBe(true); // nothing was overwritten
});

test("CV-rc-01 cell menu", async ({ page }) => {
  await openNb(page);
  await armCell(page);
  await cells(page).nth(1).getByRole("button", { name: "Cell actions" }).click();
  // Click the menu's own padding, not an item (an item runs and closes the menu, as it should).
  await probe(page, page.locator(".menu"), page.locator(".menu"), { x: 3, y: 2 });
});

test("CV-rc-01 files overlay below 1180 px", async ({ page }) => {
  await openNb(page, 1024, 768);
  await armCell(page);
  await page.getByRole("button", { name: "Toggle files column" }).click();
  await probe(page, page.getByRole("dialog", { name: "Notebooks and files" }), page.locator(".col-left .panel-head").first());
  await expect(page.getByRole("button", { name: "Toggle files column" })).toBeFocused();
});

test("CV-rc-01 delete is undoable: d d, then Undo puts the cell back", async ({ page }) => {
  await openNb(page);
  const before = bytes(NB).toString();
  const src = await cells(page).nth(1).locator(".cm-content").innerText();
  await armCell(page);
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await expect(cells(page)).toHaveCount(3);
  const toast = page.locator(".toast", { hasText: "Cell deleted" });
  await expect(toast).toBeVisible();
  await page.screenshot({ path: join(SHOTS, "e2e-r7-undo-toast.png") });
  await toast.getByTestId("toast-action").click();
  await expect(cells(page)).toHaveCount(4);
  await expect.poll(() => cells(page).nth(1).locator(".cm-content").innerText()).toBe(src);
  await page.waitForTimeout(1200);
  // Same cells in the same order; only the restored cell's id differs.
  const strip = (t: string) => t.replace(/id=[0-9a-z]+/g, "id=*");
  expect(strip(bytes(NB).toString())).toBe(strip(before));
});

test("MLE-rc-01: an .ipynb opens read-only and its bytes never change; Import as .py opens the copy", async ({ page }) => {
  await page.goto(server.url);
  await pinFiles(page);
  const item = page.getByTestId("notebook-item").filter({ hasText: "legacy.ipynb" });
  await expect(item.locator(".tag", { hasText: "ipynb" })).toBeVisible();
  const before = bytes("legacy.ipynb");
  await item.click();
  await expect(page.getByTestId("notebook-path")).toHaveText("legacy.ipynb");
  await expect(page.getByTestId("readonly-banner")).toContainText("Jupyter notebook, read-only in Ekara");
  const c = cells(page).first();
  await expect(c.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await c.locator(".cm-content").click();
  await page.keyboard.type("zzz");
  await page.keyboard.press("Escape");
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await expect(page.locator(".toast", { hasText: "read-only in Ekara" }).first()).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(cells(page)).toHaveCount(1);
  await expect(page.getByTestId("add-python")).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Delete cell" })).toHaveCount(0);
  // Running stays allowed, and still doesn't touch the file.
  await c.getByTestId("run-cell").click();
  await expect(c.locator("[data-state=ok]")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  expect(bytes("legacy.ipynb").equals(before)).toBe(true);
  await page.screenshot({ path: join(SHOTS, "e2e-r7-readonly.png") });
  // legacy.py exists, so Import as .py asks first.
  await page.getByTestId("import-as-py").click();
  await expect(page.getByTestId("import-overwrite")).toBeVisible();
  await page.getByTestId("import-overwrite").click();
  await expect(page.getByTestId("notebook-path")).toHaveText("legacy.py");
  await expect(page.getByTestId("readonly-banner")).toHaveCount(0);
});
