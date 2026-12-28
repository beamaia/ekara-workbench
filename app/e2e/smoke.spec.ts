/*
 * Smoke test against the real core: `ekara serve` on port 8766 with a fresh project.
 *   cd app && npx playwright test --trace off
 * Screenshots go to $EKARA_SHOTS (default: the session scratchpad ui/ folder).
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.EKARA_E2E_PORT ?? 8766);
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const SHOTS = process.env.EKARA_SHOTS ?? "/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui";
let server: ChildProcess | null = null;
let url = "";
let log = "";

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  const project = mkdtempSync(join(process.env.EKARA_E2E_TMP ?? tmpdir(), "ekara-e2e-"));
  server = spawn("uv", ["run", "--project", "core", "ekara", "serve", "--project", project, "--port", String(PORT), "--no-browser"], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  url = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`ekara serve did not start:\n${log}`)), 60_000);
    const onData = (b: Buffer) => {
      log += b.toString();
      const m = /\{"port": ?(\d+), ?"token": ?"([^"]+)"\}/.exec(log) ?? /(http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+)/.exec(log);
      if (!m) return;
      clearTimeout(timer);
      ok(m.length === 3 ? `http://127.0.0.1:${m[1]}/?token=${m[2]}` : m[1]);
    };
    server!.stdout!.on("data", onData);
    server!.stderr!.on("data", onData);
    server!.on("exit", (code) => fail(new Error(`ekara serve exited with ${code}:\n${log}`)));
  });
});

test.afterAll(async () => {
  if (!server) return;
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  if (server.exitCode === null) server.kill("SIGKILL");
});

async function typeInEditor(page: Page, cell: ReturnType<Page["locator"]>, text: string) {
  await cell.locator(".cm-content").click();
  await page.keyboard.insertText(text);
}

test("notebook, agent proposal, cited answer, themes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(url);
  await expect(page.getByTestId("project-name")).toBeVisible();
  // The token is moved out of the address bar into sessionStorage.
  expect(page.url()).not.toContain("token=");

  // 1. Create a notebook.
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill("smoke.py");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText("smoke.py");

  // 2. Run a cell and see the output.
  const first = page.getByTestId("cell").first();
  await typeInEditor(page, first, 'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3], "y": ["a", "b", None]})\nprint("rows", len(df))\ndf');
  await page.keyboard.press("Shift+Enter");
  await expect(first.locator("[data-state=ok]")).toBeVisible({ timeout: 60_000 });
  await expect(first.getByTestId("cell-outputs")).toContainText("rows 3");
  await expect(first.getByTestId("table-grid")).toContainText("3 rows × 2 cols");

  // Use the mock reviewer so proposals get a cross-model review badge.
  await page.getByTestId("open-settings").click();
  await page.getByLabel(/Review model/).fill("mock/ekara-mock");
  await page.getByTestId("settings-save").click();

  // 3. Ask the mock agent and accept its proposal. The pre-send estimate shows first.
  await page.getByTestId("composer").fill("What is in df?");
  await expect(page.getByTestId("estimate")).toContainText("tokens");
  await page.keyboard.press("Enter");
  const card = page.locator(".proposal.card[data-status=pending]");
  await expect(card).toBeVisible();
  await expect(card).toContainText("df.describe()");
  const review = card.getByTestId("review");
  await expect(review).toBeVisible();
  await expect(review).not.toContainText("pending", { timeout: 30_000 });
  await expect(review).toContainText(/review|reviewer/);
  await page.screenshot({ path: join(SHOTS, "smoke-review.png") });
  await card.getByTestId("accept-run").click();
  await expect(page.locator(".proposal.card[data-status=accepted]")).toBeVisible();

  // 4. The cited answer: the agent continues (automatically, or via Continue) and cites a run.
  const chip = page.locator(".ek-cite").last();
  const cont = page.getByTestId("continue");
  await expect(chip.or(cont).first()).toBeVisible({ timeout: 60_000 });
  if (await cont.isVisible()) await cont.click();
  await expect(page.locator(".ek-cite.is-valid").last()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("turn-footer").last()).toContainText("cited");
  await page.screenshot({ path: join(SHOTS, "smoke-light.png") });
  await page.locator(".ek-cite.is-valid").last().click();
  await expect(page.getByTestId("run-drawer")).toBeVisible();
  await expect(page.getByTestId("run-drawer")).toContainText("ok");
  await page.waitForTimeout(400); // let the drawer finish sliding in
  await page.screenshot({ path: join(SHOTS, "smoke-run-drawer.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("run-drawer")).toBeHidden();

  // Context inspector and usage show the turn.
  await page.getByTestId("tab-context").click();
  await expect(page.getByTestId("context-inspector")).toContainText(/tokens|System|system/);
  await page.getByTestId("tab-usage").click();
  await expect(page.getByTestId("usage-panel")).toContainText("mock/ekara-mock");

  // 5. Toggle the theme.
  await page.getByTestId("tab-runlog").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, "smoke-dark.png") });
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  expect(errors).toEqual([]);
});

test("keyboard command mode and file actions", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url);
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill("keys.py");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText("keys.py");
  const cells = page.getByTestId("cell");
  await typeInEditor(page, cells.first(), 'open("out.txt", "w").write("hello")');
  // Escape → command mode (the first Escape may only close autocomplete, as in JupyterLab);
  // B inserts below, M makes it markdown, DD deletes it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("b");
  await expect(cells).toHaveCount(2);
  await page.keyboard.press("m");
  await expect(cells.nth(1)).toHaveClass(/k-markdown/);
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await expect(cells).toHaveCount(1);
  // Shift+Enter in command mode runs the selected cell.
  await cells.first().click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+Enter");
  await expect(cells.first().locator("[data-state=ok]")).toBeVisible({ timeout: 60_000 });

  // The file the cell wrote shows up, attributed to the cell's run.
  const row = page.locator('[data-testid=file-row][data-path="out.txt"]').first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.locator(".file-name").click();
  await expect(page.getByTestId("file-preview")).toContainText("hello");
  await page.keyboard.press("Escape");

  // Move it, then delete to trash, then restore.
  await row.getByRole("button", { name: /Actions for out.txt/ }).click();
  await page.getByRole("menuitem", { name: /Move or rename/ }).click();
  await page.locator(".dialog input").fill("moved/out.txt");
  await page.locator(".dialog .btn.primary").click();
  const moved = page.locator('[data-testid=file-row][data-path="moved/out.txt"]').first();
  await expect(moved).toBeVisible();
  await moved.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: /Delete to trash/ }).click();
  await page.locator(".dialog .btn.primary").click();
  const deleted = page.locator('[data-testid=file-row][data-path="moved/out.txt"].op-delete').first();
  await expect(deleted).toBeVisible();
  await deleted.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: /Restore from trash/ }).click();
  await expect(page.locator('[data-testid=file-row][data-path="moved/out.txt"].op-restore').first()).toBeVisible();
  await page.screenshot({ path: join(SHOTS, "smoke-files.png") });

  // Command palette opens with Ctrl+K and runs a command.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("usage");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("usage-panel")).toBeVisible();
  expect(errors).toEqual([]);
});
