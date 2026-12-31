/*
 * The Claude Code driver's UI (docs 08 and 08b, contract v0.8) against the real core, which drives the core's own
 * fake `claude` executable (core/tests/server/fake_claude.py) through EKARA_CLAUDE_CLI. The fake speaks the CLI's
 * stream-json protocol and replays the scripted turns below; it never runs the real CLI and has no credentials.
 *
 * Covered: detection states on the provider card and in the model menu, the permission mode, the permission prompt
 * (keyboard-first, overlay isolation, allow once / deny / allow for this session, WebFetch and ExitPlanMode asks),
 * a denied notebook write steered to a proposal, policy denials (.ekara/, sudo), the review of a turn's file edits,
 * a cited figure through ekara_read_output + ekara_cite, a plan accepted in part, interrupt, API-equivalent usage
 * and plan limits. axe has zero violations in both themes.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, pinFiles, type Server } from "./server";
import { FakeClaude } from "./fakeClaude";

const DISCLOSURE = "Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.";
const NB = "analysis.py";
const SRC = `# %% id=c000001
import pandas as pd
df = pd.DataFrame({"customers": [120, 300, 180], "churned": [12, 30, 18]})
total = int(df.churned.sum())
total
`;

let server: Server;
const fake = new FakeClaude();
const outside = join(fake.dir, "exports"); // a folder outside the project: writes there ask the user
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  fake.turns([
    { match: "Summarise churn", steps: [
      { rate_limit: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 } },
      { tool: "Read", input: { file_path: NB } },
      { tool: "Edit", input: { file_path: NB, old_string: "total", new_string: "churned_total" } },
      { tool: "mcp__ekara__ekara_propose_cells", input: { cells: [{ kind: "python", source: "rate = df.churned.sum() / df.customers.sum()\nrate" }], rationale: "The overall churn rate." } },
      { tool: "Write", input: { file_path: join(outside, "churn-summary.md"), content: "# Churn\n" } },
      { text: "I proposed a cell for the churn rate and saved a summary." },
    ] },
    { match: "Save it again", steps: [{ tool: "Write", input: { file_path: join(outside, "churn-summary.md"), content: "# Churn v2\n" } }, { text: "Tried to save it." }] },
    { match: "Once more", steps: [{ tool: "Write", input: { file_path: join(outside, "churn-summary.md"), content: "# Churn v3\n" } }, { text: "Saved." }] },
    { match: "And again", steps: [{ tool: "Write", input: { file_path: join(outside, "churn-2.md"), content: "# Churn v4\n" } }, { text: "Saved without asking." }] },
    { match: "What is the total", steps: [
      { tool: "mcp__ekara__ekara_read_output", as: "o", input: { cell_id: "c000001" } },
      { tool: "mcp__ekara__ekara_cite", as: "c", input: { run_id: "{{o.run_id}}" } },
      { text: "Churned customers in total: 60 {{c.marker}}." },
    ] },
    { match: "Clean the data", steps: [
      { tool: "Write", input: { file_path: "clean.py", content: "import pandas as pd\ndf = df.dropna()\n" } },
      { tool: "Write", input: { file_path: ".ekara/notes.txt", content: "x" } },
      { tool: "Bash", input: { command: "sudo rm -rf build" } },
      { text: "Wrote clean.py." },
    ] },
    { match: "Check the web", steps: [
      { tool: "WebFetch", input: { url: "https://example.com/churn.csv", prompt: "Get the table" } },
      { tool: "ExitPlanMode", input: { plan: "1. Load the CSV\n2. Drop test accounts\n3. Chart churn by month" } },
      { text: "I did not fetch anything." },
    ] },
    { match: "Make a plan", steps: [
      { tool: "mcp__ekara__ekara_propose_plan", input: { title: "Churn study", sections: [
        { heading: "Load", purpose: "Check the frame", cells: [{ kind: "python", source: "df.info()" }] },
        { heading: "## Explore", purpose: "Rates", cells: [{ kind: "python", source: "df.describe()" }, { kind: "python", source: "len(df)" }] },
      ] } },
      { text: "I proposed a plan with two sections." },
    ] },
    { match: "slow work", steps: [{ text: "Starting." }, { sleep: 30 }, { text: "never said" }] },
  ]);
  server = await startServer(undefined, { env: fake.env, files: { [NB]: SRC } });
});
test.afterAll(async () => { await server?.stop(); });

async function open(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(server.url);
  await expect(page.getByTestId("project-name")).toBeVisible();
  await page.getByTestId(`theme-${theme}`).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function openNotebook(page: Page) {
  await pinFiles(page);
  await page.getByTestId("notebook-item").filter({ hasText: NB }).click();
  await expect(page.getByTestId("notebook-path")).toHaveText(NB);
}

async function useClaudeCode(page: Page, alias = "default") {
  await page.locator(".model-btn").click();
  await page.getByTestId(`model-cc-${alias}`).click();
  await expect(page.getByTestId("model-name")).toHaveText(`claude-code/${alias}`);
}

/** Sends a message and returns the new turn (not the previous last one, which may already be finished). */
async function send(page: Page, text: string) {
  const turns = page.getByTestId("turn");
  const n = await turns.count();
  const composer = page.getByTestId("composer");
  await expect(composer).toBeEditable();
  await composer.fill(text);
  await composer.press("Enter");
  await expect(turns).toHaveCount(n + 1);
  return turns.nth(n);
}

async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude(".vega-host").analyze();
  return r.violations.map((v) => `${label}: [${v.impact}] ${v.id} (${v.nodes.length}) ${v.help} :: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ") + (v.id === "color-contrast" ? ` {${n.any[0]?.message?.slice(0, 120)}}` : "")).join(" | ")}`);
}

const settingsToml = () => readFileSync(join(server.project, ".ekara", "settings.toml"), "utf8");

test("CC detection: the card and model menu follow what the CLI reports; no sign-in of Ekara's own", async ({ page }) => {
  await open(page, "dark");
  await page.getByTestId("open-settings").click();
  const card = page.getByTestId("cc-card");
  await expect(card).toContainText("Claude Code (your install)");
  await expect(card.getByTestId("cc-disclosure")).toHaveText(DISCLOSURE);
  await expect(card.getByTestId("cc-status")).toHaveText(/installed · v2\.1\.0/);
  await expect(card.getByTestId("cc-path")).toHaveText(fake.cli);
  await expect(card.getByRole("button", { name: /sign in|log in|login/i })).toHaveCount(0);
  await expect(card.locator("input[type=password]")).toHaveCount(0);
  // The permission mode is saved right away (settings.claude_code.permission_mode).
  await card.getByTestId("cc-mode-plan").click();
  await expect(card.getByTestId("cc-mode-plan")).toHaveAttribute("aria-checked", "true");
  await expect.poll(settingsToml).toMatch(/permission_mode = "plan"/);
  await card.getByTestId("cc-mode-default").click();
  await expect.poll(settingsToml).toMatch(/permission_mode = "default"/);

  const recheck = async (status: string | RegExp) => {
    await card.getByTestId("cc-recheck").click();
    await expect(card.getByTestId("cc-status")).toHaveText(status);
  };
  fake.mode({ auth: "missing" }); // an older CLI without `auth status`: usable, with a note
  await recheck(/installed · v2\.1\.0/);
  await expect(card.getByTestId("cc-auth-unknown")).toContainText("can't report whether it's signed in");
  for (const [setup, status, reason] of [
    [() => fake.mode({ auth: "no" }), "not signed in", "Run claude once in a terminal and sign in"],
    [() => fake.mode({ version: "1.0.3" }), "v1.0.3 · needs 2.0.0+", "too old"],
    [() => { fake.mode({}); fake.installed(false); }, "not installed", "Claude Code is not installed"],
  ] as const) {
    setup();
    await recheck(status);
    await expect(card.getByTestId("cc-reason")).toContainText(reason);
    await expect(card.getByTestId("cc-model-opus")).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.locator(".model-btn").click();
    await expect(page.getByTestId("model-cc-heading")).toContainText(status);
    await expect(page.getByTestId("model-cc-opus")).toBeDisabled();
    await expect(page.getByTestId("model-cc-setup")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("open-settings").click();
  }
  fake.installed(true);
  await recheck(/installed · v2\.1\.0/);
  await card.getByTestId("cc-model-sonnet").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("model-name")).toHaveText("claude-code/sonnet");
  await page.locator(".model-btn").click();
  await expect(page.getByTestId("model-cc-heading")).toHaveText(/Claude Code \(your install\)\s*installed · v2\.1\.0/);
  for (const a of ["default", "opus", "sonnet"]) await expect(page.getByTestId(`model-cc-${a}`)).toBeEnabled();
  await page.screenshot({ path: join(SHOTS, "e2e-cc-model-menu.png") });
  await page.getByTestId("model-cc-default").click();
  await expect(page.getByTestId("model-name")).toHaveText("claude-code/default");
});

test("CC turn (dark): steered notebook write, the permission prompt round trip, session allow, API-equivalent usage", async ({ page }) => {
  await open(page, "dark");
  await openNotebook(page);
  await useClaudeCode(page);
  const cells = page.getByTestId("cell");
  const nCells = await cells.count();
  const before = readFileSync(join(server.project, NB), "utf8");
  const turn = await send(page, "Summarise churn and save the summary");
  await expect(turn.getByTestId("via-cc")).toHaveText(/via Claude Code \(your install\)/);
  const prompt = page.getByTestId("permission-prompt");
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await expect(prompt).toHaveAttribute("role", "alertdialog");
  await expect(prompt.getByTestId("perm-path")).toHaveText(join(outside, "churn-summary.md"));
  await expect(prompt).toContainText("Outside the project");
  await expect(prompt.getByTestId("perm-summary")).toContainText("(outside the project folder)");
  await expect(prompt.getByTestId("perm-scope")).toContainText(`writes in ${outside}`);
  // Focus starts on Deny (Enter is the safe answer), and Tab stays inside the prompt.
  await expect(prompt.getByTestId("perm-deny")).toBeFocused();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    expect(await prompt.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  // Notebook command-mode keys are inert behind it (b would add a cell below).
  await page.keyboard.press("b");
  await page.keyboard.press("j");
  await expect(cells).toHaveCount(nCells);
  const out = await axe(page, "prompt dark");
  await page.screenshot({ path: join(SHOTS, "e2e-cc-prompt-dark.png") });
  // A allows once: the fake CLI writes the file.
  await page.keyboard.press("a");
  await expect(prompt).toHaveCount(0);
  await expect(turn).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  expect(readFileSync(join(outside, "churn-summary.md"), "utf8")).toBe("# Churn\n");
  expect(readFileSync(join(server.project, NB), "utf8")).toBe(before); // the direct notebook edit was denied
  await expect(turn.getByTestId("permission-row")).toHaveAttribute("data-status", "allowed");
  await expect(turn.getByTestId("steered-note")).toHaveText(/Direct write to analysis\.py denied → proposed instead/);
  await expect(turn.locator(".proposal.card")).toBeVisible();
  await expect(turn.getByTestId("tool-call").filter({ hasText: "ekara_propose_cells" })).toBeVisible();
  await expect(turn.locator('[data-tool="Read"]')).toContainText("analysis.py");
  await expect(turn.getByTestId("api-equivalent")).toHaveText(/API-equivalent \$0\.012 \(not billed by Ekara\)/);
  await expect(turn.getByTestId("answer")).toHaveText("I proposed a cell for the churn rate and saved a summary.");
  out.push(...await axe(page, "turn dark"));
  // Escape denies; the file stays as it was.
  const t2 = await send(page, "Save it again");
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(t2).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(t2.getByTestId("permission-row")).toHaveAttribute("data-status", "denied");
  await expect(t2.getByTestId("tool-call").filter({ hasText: "denied by you" })).toBeVisible();
  expect(readFileSync(join(outside, "churn-summary.md"), "utf8")).toBe("# Churn\n");
  // Allow for this session: the next write to the same folder doesn't ask.
  const t3 = await send(page, "Once more");
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("s");
  await expect(t3).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(t3.getByTestId("permission-row")).toHaveAttribute("data-status", "allowed_session");
  const t4 = await send(page, "And again");
  await expect(t4).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(t4.getByTestId("permission-row")).toHaveCount(0);
  expect(readFileSync(join(outside, "churn-2.md"), "utf8")).toBe("# Churn v4\n");
  await page.screenshot({ path: join(SHOTS, "e2e-cc-turn-dark.png") });
  // Usage: API-equivalent, kept out of today's spend; the plan window the CLI reported.
  await page.getByTestId("rail-usage").click();
  await expect(page.getByTestId("usage-today")).toHaveText("$0.00");
  await expect(page.getByTestId("usage-api-equivalent")).toContainText("$0.049");
  await expect(page.getByTestId("usage-api-equivalent")).toContainText("API-equivalent");
  await expect(page.getByTestId("usage-limit-window")).toContainText(/5-hour\s*42%/);
  out.push(...await axe(page, "usage dark"));
  await page.screenshot({ path: join(SHOTS, "e2e-cc-usage-dark.png") });
  await page.keyboard.press("Escape");
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("cc-card")).toBeVisible();
  out.push(...await axe(page, "settings dark"));
  expect(out, out.join("\n")).toEqual([]);
});

test("CC turn (light): WebFetch and ExitPlanMode ask; policy denials; the turn's file edits are reviewed", async ({ page }) => {
  await open(page, "light");
  await openNotebook(page);
  await useClaudeCode(page);
  // A second opinion on the file edits needs a review model; the mock reviewer flags the dropna.
  await page.getByTestId("open-settings").click();
  await page.getByLabel("Review model (optional, used for cross-model review)").fill("mock/ekara-mock");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("cc-card")).toHaveCount(0); // the dialog closed, so the composer takes the keys

  const t = await send(page, "Clean the data");
  await expect(t).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  expect(existsSync(join(server.project, "clean.py"))).toBe(true);
  expect(existsSync(join(server.project, ".ekara", "notes.txt"))).toBe(false);
  const ekara = t.getByTestId("tool-call").filter({ hasText: ".ekara/notes.txt" });
  await expect(ekara).toContainText("denied");
  await expect(ekara.locator(".tool-denied")).toHaveAttribute("title", /Ekara's own state in \.ekara\//);
  await expect(t.getByTestId("tool-call").filter({ hasText: "sudo rm -rf build" }).locator(".tool-denied")).toHaveAttribute("title", /runs as root/);
  const review = t.getByTestId("file-review");
  await expect(review).toContainText("1 file changed by this turn", { timeout: 30_000 });
  await expect(review).toContainText("clean.py");
  await expect(review.getByTestId("review")).toHaveAttribute("data-verdict", "concerns", { timeout: 30_000 });
  await expect(review.getByTestId("review")).toContainText("independent review · mock/ekara-mock");
  await review.getByRole("button", { name: "findings" }).click();
  await expect(review.locator(".review-findings")).toContainText("clean.py");
  const out = await axe(page, "file review light");
  await page.screenshot({ path: join(SHOTS, "e2e-cc-file-review-light.png") });
  // The Files panel credits the write to Claude Code.
  await expect(page.locator(".col-left").getByText("clean.py").first()).toBeVisible();

  const t2 = await send(page, "Check the web for churn data");
  const prompt = page.getByTestId("permission-prompt");
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await expect(prompt.getByTestId("perm-summary")).toHaveText("WebFetch: https://example.com/churn.csv");
  await expect(prompt.getByTestId("perm-reason")).toHaveText("reaches the network");
  await expect(prompt.getByTestId("perm-scope")).toContainText("fetches from example.com");
  await expect(prompt.getByTestId("perm-path")).toHaveCount(0);
  out.push(...await axe(page, "prompt light"));
  await page.screenshot({ path: join(SHOTS, "e2e-cc-prompt-light.png") });
  await page.keyboard.press("d");
  // Then Claude Code wants to leave plan mode: the plan is shown in full, line by line.
  await expect(prompt.getByTestId("perm-summary")).toContainText("finished planning", { timeout: 30_000 });
  await expect(prompt.getByTestId("perm-summary")).toContainText("2. Drop test accounts");
  await page.screenshot({ path: join(SHOTS, "e2e-cc-plan-exit-light.png") });
  await page.keyboard.press("Escape");
  await expect(t2).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(t2.getByTestId("permission-row")).toHaveCount(2);
  for (const row of await t2.getByTestId("permission-row").all()) await expect(row).toHaveAttribute("data-status", "denied");
  out.push(...await axe(page, "turn light"));
  await page.getByTestId("rail-usage").click();
  await expect(page.getByTestId("usage-api-equivalent")).toBeVisible();
  out.push(...await axe(page, "usage light"));
  await page.keyboard.press("Escape");
  await page.getByTestId("open-settings").click();
  out.push(...await axe(page, "settings light"));
  expect(out, out.join("\n")).toEqual([]);
});

test("CC turn: a figure cited through ekara_read_output and ekara_cite is verified", async ({ page }) => {
  await open(page, "dark");
  await openNotebook(page);
  await useClaudeCode(page);
  await page.getByTestId("run-all").click();
  await expect(page.getByTestId("cell").first()).toContainText("60", { timeout: 60_000 });
  const t = await send(page, "What is the total number of churned customers?");
  await expect(t).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(t.getByTestId("answer")).toContainText("Churned customers in total: 60");
  await expect(t.locator(".ek-cite.is-valid")).toHaveCount(1);
  await expect(t.getByTestId("tool-call").filter({ hasText: "ekara_cite" })).toBeVisible();
});

test("CC turn: a plan from Claude Code is accepted in part", async ({ page }) => {
  await open(page, "dark");
  await openNotebook(page);
  await useClaudeCode(page);
  const t = await send(page, "Make a plan for the churn study");
  await expect(t).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  const plan = t.getByTestId("plan-card");
  await expect(plan.getByTestId("plan-section")).toHaveCount(2);
  await plan.getByTestId("plan-section-check").first().uncheck();
  await plan.getByTestId("plan-accept-all").click();
  await expect(plan).toHaveAttribute("data-status", "partially_accepted", { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(server.project, NB), "utf8")).toContain("## Explore");
  const text = readFileSync(join(server.project, NB), "utf8");
  expect(text).toContain("df.describe()");
  expect(text).not.toContain("df.info()");
});

test("CC turn: Stop interrupts Claude Code", async ({ page }) => {
  await open(page, "dark");
  await openNotebook(page);
  await useClaudeCode(page);
  const t = await send(page, "Do some slow work");
  await expect(t).toContainText("Starting.", { timeout: 30_000 });
  await t.locator(".stop-btn").click();
  await expect(t).toHaveAttribute("data-status", "interrupted", { timeout: 30_000 });
  await expect(t.getByTestId("turn-footer")).toContainText("interrupted");
  await expect(t).not.toContainText("never said");
});
