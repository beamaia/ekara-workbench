/* Fix round 6 (docs/v1/reports/fix-r5.md, "Fix round 6") against the real core and the mock provider. */
import { test, expect, type Page } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.describe.configure({ mode: "serial" });
const OUT = join(SHOTS, "..", "fix-r6");
const NB = "cites.py";
const SRC = `# %%
import pandas as pd
df = pd.DataFrame({"x": [10, 20, 30, 40]})
df
`;
test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  server = await startServer();
  writeFileSync(join(server.project, NB), SRC);
});
test.afterAll(async () => { await server?.stop(); });

async function openNb(page: Page) {
  await page.goto(server.url);
  await pinFiles(page);
  await page.getByTestId("notebook-item").filter({ hasText: NB }).click();
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
}

const chips = (page: Page) => page.getByTestId("turn").last().locator(".ek-cite");

test("DA-r6 M1 / MLE-r6-02: one run cited for a right and a wrong figure: one green chip, one invalid chip", async ({ page }) => {
  await openNb(page);
  await page.getByTestId("cell").first().click();
  await page.keyboard.press("Shift+Enter");
  await expect(page.getByTestId("cell").first()).toHaveClass(/st-ok/, { timeout: 60_000 });
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  const card = page.locator(".proposal.card").last();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByTestId("accept-run").click();
  await expect(page.locator(".proposal.card[data-status=accepted]")).toBeVisible();
  await expect(page.getByTestId("cell").last()).toHaveClass(/st-ok/, { timeout: 60_000 });
  // The mock cites the same run twice when asked: the output's first value, then 987,654.32, which it lacks.
  await page.getByTestId("composer").fill("continue, and cite it twice");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("turn").last().getByTestId("turn-footer")).toContainText("1 invalid", { timeout: 60_000 });
  const check = async () => {
    await expect(chips(page)).toHaveCount(2);
    await expect(chips(page).nth(0)).toHaveClass(/is-valid/);
    await expect(chips(page).nth(1)).toHaveClass(/is-invalid/);
    await expect(chips(page).nth(1)).toHaveAttribute("title", /^Not verified: figure not found/);
    expect(await chips(page).nth(1).getAttribute("title")).not.toContain("Verified:");
    const valid = (await chips(page).nth(0).getAttribute("title"))!;
    expect(valid).toMatch(/^Verified: \S+ appears in run/);
    expect(valid).not.toContain("987,654.32");
    // the wrong figure keeps its amber mark, and both chips point at the one run
    await expect(page.getByTestId("turn").last().locator("mark.ek-uncited", { hasText: "987,654.32" })).toBeVisible();
    expect(await chips(page).nth(0).getAttribute("data-run")).toBe(await chips(page).nth(1).getAttribute("data-run"));
  };
  await check();
  await page.getByTestId("turn").last().screenshot({ path: join(OUT, "cites-one-run-dark.png") });
  // The reload path (agent.threads) gives the same verdicts.
  await page.reload();
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
  await check();
});
