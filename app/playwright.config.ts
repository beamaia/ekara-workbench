import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

// Chromium is preinstalled; fall back to the bundled path if the default lookup fails.
const exe = existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;

export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: "list",
  use: {
    browserName: "chromium",
    viewport: { width: 1480, height: 920 },
    trace: "off",
    launchOptions: exe ? { executablePath: exe } : {},
  },
});
