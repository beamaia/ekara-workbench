# Design evaluation, round 5: Connect a model and the Claude Code surfaces

**Verdict: PASS, by the narrowest margin.**
- **Average:** 4.00 (48/12). This meets the bar exactly; one point fewer anywhere would fail it.
- **Lowest dimension:** 3, shared by Density, Data viz and Polish. No dimension is below 3.
- **Direction:** "matches the chosen direction / feels modern" scores 5.

The scope is narrower than in rounds 3 and 4. This round looks only at:
- the Connect a model screen;
- the Claude Code surfaces: the agent column, permission prompts, the cost display and the plan-limit display;
- the Settings card and the model-menu group that come with them.

The rest of the app was scored in design-r4 and is not scored again here.

**How it was tested**
- **Build:** `claude-code-driver` at aca25b7, served from the core on port 8771.
- **Claude Code:** the fake CLI only (`core/tests/server/fake_claude.py` behind a wrapper), switched between signed out, too old, not installed and ready through its mode file. No real `claude` turn was run.
- **Providers:** a local mock on port 8773, set as every provider's `base_url`. It answers from the key text: bad → 401, quota → out of credit, offline → connection dropped, `*-nope` → unknown model. Ollama is down.
- **Config:** a temp `EKARA_CONFIG_DIR`, with `EKARA_NO_KEYRING=1` and no provider key variables set.
- **Viewports:** Playwright and Chromium at 1440×900 and 1280×800 (2×) and at 1024×768 (1×), in dark and light.
- **Accessibility:** axe (WCAG 2 A/AA) on the Connect dialog and on the chat with the Usage tab open, in both themes. There were **0 violations**.

The shots and contact sheets are in `…/scratchpad/qa/r7-design/shots/`. Names are `<width>-<theme>-<id>`: `c*` is Connect, `s-cc-*` is the Claude Code card states, and `p*` is the agent column, prompts, usage, settings and menu. `sheet-a` to `sheet-i` group them.

## Scorecard

| # | Dimension | **r5** | Reason |
|---|---|---|---|
| 1 | Visual hierarchy | **4** | The Connect screen reads in order. Claude Code comes first, then Claude API, then the other providers folded into one list, then Ollama, then the dashed demo row. Each card has Needs and Costs, a status pill and one action. Two things weaken it. In the blocked Claude Code states (signed out, too old, not installed) the disabled "Use Claude Code" stays the heaviest thing on the card, while the step that unblocks it is a ghost "Check again" or plain text (DES-r5-04). The permission prompt also says its path three times (DES-r5-02). |
| 2 | Typography | **4** | Geist and Geist Mono are used as in the mockup: mono for who·time labels, tool rows, pills, Needs and Costs, keys and paths. The turn footer breaks in the middle of the figure, with "API-equivalent" on one line and "$0.012 (not billed by Ekara)" on the next (`1440-dark-p02b`). The Usage KPI label breaks over up to five lines in the agent column (DES-r5-01). |
| 3 | Spacing & alignment | **4** | Connect cards share a 26 px icon tile, label and value columns line up, and the forms sit on a two-column grid with the action on the right. The reviewer step keeps the same rhythm. Breakages are confined to the Usage tab and counted under Polish. |
| 4 | Density | **3** | A Claude Code turn is noisier than the mockup's thin tool rows. While a turn is live, each tool that asked permission shows twice: a tool row ("Write /tmp/…-ho… → File created successf…", "WebFetch WebFetch: https://ex… denied") and a permission row ("allowed once", "denied by you"). The same turn reloaded shows one row each (`1440-dark-p07` vs `1440-light-p15`). Every turn also ends in three lines: tokens, the cost on its own line, and the model chip. The prompt repeats its path (DES-r5-02). |
| 5 | Colour | **4** | The roles are clear and use the tokens: amber for asking ("waiting for you", the shield, the steered note), green for allowed, red tint for denied, and the accent for the primary button and proposals. In dark, the disabled primary is a muted violet that can still read as clickable. In light it is clearly washed out (DES-r5-04). |
| 6 | Dark / light | **4** | Both themes carry every surface: the Connect states, error alerts, the prompt, Usage, the Settings card and the menu. axe found 0 violations in either theme. The only difference is the disabled primary, which is more prominent in dark. |
| 7 | Data viz | **3** | The plan-limit display is one mono line: "Claude Code plan limits · 5-hour **42%** · resets 14:09". It is legible but has no meter, unlike the context meter and the spend bars beside it. In "by model", `claude-code/claude-fak…` shows **$0.00** with an empty bar, while the KPI above says **$0.086 API-equivalent**. "spend by day" also leaves out the API-equivalent figure. The panel's own numbers disagree with each other (DES-r5-03). |
| 8 | Consistency | **4** | The wording is consistent: "Claude Code (your install)", the disclosure, "API-equivalent … (not billed by Ekara)", and "API-eq." with a legend. There are four small mismatches. Live rows differ from rows after a reload. Ollama's card has "Install Ollama" but the not-installed Claude Code card has no install link. Paths inside the project are shortened but paths outside show from the root, so the file name is cut off. The top bar says "<$0.001 today" while every Claude Code turn shows $0.012 (DES-r5-05, DES-r5-06). |
| 9 | States | **5** | Every state is designed. Claude Code has four: "installed · v2.1.0", "not signed in", "v1.0.31 · needs 2.0.0+" and "not installed", each with its own reason line (`sheet-i`). Test failures come in four kinds, each with a title, a fix and "The provider said: …": refused key, out of credit, couldn't reach the provider, model not available (`sheet-b`). Success gives "The agent now uses … · answered in 47 ms" and then the reviewer step, which explains why the demo reviewer isn't independent. The rest are covered too: "waiting for you" with Stop, allowed once, allowed for this session, denied by you, the steered "Direct write to analysis.py denied → proposed instead", and "1 file changed by this turn". |
| 10 | Polish | **3** | Four defects are visible at 1440 without hunting. In the Usage tab of the agent column, the CSV button and range select are cut off at the right edge, and the KPI label breaks over five lines (DES-r5-01). The records table's last column is cut to "API…", the same kind of cut that round 3 fixed for "est.". The check icon on long tool rows is squeezed to a sliver (`zoom-row.png`, DES-r5-07). The Read row shows raw file text: "→ # %% [markdown] id=c0intro". |
| 11 | Trust legibility | **5** | This is the strongest part of the work. The disclosure is word for word: "Uses your installed Claude Code and its sign-in. Ekara never sees your credentials…". Costs say who bills: "Your Claude plan. Ekara bills nothing; Usage shows the API-equivalent figure", "$4 in / $20 out per million tokens", "free · private · weaker". The prompt shows the full path, labels it "Outside the project", names the scope of "Allow for this session", gives keys (D, S, A) and focuses Deny. Denied notebook writes are shown being steered into a reviewed proposal. Each footer names the real model, and the cost is labelled "not billed by Ekara". |
| 12 | **Matches the chosen direction / feels modern** | **5** | These surfaces extend Night shift rather than bolting on a settings page. Connect uses the same 12 px cards, mono label columns and status pills. The agent column keeps the who·time labels, thin tool rows, the accent proposal card, green citation chips and the bottom tab strip. The terminal glyph by "via Claude Code (your install)" is a nice, quiet touch. The prompt is a compact centred alertdialog with key hints, like a current desktop tool. |

**Total:** 48/12 = **4.00**.

## Findings

Nothing is a must, because the bar is met. The four shoulds are what make this pass so narrow. Fixing DES-r5-01 and DES-r5-07 alone would bring Polish to 4 and leave margin.

| ID | Priority | Finding | Evidence | Smallest fix |
|---|---|---|---|---|
| DES-r5-01 | **should** | **The Usage tab in the agent column breaks.** The KPI row (`<$0.001 · <$0.001 · 46k · $0.086`) squeezes the "API-equivalent (not billed by Ekara)" label into a 5-line stack. The CSV button and range select are cut off at the right edge at 1440, 1280 and 1024. The records table cuts its kind column to "API…". The 280 px flyout is better but still wraps the label over 2 lines. | `1440-dark-p12-usage-tab`, `1280-dark-p12-usage-tab`, `1024-light-p12-usage-tab`, `1440-*-p11-usage-flyout` | Put the API-equivalent KPI on its own line below the KPI grid, as its own full-width row (it is a different kind of number anyway). Wrap the CSV and range controls under the KPIs when the panel is narrow. Make the kind column at least 7ch, or show the kind as a tag after the cost. |
| DES-r5-02 | **should** | **The permission prompt says the path three times.** It appears in the summary sentence, which wraps over 3 lines, in the "Outside the project" code box, and again in the scope line. The full path in the box is the right place; the other two copies make the dialog look longer and less clear than it is. | `1440-dark-p01b-prompt-crop`, `1440-light-p01b-prompt-crop` | Summary: "Write **churn-summary.md** outside the project folder". Keep the full path only in the box. Scope line: "covers writes in **…/exports** until this conversation's Claude Code session ends". |
| DES-r5-03 | **should** | **Usage disagrees with itself about Claude Code.** The KPI says $0.086 API-equivalent, but "by model" draws `claude-code/…` at $0.00 with an empty bar, and "spend by day" leaves it out. The plan-limit row is text only. | `1440-dark-p11-usage-flyout`, `1440-light-p11-usage-flyout` | In "by model", show Claude Code's API-equivalent as a hatched or outline bar labelled "$0.086 API-eq.", so billed and not-billed spend read differently but both show. Give the 5-hour window a thin meter (accent fill, amber from 80%) like the context meter, with "resets 14:09" after it. |
| DES-r5-04 | **should** | **Blocked Claude Code states lead with a disabled button.** When Claude Code is signed out, too old or not installed, the filled "Use Claude Code" is still the strongest thing on the card, and in dark it looks almost enabled. The step that actually helps is a ghost button or plain text. | `sheet-i` (`1440-*-s-cc-old`, `-missing`), `1440-dark-c08-cc-signed-out` | While blocked, show the button as secondary (outline). Make "Check again" the primary, or add a primary "How to install" or "Update" link, the same way Ollama has "Install Ollama". Lower the disabled primary's opacity in dark to match light. |
| DES-r5-05 | nice | **Live and reloaded turns differ.** Live, each permissioned tool has both a tool row and a permission row, and the tool row sometimes comes first. After a reload, the two are merged. | `1440-dark-p07` (4 rows), `1440-light-p15` (2 rows), `1440-dark-p02b` | Render the live turn from the same merged model the reload uses: one row per tool, with the permission state as its right-hand label. |
| DES-r5-06 | nice | **Paths outside the project lose their file name.** The tool row shows `Write /tmp/claude-0/-home-use…`, so the name of the file being written is cut off. Separately, the top-bar spend ("<$0.001 today") has no hint that Claude Code turns are counted elsewhere. | `1440-dark-p02b`, `1440-dark-p09` | Truncate in the middle so the file name stays (`/tmp/…/exports/churn-summary.md`). When Claude Code is the agent, add "· $0.09 API-eq." to the top-bar spend tooltip. |
| DES-r5-07 | nice | **The check icon on long tool rows is squeezed.** On long rows the leading check shrinks to a 1–2 px sliver, so the row looks unmarked. | `zoom-row.png`, `1440-*-p10` (`ekara_propose_plan` row) | Add `flex-shrink: 0` to the icon in `.tool-line`, and let `.tool-in` and `.tool-out` take the shrink. |
| DES-r5-08 | nice | **The Read row's result preview is raw file text.** It shows "→ # %% [markdown] id=c0intro", which is the notebook's percent-format source. | `1440-dark-p02b` | For Read, show a size or line count ("→ 14 lines"), as the other tool rows do. |

## Carry-over from design-r4

Not re-scored here. The deferred nices (DES-r3-12, 13, 14, 16, and DES-r4-01, 02) are unchanged. DES-r3-13, about the busy per-turn footer, now matters more, because the Claude Code footer adds a second line (see Density).

## Release verdict

**PASS** at exactly the bar: average 4.00, nothing below 3, and direction 5.

Connect a model and the Claude Code surfaces are well designed in their states, honest about cost and trust, and clearly the same product as Night shift. The margin is zero, though. The Usage tab breaks at every width, and Usage contradicts itself about Claude Code's cost. A user on a Claude plan is likely to open that tab first. DES-r5-01 to 04 should be fixed before this goes out. They are small CSS and wording changes, and they would take the average to about 4.3.
