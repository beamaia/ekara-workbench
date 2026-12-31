/* Review round 5 fixes (docs/v1/reports/fix-r5.md) against the real core (contract v0.7.1). */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";

let server: Server;
test.describe.configure({ mode: "serial" });
const OUT = join(SHOTS, "..", "fix-r5");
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
  mkdirSync(OUT, { recursive: true });
  server = await startServer();
  writeFileSync(join(server.project, NB), SRC);
});
test.afterAll(async () => { await server?.stop(); });

const header = (page: Page, title: string) => page.locator(".cell.section-head").filter({ has: page.locator(".section-title", { hasText: new RegExp(`^${title}$`) }) });
const fileOf = (name: string) => readFileSync(join(server.project, name), "utf8");
const shot = (page: Page, name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });

async function theme(page: Page, t: "dark" | "light") {
  await page.getByTestId(`theme-${t}`).dispatchEvent("click"); // also under an open dialog
  await expect(page.locator("html")).toHaveAttribute("data-theme", t);
  await page.waitForTimeout(700); // let colour transitions finish before a screenshot
}

async function openNb(page: Page, name: string) {
  await page.goto(server.url);
  await pinFiles(page);
  await page.getByTestId("notebook-item").filter({ hasText: name }).click();
  await expect(page.getByTestId("notebook-path")).toHaveText(name);
}

async function runStudy(page: Page) {
  await header(page, "Study").getByTestId("section-run").click();
  await expect(header(page, "Study").getByTestId("section-summary")).toContainText("3 ok", { timeout: 60_000 });
}

async function askPlan(page: Page) {
  await page.getByTestId("composer").fill("Make a plan to explore df step by step");
  await page.keyboard.press("Enter");
  const card = page.getByTestId("plan-card").last();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId("plan-section")).toHaveCount(3);
  return card;
}

test("MLE-r5-02: typing after a click on a plan preview never edits the notebook", async ({ page }) => {
  await openNb(page, NB);
  await runStudy(page);
  const card = await askPlan(page);
  const before = fileOf(NB);
  const kinds = await page.getByTestId("cell").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-cell-id")} ${/k-\w+/.exec(e.className)?.[0]}`));
  // The card's read-only preview (chat column), then the ghost's preview (inside the notebook).
  await card.getByTestId("plan-section").filter({ hasText: "Explore" }).locator(".plan-sec-toggle").click();
  for (const preview of [card.getByTestId("plan-cell-code").first(), page.getByTestId("plan-ghost").getByTestId("plan-cell-code").first()]) {
    await preview.click();
    for (const k of ["d", "d", "m", "y", "a", "b", "s"]) await page.keyboard.press(k);
    await page.keyboard.type("df.head()");
  }
  // And with the card's buttons focused (a dialog-like region).
  await card.locator(".plan-sec-toggle").first().focus();
  for (const k of ["d", "d", "m"]) await page.keyboard.press(k);
  await page.waitForTimeout(800);
  expect(await page.getByTestId("cell").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-cell-id")} ${/k-\w+/.exec(e.className)?.[0]}`))).toEqual(kinds);
  expect(fileOf(NB)).toBe(before);
  await shot(page, "plan-preview-keys-dark");
  // Command mode still works once the user clicks a cell again.
  await header(page, "Part B").locator(".section-bar").click({ position: { x: 300, y: 12 } });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("cell").first()).toBeVisible();
});

test("DA-r5 M3, DES-r3-10: a reload opens the most recent thread with its pending plan in view", async ({ page }) => {
  await openNb(page, NB);
  await page.getByRole("button", { name: "New thread" }).first().click();
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".turn").last()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "New thread" }).first().click();
  const card = await askPlan(page);
  const planId = await card.getAttribute("data-plan-id");
  await page.reload();
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
  const again = page.locator(`[data-testid=plan-card][data-plan-id="${planId}"]`);
  await expect(again).toBeVisible({ timeout: 20_000 });
  await expect(again).toBeInViewport({ ratio: 0.3 });
  await expect(again.getByTestId("plan-status")).toHaveText("not accepted yet");
  await shot(page, "reload-newest-thread-dark");
});

test("DA-r5 minor 8: edits and choices on an unaccepted plan survive a reload", async ({ page }) => {
  await openNb(page, NB);
  const card = page.getByTestId("plan-card").last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  const ex = card.getByTestId("plan-section").filter({ hasText: "Explore" });
  await ex.locator(".plan-sec-toggle").click();
  await ex.getByTestId("plan-edit-cell").click();
  await ex.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("df.describe().T");
  await page.keyboard.press("Escape");
  await card.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-section-check").uncheck();
  await expect(ex.locator(".plan-sec-count")).toContainText("edited");
  await page.reload();
  const again = page.getByTestId("plan-card").last();
  await expect(again).toBeVisible({ timeout: 20_000 });
  await expect(again.getByTestId("plan-status")).toHaveText("2 of 3 sections selected");
  await expect(again.getByTestId("plan-section").filter({ hasText: "Explore" }).locator(".plan-sec-count")).toContainText("edited");
});

test("MLE-r5 minor 5: leaving out the section that defines df warns on the sections that use it", async ({ page }) => {
  // A kernel with no DataFrame: the mock's first section creates df (MLE-r5-05), the others use it.
  writeFileSync(join(server.project, "plain.py"), "# %%\nx = 1\n");
  await openNb(page, "plain.py");
  const card = await askPlan(page);
  await card.getByRole("checkbox", { name: "Include section Load and check" }).uncheck();
  const warn = card.getByTestId("plan-section").filter({ hasText: "Explore" }).getByTestId("plan-missing");
  await expect(warn).toContainText("Uses df from Load and check, which is left out");
  await shot(page, "plan-missing-dark");
  await theme(page, "light");
  await shot(page, "plan-missing-light");
  await theme(page, "dark");
  await card.getByRole("checkbox", { name: "Include section Load and check" }).check();
  await expect(card.getByTestId("plan-missing")).toHaveCount(0);
});

test("CV-r5 minors 2-3, DA-r5 minors 1-2: a stopped plan run names what did not run; a failed-run reference is neutral; 'edited' survives a reload", async ({ page }) => {
  await openNb(page, NB);
  const card = page.getByTestId("plan-card").last();
  await card.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-section-check").check();
  const ex = card.getByTestId("plan-section").filter({ hasText: "Explore" });
  if (!(await ex.locator(".plan-cell-code, [data-testid=plan-cell-code]").count())) await ex.locator(".plan-sec-toggle").click();
  await ex.getByTestId("plan-edit-cell").click();
  await ex.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("1/0");
  await page.keyboard.press("Escape");
  await card.getByTestId("plan-accept-run").click();
  await expect(card.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-sec-state")).toHaveText(/accepted · not run/, { timeout: 60_000 });
  await expect(ex.getByTestId("plan-sec-state")).toHaveText(/accepted · error/);
  await expect(card.getByTestId("plan-status")).toContainText("1 not run");
  const answer = page.locator(".turn").last();
  await expect(answer).toContainText("Not run: Summarise", { timeout: 60_000 });
  await expect(answer.locator(".ek-cite.is-ref")).toHaveCount(1);
  await expect(answer.getByTestId("turn-footer")).toContainText("1 failed-run reference");
  await expect(answer.getByTestId("turn-footer")).not.toContainText("invalid");
  await answer.scrollIntoViewIfNeeded();
  await shot(page, "plan-stopped-dark");
  await theme(page, "light");
  await shot(page, "plan-stopped-light");
  await theme(page, "dark");
  await page.reload();
  const again = page.locator(`[data-testid=plan-card][data-plan-id="${await card.getAttribute("data-plan-id")}"]`);
  await expect(again.getByTestId("plan-section").filter({ hasText: "Explore" }).locator(".plan-sec-count")).toContainText("edited", { timeout: 20_000 });
  await expect(again.getByTestId("plan-section").filter({ hasText: "Summarise" }).getByTestId("plan-sec-state")).toHaveText(/not run/);
});

test("CV-r5 M2, MLE-r5 M3, DA-r5 M1: delete a section, Undo: same ids, outputs, states and file bytes", async ({ page }) => {
  await openNb(page, NB);
  // Run from the top (Part A needs df); later plan sections may stop at their error, which is fine here.
  await header(page, "Study").getByTestId("section-run").click();
  await expect(header(page, "Part A").getByTestId("section-summary")).toHaveText(/1 ok/, { timeout: 60_000 });
  await expect(header(page, "Study").getByTestId("section-summary")).not.toContainText("running", { timeout: 60_000 });
  await page.waitForTimeout(1200);
  const before = fileOf(NB);
  const outBefore = await page.getByTestId("cell").filter({ hasText: "a = int(df.x.sum())" }).getByTestId("cell-outputs").first().innerText();
  await header(page, "Part A").getByTestId("section-menu").click();
  await page.getByRole("menuitem", { name: /Delete section/ }).click();
  await expect(header(page, "Part A")).toHaveCount(0);
  await expect.poll(() => fileOf(NB).includes("## Part A")).toBe(false);
  await page.locator(".toast", { hasText: "Section deleted" }).getByTestId("toast-action").click();
  await expect(header(page, "Part A")).toHaveCount(1);
  await expect(header(page, "Part A").getByTestId("section-summary")).toHaveText(/1 ok/);
  const cell = page.getByTestId("cell").filter({ hasText: "a = int(df.x.sum())" });
  await expect(cell.locator("[data-state=ok]")).toBeVisible();
  expect(await cell.getByTestId("cell-outputs").first().innerText()).toBe(outBefore);
  await expect.poll(() => fileOf(NB)).toBe(before);
  await shot(page, "section-undo-dark");
});

test("DA-r5 minor 7, DES-r3-11, MLE-r5-04: a template on a new notebook leaves no empty starter; descriptions have no backticks", async ({ page }) => {
  await page.goto(server.url);
  await page.getByTestId("new-notebook").click();
  await page.getByTestId("new-notebook-input").fill("fresh.py");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notebook-path")).toHaveText("fresh.py");
  await expect(page.getByTestId("cell")).toHaveCount(1);
  await page.getByTestId("add-section").click();
  const picker = page.getByTestId("template-picker");
  await expect(picker.getByTestId("template")).toHaveCount(6);
  await expect(picker).not.toContainText("`");
  await shot(page, "template-picker-dark");
  await theme(page, "light");
  await shot(page, "template-picker-light");
  await theme(page, "dark");
  await picker.getByTestId("template").filter({ hasText: "Load data" }).click();
  await expect(page.locator(".section-title").first()).toBeVisible();
  await expect.poll(() => page.getByTestId("cell").first().getAttribute("class")).toContain("section-head");
  await expect.poll(() => fileOf("fresh.py").split("# %%").filter((c) => c.trim() === "" || /^ id=\w+\s*$/.test(c.trim())).length).toBeLessThanOrEqual(1);
});

test("DA-r5 minor 4: the Files panel shows sizes as they are now", async ({ page }) => {
  await openNb(page, NB);
  const row = page.locator(`[data-testid=file-row][data-path="${NB}"]`);
  const size = statSync(join(server.project, NB)).size;
  await expect(row.locator(".file-meta .num")).toHaveText(size >= 1024 ? /KB/ : new RegExp(`^${size} B$`));
  await shot(page, "files-sizes-dark");
});

test("MLE-r5 minor 2, DA-r5 minor 6, DES-r3-15: at 1280 tabs end in an ellipsis and keep the ro badge; Usage shows 'est.' whole", async ({ page }) => {
  for (const n of ["train.py", "evaluate.py", "features.py", "report.py"]) writeFileSync(join(server.project, n), "# %%\n1\n");
  writeFileSync(join(server.project, "legacy.ipynb"), JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ cell_type: "code", id: "c1", metadata: {}, source: ["1+1"], outputs: [], execution_count: null }] }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(server.url);
  await pinFiles(page);
  for (const n of ["train.py", "evaluate.py", "features.py", "report.py", "legacy.ipynb", NB])
    await page.getByTestId("notebook-item").filter({ hasText: n }).click();
  await page.getByTestId("rail-files").click(); // unpin to give tabs room as a user at 1280 would
  const names = page.locator(".nb-tab-name");
  const clipped = await names.evaluateAll((els) => els.map((e) => ({ over: e.scrollWidth > e.clientWidth, ellipsis: getComputedStyle(e).textOverflow })));
  for (const c of clipped) expect(c.ellipsis).toBe("ellipsis");
  await expect(page.locator(".nb-tab-ro")).toBeVisible();
  await shot(page, "tabs-1280-dark");
  await theme(page, "light");
  await shot(page, "tabs-1280-light");
  await theme(page, "dark");
  await page.getByTestId("composer").fill("What is in df?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".turn").last().getByTestId("turn-footer")).toContainText("est.", { timeout: 30_000 });
  await page.getByTestId("rail-usage").click();
  const src = page.locator(".rec-table .src").first();
  await expect(src).toBeVisible();
  const cut = await page.locator(".rec-table td:nth-child(4)").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  expect(cut).toBe(0);
  await shot(page, "usage-1280-dark");
  await theme(page, "light");
  await shot(page, "usage-1280-light");
  await theme(page, "dark");
});

const DESIGN = `# %% [markdown]
# # Night shift review
#
# Every surface the design round named.

# %%
import pandas as pd, numpy as np
import ekara
df = pd.DataFrame({"month": [f"2026-{m:02d}" for m in range(1, 13)], "churn": np.linspace(5.4, 4.1, 12)})
ekara.chart(df, mark="line", x="month", y="churn", title="Monthly churn (%)")

# %% [markdown]
# ## A level-two section with a long title that has to give way to the summary

# %%
import matplotlib.pyplot as plt
fig, ax = plt.subplots(figsize=(6, 3))
ax.plot(df.month, df.churn, marker="o")
ax.set_title("Churn by month")
ax.set_xlabel("month")
ax.set_ylabel("churn (%)")
ax.tick_params(axis="x", rotation=45)
plt.show()

# %% [markdown]
# ### A level-three part

# %%
1/0

# %% [markdown]
# ## Not run yet

# %%
len(df)
`;

test("design r3: toolbar, gutter, headers, outline, flyout, figure, 1024 (dark and light)", async ({ page }) => {
  writeFileSync(join(server.project, "design.py"), DESIGN);
  await page.setViewportSize({ width: 1480, height: 920 });
  await openNb(page, "design.py");
  await page.getByRole("button", { name: "Run all" }).click();
  await expect(page.locator(".vega-host").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("cell").filter({ hasText: "1/0" }).locator("[data-state=error]")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(800);
  for (const t of ["dark", "light"] as const) {
    await theme(page, t);
    await page.locator(".nb-scroll").evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(300);
    await shot(page, `design-top-${t}`);
    // Content under the sticky toolbar (DES-r3-01).
    await page.locator(".nb-scroll").evaluate((el) => { el.scrollTop = 230; });
    await page.waitForTimeout(300);
    await shot(page, `design-toolbar-scrolled-${t}`);
    await page.locator(".nb-scroll").evaluate((el) => { el.scrollTop = 700; });
    await page.waitForTimeout(300);
    await shot(page, `design-figure-${t}`);
    await page.getByTestId("rail-outline").click();
    await expect(page.getByTestId("outline-item").first()).toBeVisible();
    await shot(page, `design-outline-${t}`);
    await page.getByTestId("rail-outline").click();
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  for (const t of ["dark", "light"] as const) {
    await theme(page, t);
    await page.locator(".nb-scroll").evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(300);
    await shot(page, `design-1024-${t}`);
  }
  await theme(page, "dark");
});
