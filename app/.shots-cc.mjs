import { chromium } from "@playwright/test";
const [base, out] = process.argv.slice(2);
const b = await chromium.launch();
for (const theme of ["dark", "light"]) {
  const shot = async (p, n) => { await p.waitForTimeout(350); await p.screenshot({ path: `${out}/${n}-${theme}.png` }); console.log("shot", n, theme); };
  const open = async (cc) => {
    const p = await b.newPage({ viewport: { width: 1480, height: 920 } });
    await p.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    p.on("pageerror", (e) => console.log("pageerror", String(e)));
    await p.goto(`${base}/?fake=1${cc ? `&cc=${cc}` : ""}`); await p.getByTestId("project-name").waitFor();
    await p.getByTestId(`theme-${theme}`).click();
    return p;
  };
  let p = await open();
  await p.getByTestId("open-settings").click(); await p.getByTestId("cc-card").waitFor(); await p.getByTestId("cc-status").filter({ hasText: "installed" }).waitFor();
  await p.getByTestId("cc-card").scrollIntoViewIfNeeded(); await shot(p, "01-settings-ready");
  await p.keyboard.press("Escape");
  await p.locator(".model-btn").click(); await p.getByTestId("model-cc-heading").waitFor(); await shot(p, "02-model-menu");
  await p.getByTestId("model-cc-opus").click();
  await p.getByTestId("composer").fill("Summarise churn and save the summary"); await p.keyboard.press("Enter");
  await p.getByTestId("permission-prompt").waitFor({ timeout: 15000 }); await shot(p, "03-permission-prompt");
  await p.keyboard.press("s");
  await p.locator('[data-testid=turn][data-status=ok]').last().waitFor({ timeout: 15000 });
  await shot(p, "04-turn");
  await p.getByTestId("rail-usage").click(); await p.getByTestId("usage-panel").waitFor(); await p.waitForTimeout(600); await shot(p, "05-usage");
  await p.close();
  for (const cc of ["signed_out", "missing", "old"]) {
    p = await open(cc);
    await p.getByTestId("open-settings").click(); await p.getByTestId("cc-card").waitFor(); await p.waitForTimeout(400);
    await p.getByTestId("cc-card").scrollIntoViewIfNeeded(); await p.getByTestId("cc-card").screenshot({ path: `${out}/06-card-${cc}-${theme}.png` }); console.log("card", cc);
    if (cc === "signed_out") { await p.keyboard.press("Escape"); await p.locator(".model-btn").click(); await p.getByTestId("model-cc-heading").waitFor(); await shot(p, "07-model-menu-signed-out"); }
    await p.close();
  }
}
await b.close();
