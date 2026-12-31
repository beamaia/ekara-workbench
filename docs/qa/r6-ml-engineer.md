# QA round 6: ML engineer (Claude Code driver, Connect a model)

**Verdict: DON'T SHIP**

Branch `claude-code-driver`, HEAD aca25b7, real core, Chromium 1440x900, dark theme. Task: churn model (5,001 rows), confusion matrix, seed change.

Claude Code was the fake CLI for most checks, plus 2 short turns with the real, already signed-in CLI (sonnet, API-equivalent $0.45 in total). Provider errors came from a local mock endpoint. No real keys.

**Counts: 1 blocker, 1 major, 5 minor.**

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r6-ml-engineer/shots/`.

## Blocker

### MLE-r6-01: Bash writes a notebook with no proposal and no prompt
- Steps: connect Claude Code (fake CLI). The agent runs `sed -i 's/random_state=42/random_state=7/' train.py`, then appends a `# %%` cell with `printf ... >> train.py`.
- Expected: denied and steered to a proposal, like the `Edit` call in the same project.
- Actual: both commands run. The open notebook changes and gains a cell. The new cell has no agent marker, and the edited cell still shows the user icon. "Run all" would run agent-written code as yours. The only traces are the two Bash rows and "1 file changed by this turn · train.py · No reviewer configured". `.ekara/trash/` held no earlier version.
- Cause: `agent/claude_code/policy.py` checks notebooks for Write/Edit/MultiEdit/NotebookEdit only. Bash is allowed unless it matches the deny or approval lists.
- Mitigation seen: asked to edit the line itself, the real sonnet refused ("Using a shell command would bypass that review, so I won't"). So it depends on the model's choice, not on Ekara.
- Suggested direction: after a tool call, detect a changed notebook and either revert it into a proposal, or at least stamp the cells as agent-written and offer a restore. Matching command strings alone will miss cases.
- Screenshot: `15-bash.png`.

## Major

### MLE-r6-02: a wrong number gets the green "Verified" chip of another number
- Steps: one answer cites two figures to the same run: "over 1001 test rows ⟦run:X⟧. True negatives: 999 ⟦run:X⟧". The output is `[[440, 113], [260, 188]] 1001`.
- Expected: the chip after 999 reads as not verified.
- Actual: both chips show ✓. The one after 999 says "Verified: 1001 appears in run …". The core is right: the turn record has `valid: false` for 999, and the footer says "1 invalid". 999 itself keeps an amber underline, so the screen contradicts itself. In the other order, a correct figure would be shown as invalid.
- Cause: `app/src/lib/citations.ts` line 23 looks up citations with `x.marker === m[0]`, which returns the first citation for that run. It should match by occurrence. This affects every provider, not only Claude Code, and several figures from one run is the normal case.
- Screenshot: `13-accepted.png`.

## Minor
1. Code literals are counted as "uncited numbers". The real model's answers had `42` and `7` only inside backticks, and the footer said "2 uncited".
2. The agent can only add cells. "Change the seed" gave a second copy of the split and fit, and the user has to edit or delete the old cell by hand.
3. After a refused key, the card still says "key saved" (`02-bad-1.png`).
4. In "Connect a reviewer model", the Claude API card comes first even when the agent is Anthropic. "Test and use" there would set a same-family reviewer under the text "Pick a model from another family" (`05-add.png`).
5. The model menu offers `ollama/qwen3-coder:14b` when the only installed model is `qwen3:14b` (`07-menu.png`).

## What worked well
- **Connect a model:** a newcomer can get set up without help. Claude Code is one click. Auth, quota and unknown-model errors are in plain words with the key masked. Signed-out and too-old states say what to run. Ollama shows its models after "Check again".
- **Direct notebook `Edit`:** denied, with "Direct write to train.py denied → proposed instead". The file was unchanged.
- **Proposals:** one accepted and run, one rejected, both handled correctly. The confusion matrix matches scikit-learn outside Ekara (`[[440,113],[260,188]]`).
- **Real CLI:** it proposed a cell, cited 0.6274 correctly, said plainly it did not yet have the new figure, and changed nothing on disk.
- **Permission prompts:** clear about the tool, the full path or command, and what "for this session" covers. Outside-project write, WebFetch and `curl | sh` asked. `sudo` was denied.
- **Cost and limits:** "API-equivalent … not billed" in the turn and in Usage, with "today" at $0.00. The real plan window showed as "7-day 83% · resets Jan 4".

Not tested: the light theme, Stop during a Claude Code turn, plans from Claude Code, and the other providers' key forms.
