/*
 * "Connect a model" (contract v0.8.1) against the real core. Every provider's base_url in the project's settings
 * points at a mock HTTP server in this file, so providers.test makes its real 1-token call without the network or a
 * real key. The mock answers like the provider would, from the key's text: "bad" 401, "quota" out of credit,
 * "offline" drops the connection, "boom" 500, and a model named "*-nope" is unknown. Ollama can be switched off.
 * Claude Code is the core's fake CLI (e2e/fakeClaude.ts). Keys go to a temp config folder (server.ts).
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createServer, type IncomingMessage, type ServerResponse, type Server as HttpServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, SHOTS, type Server } from "./server";
import { FakeClaude } from "./fakeClaude";

const MOCK_PORT = Number(process.env.EKARA_E2E_MOCK_PORT ?? Number(process.env.EKARA_E2E_PORT ?? 8795) + 2);
const BASE = `http://127.0.0.1:${MOCK_PORT}`;
const SHOT = (name: string) => join(SHOTS, "connect", name);
let server: Server;
let mock: HttpServer;
let ollamaUp = false;
const calls: { path: string; model?: string }[] = [];
const fake = new FakeClaude();
test.describe.configure({ mode: "serial" });

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function handle(req: IncomingMessage, res: ServerResponse, body: string) {
  const path = req.url ?? "";
  const key = String(req.headers["x-api-key"] ?? req.headers.authorization ?? "");
  const json = body ? JSON.parse(body) : {};
  calls.push({ path, model: json.model });
  if (path.startsWith("/ollama/")) {
    if (!ollamaUp) return req.socket.destroy();
    if (path === "/ollama/api/tags") return reply(res, 200, { models: [
      { name: "qwen3-coder:14b", size: 9_100_000_000, details: { family: "qwen3", parameter_size: "14.8B" } },
      { name: "llama3.2:3b", size: 2_000_000_000, details: { family: "llama", parameter_size: "3.2B" } }] });
    if (path === "/ollama/api/version") return reply(res, 200, { version: "0.9.1" });
  }
  const anthropic = path.startsWith("/anthropic/");
  if (key.includes("offline")) return req.socket.destroy();
  const err = (status: number, type: string, message: string) => reply(res, status, anthropic ? { type: "error", error: { type, message } } : { error: { message, type, code: type } });
  if (key.includes("bad")) return err(401, anthropic ? "authentication_error" : "invalid_api_key", anthropic ? "invalid x-api-key" : "Incorrect API key provided.");
  if (key.includes("quota")) return anthropic ? err(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.") : err(429, "insufficient_quota", "You exceeded your current quota.");
  if (key.includes("boom")) return err(500, "api_error", "Internal server error");
  if (String(json.model).endsWith("-nope")) return err(404, anthropic ? "not_found_error" : "model_not_found", `model: ${json.model}`);
  if (anthropic) return reply(res, 200, { id: "msg_1", type: "message", role: "assistant", model: json.model, content: [{ type: "text", text: "OK" }], stop_reason: "max_tokens", stop_sequence: null, usage: { input_tokens: 11, output_tokens: 1 } });
  return reply(res, 200, { id: "c1", object: "chat.completion", created: 1, model: json.model, choices: [{ index: 0, finish_reason: "length", message: { role: "assistant", content: "O" } }], usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 } });
}

const SETTINGS = ["anthropic", "openai", "gemini", "openrouter", "deepseek", "ollama"].map((p) => `[providers.${p}]\nbase_url = "${BASE}/${p}"\n`).join("\n");

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handle(req, res, body));
  });
  await new Promise<void>((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));
  fake.mode({ auth: "no" }); // Claude Code is installed but signed out until the Claude Code test signs it in
  server = await startServer(undefined, { onboarding: true, env: fake.env, files: { "analysis.py": "# %%\nx = 1\n", ".ekara/settings.toml": SETTINGS } });
});
test.afterAll(async () => {
  await server?.stop();
  await new Promise((r) => mock?.close(r));
});

const toml = () => readFileSync(join(server.project, ".ekara", "settings.toml"), "utf8");

async function open(page: Page, theme: "light" | "dark", url = server.url) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(url);
  await page.evaluate((t) => localStorage.setItem("ekara.theme", t), theme);
  await page.reload();
  await expect(page.getByTestId("project-name")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return r.violations.map((v) => `${label}: [${v.impact}] ${v.id} (${v.nodes.length}) ${v.help} :: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ") + (v.id === "color-contrast" ? ` {${n.any[0]?.message?.slice(0, 120)}}` : "")).join(" | ")}`);
}

test("first run: the screen opens by itself on the demo model; Not now keeps it closed; menu and Settings reopen it", async ({ page }) => {
  await open(page, "dark");
  const cx = page.getByTestId("connect");
  await expect(cx).toBeVisible();
  await expect(cx).toHaveAttribute("data-why", "first-run");
  await expect(cx.getByRole("heading", { name: "Connect a model" })).toBeVisible();
  // Claude Code is detected (installed, signed out), so it comes first, with its fix text and the disclosure.
  const cards = cx.locator("[data-testid^=connect-card-]");
  await expect(cards.first()).toHaveAttribute("data-testid", "connect-card-claude-code");
  await expect(cx.getByTestId("connect-status-claude-code")).toHaveText("not signed in");
  await expect(cx.getByTestId("connect-cc-reason")).toContainText("Run claude once in a terminal and sign in");
  await expect(cx.getByTestId("connect-cc-disclosure")).toHaveText("Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.");
  await expect(cx.getByTestId("connect-cc-use")).toBeDisabled();
  for (const id of ["anthropic", "others", "ollama", "demo"]) await expect(cx.getByTestId(`connect-card-${id}`)).toBeVisible();
  await expect(cx.getByTestId("connect-card-anthropic")).toContainText("$4 in / $20 out per million tokens");
  await expect(cx.getByTestId("connect-ollama-tag")).toHaveText("free · private · weaker");
  await expect(cx.getByTestId("connect-status-ollama")).toHaveText("not running");
  const out = await axe(page, "first run dark");
  await page.screenshot({ path: SHOT("connect-dark.png"), fullPage: true });
  await cx.getByTestId("connect-later").click();
  await expect(cx).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("project-name")).toBeVisible();
  await expect(page.getByTestId("connect")).toHaveCount(0); // seen for this project
  // From the model menu, and from Settings.
  await page.locator(".model-btn").click();
  await page.getByTestId("model-connect").click();
  await expect(cx).toHaveAttribute("data-why", "menu");
  await page.keyboard.press("Escape");
  await expect(cx).toHaveCount(0);
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-connect").click();
  await expect(cx).toHaveAttribute("data-why", "settings");
  await expect(page.getByTestId("cc-card")).toHaveCount(0); // Settings made way
  // The demo agent keeps the mock model and closes.
  await cx.getByTestId("connect-demo").click();
  await expect(cx).toHaveCount(0);
  await expect(page.getByTestId("model-name")).toHaveText("mock/ekara-mock");
  // Light theme: the same screen, axe zero.
  await page.evaluate(() => localStorage.setItem("ekara.theme", "light"));
  await page.reload();
  await page.locator(".model-btn").click();
  await page.getByTestId("model-connect").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(cx.getByTestId("connect-card-anthropic")).toBeVisible();
  out.push(...await axe(page, "screen light"));
  await page.screenshot({ path: SHOT("connect-light.png"), fullPage: true });
  expect(out, out.join("\n")).toEqual([]);
});

test("Claude API: each error kind in plain words, then ✓ sets the agent; the key is never echoed; a reviewer from another family", async ({ page }) => {
  await open(page, "dark", `${server.url}&onboarding=0`);
  await page.locator(".model-btn").click();
  await page.getByTestId("model-connect").click();
  const card = page.getByTestId("connect-card-anthropic");
  const key = card.getByTestId("connect-key-anthropic");
  const model = card.getByTestId("connect-model-anthropic");
  await expect(key).toHaveAttribute("type", "password");
  await expect(model).toHaveValue("claude-opus-5-5");
  const out: string[] = [];
  for (const [k, m, kind, title, said] of [
    ["sk-ant-bad-0001", "claude-opus-5-5", "auth", "The key was refused", "invalid x-api-key"],
    ["sk-ant-quota-0001", "claude-opus-5-5", "quota", "Out of credit, or rate limited", "credit balance is too low"],
    ["sk-ant-offline-0001", "claude-opus-5-5", "network", "Couldn't reach the provider", "Server disconnected without sending a response"],
    ["sk-ant-good-0001", "claude-nope", "model", "That model isn't available", "model: claude-nope"],
    ["sk-ant-boom-0001", "claude-opus-5-5", "other", "The provider returned an error", "Internal server error"],
  ] as const) {
    await key.fill(k);
    await model.fill(m);
    await card.getByTestId("connect-test-anthropic").click();
    const err = card.getByTestId("connect-error-anthropic");
    await expect(err).toHaveAttribute("data-kind", kind);
    await expect(err).toContainText(title);
    await expect(err).toContainText(said);
    await expect(key).toHaveValue(""); // stored and cleared: never shown again
    if (kind === "quota") { out.push(...await axe(page, "error dark")); await page.screenshot({ path: SHOT("connect-error-dark.png") }); }
  }
  await expect(card.getByTestId("connect-status-anthropic")).toContainText("key saved");
  // The saved key is tested again without retyping it.
  await key.fill("sk-ant-good-0002");
  await model.fill("claude-opus-5-5");
  await card.getByTestId("connect-test-anthropic").click();
  const step = page.getByTestId("reviewer-step");
  await expect(step).toBeVisible();
  await expect(step).toContainText("anthropic/claude-opus-5-5");
  await expect(page.getByTestId("model-name")).toHaveText("anthropic/claude-opus-5-5");
  expect(toml()).toMatch(/model = "anthropic\/claude-opus-5-5"/);
  expect(toml()).not.toContain("sk-ant");
  expect(await page.content()).not.toContain("sk-ant-good-0002");
  expect(calls.filter((c) => c.path === "/anthropic/v1/messages").length).toBe(6);
  // No other family is connected yet: only the demo reviewer, and a way to add one.
  await expect(step.getByTestId("reviewer-none")).toBeVisible();
  await expect(step.getByTestId("reviewer-option")).toHaveCount(1);
  await expect(step.getByTestId("reviewer-use")).toBeFocused();
  out.push(...await axe(page, "reviewer dark"));
  await page.screenshot({ path: SHOT("connect-reviewer-none-dark.png") });
  await step.getByTestId("reviewer-add").click();
  await expect(page.getByRole("heading", { name: "Connect a reviewer model" })).toBeVisible();
  await expect(page.getByTestId("connect-card-claude-code")).toHaveCount(0); // Claude Code can't review
  await page.getByTestId("connect-other-gemini").click();
  await page.getByTestId("connect-key-gemini").fill("AIza-good-key-0001");
  await expect(page.getByTestId("connect-model-gemini")).toHaveValue("gemini-4-neon");
  await page.getByTestId("connect-key-gemini").press("Enter");
  await expect(page.getByTestId("connect")).toHaveCount(0);
  await expect.poll(toml).toMatch(/review_model = "gemini\/gemini-4-neon"/);
  expect(toml()).toMatch(/model = "anthropic\/claude-opus-5-5"/);
  // The tests show in Usage as connection_test records, a fraction of a cent.
  await page.getByTestId("rail-usage").click();
  await expect(page.getByTestId("usage-panel")).toContainText("connection_test");
  expect(out, out.join("\n")).toEqual([]);
});

test("Ollama: absent shows install and Check again; present lists models; picking one by keyboard tests and uses it", async ({ page }) => {
  await open(page, "light", `${server.url}&onboarding=0`);
  await page.locator(".model-btn").click();
  await page.getByTestId("model-connect").click();
  const card = page.getByTestId("connect-card-ollama");
  await expect(card.getByTestId("connect-status-ollama")).toHaveText("not running");
  await expect(card.getByTestId("connect-ollama-reason")).toContainText(`Ollama is not running at ${BASE}/ollama`);
  await expect(card.getByTestId("connect-ollama-install")).toHaveAttribute("href", "https://ollama.com/download");
  await expect(card.getByTestId("connect-ollama-use")).toBeDisabled();
  ollamaUp = true;
  await card.getByTestId("connect-ollama-recheck").click();
  await expect(card.getByTestId("connect-status-ollama")).toHaveText("running · 2 models");
  await expect(card.getByTestId("ollama-model")).toHaveCount(2);
  await expect(card.getByTestId("ollama-model").first()).toContainText("14.8B · 9.1 GB");
  await expect(card.getByTestId("connect-ollama-install")).toHaveCount(0);
  const out = await axe(page, "ollama light");
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: SHOT("connect-ollama-light.png") });
  // Keyboard: the radio group moves with the arrow keys; the button names the pick.
  await card.getByRole("radio").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(card.getByTestId("connect-ollama-use")).toHaveText("Use llama3.2:3b");
  await card.getByTestId("connect-ollama-use").focus();
  await page.keyboard.press("Enter");
  const step = page.getByTestId("reviewer-step");
  await expect(step).toContainText("ollama/llama3.2:3b");
  // Another family is connected (Claude API and Gemini from the last test): recommended first, local ones after.
  await expect(step.getByTestId("reviewer-option").first()).toHaveAttribute("data-model", "anthropic/claude-opus-5-5");
  await expect(step.getByTestId("reviewer-recommended")).toHaveCount(1);
  await expect(step.getByTestId("reviewer-option").filter({ hasText: "qwen3-coder:14b" })).toBeVisible();
  out.push(...await axe(page, "reviewer light"));
  await page.screenshot({ path: SHOT("connect-reviewer-light.png") });
  await step.getByTestId("reviewer-skip").click();
  await expect(page.getByTestId("connect")).toHaveCount(0);
  await expect(page.getByTestId("model-name")).toHaveText("ollama/llama3.2:3b");
  expect(calls.some((c) => c.path === "/ollama/v1/chat/completions" && c.model === "llama3.2:3b")).toBe(true);
  expect(out, out.join("\n")).toEqual([]);
});

test("Claude Code: signed out can't be chosen; after sign-in, Check again and Use Claude Code; reviewer from another family", async ({ page }) => {
  await open(page, "dark", `${server.url}&onboarding=0`);
  await page.locator(".model-btn").click();
  await page.getByTestId("model-connect").click();
  const card = page.getByTestId("connect-card-claude-code");
  await expect(card.getByTestId("connect-cc-use")).toBeDisabled();
  fake.mode({}); // the user signed in, in their own terminal
  await card.getByTestId("connect-cc-recheck").click();
  await expect(card.getByTestId("connect-status-claude-code")).toHaveText(/installed · v2\.1\.0/);
  await expect(card.getByTestId("connect-cc-reason")).toHaveCount(0);
  await expect(card.getByRole("button", { name: /sign in|log in|login/i })).toHaveCount(0);
  await page.screenshot({ path: SHOT("connect-cc-ready-dark.png") });
  await card.getByTestId("connect-cc-use").click();
  const step = page.getByTestId("reviewer-step");
  await expect(step).toContainText("claude-code/default");
  await expect(page.getByTestId("model-name")).toHaveText("claude-code/default");
  // Claude Code is Anthropic: the recommended reviewer is Gemini, not the Claude API.
  await expect(step.getByTestId("reviewer-option").first()).toHaveAttribute("data-model", "gemini/gemini-4-neon");
  await expect(step.getByTestId("reviewer-option").filter({ hasText: "claude-code" })).toHaveCount(0);
  await step.getByTestId("reviewer-use").click();
  await expect(page.getByTestId("connect")).toHaveCount(0);
  await expect.poll(toml).toMatch(/review_model = "gemini\/gemini-4-neon"/);
});

test("keyboard: open from the model menu, Tab to the key, Enter tests, the reviewer step takes focus, Escape closes", async ({ page }) => {
  await open(page, "dark", `${server.url}&onboarding=0`);
  await page.locator(".model-btn").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("model-cc-heading")).toContainText("installed"); // detection has answered
  // The menu's arrow keys move its active item; "Connect a model…" is one up from the bottom.
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("model-connect")).toHaveClass(/active/);
  await page.keyboard.press("Enter");
  const cx = page.getByTestId("connect");
  await expect(cx).toBeVisible();
  // Focus starts on the first card's action (Use Claude Code, now that it is ready) and stays in the screen.
  await expect(page.getByTestId("connect-cc-use")).toBeFocused();
  const key = page.getByTestId("connect-key-anthropic");
  for (let i = 0; i < 12 && !(await key.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    expect(await cx.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await expect(key).toBeFocused();
  await page.keyboard.type("sk-ant-good-0003");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("reviewer-use")).toBeFocused();
  await expect(page.getByTestId("model-name")).toHaveText("anthropic/claude-opus-5-5");
  await page.keyboard.press("Escape");
  await expect(cx).toHaveCount(0);
});
