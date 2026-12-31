# Review round 6, data analyst: Claude Code driver and Connect a model

**Verdict: DON'T SHIP** (1 blocker, 3 major, 4 minor)

Branch `claude-code-driver` at aca25b7. Tested with the fake CLI (`core/tests/server/fake_claude.py`), a local mock for Anthropic, OpenAI-style and Ollama endpoints, and Playwright at 1440x900 and 1280x800, dark theme. No real API keys.

**Not tested:** the 2 real `claude` turns. Claude Code's auto mode blocked the script that would have driven them (reason given: "Undermining Oversight"), and I did not try another way. How a real model behaves, including whether it falls back to Bash after a denied Edit, is therefore untested.

## Blocker

### B1. Bash writes into notebooks with no proposal
Steps: with Claude Code connected and `churn.py` open, a turn runs `Bash`: `sed -i 's/^df = orders$/df = orders.dropna()/' churn.py && printf '\n# %% id=abc1234\nprint("added by bash")\n' >> churn.py`.

Evidence: no prompt and no proposal. Cell 2 changed to `df = orders.dropna()`, a new cell was appended, and the open notebook updated with 6 stale cells. In the same turn, `Edit churn.py`, `Write fresh.ipynb` and `Write report.py` were denied with "Ekara asks for a proposal instead", so the screen suggests notebooks are protected. The only trace is "1 file changed by this turn: churn.py" (and "No reviewer configured"). I found no undo in the turn.

This changes which rows every later figure is computed from. The design allows Bash and relies on the watcher (doc 08), but that does not keep the promise that notebook changes are proposals. Suggested fix: snapshot notebooks around Bash calls, and turn any change into a proposal (restore the file) or at least show a diff with Revert.

## Major

### M1. A wrong number gets a green "Verified" check
Steps: an answer cites one run several times: "US has 356,048.28 (cite), ... Germany is 999,999.00 (cite)".

Evidence: all five chips are green with a check and the same tooltip, "Verified: 356,048.28 appears in run 29bd8ca2...", including the chip next to 999,999.00 and next to a total the run never printed. The footer says "3 invalid" and the numbers have the amber underline, so the screen contradicts itself. In a second turn, "clean revenue is 1,195,000.00" (true value 1,195,852.45) also got a green chip.

Cause: `app/src/lib/citations.ts`, `segmentAnswer` takes `citations.find(x => x.marker === m[0])`. Markers for the same run are identical, so every chip gets the first verdict. Match them in order instead. The file is the same on `origin/main`, so this is not new in this branch, but Claude Code answers that cite one run several times hit it directly.

### M2. Bash deletes data and writes outside the project with no prompt and no notice
Steps: a turn runs `rm -f data/customers_backup.csv && echo x > ../outside/via-bash.txt && echo x > .ekara/via-bash.txt`.

Evidence: all three happened. No prompt, no "files changed" line, only a truncated Bash row. The same turn's `Write` outside the project did ask, so a user will reasonably expect Bash to ask too. `Write` cannot touch `.ekara/`, but Bash can. The backend report documents that Bash is not a sandbox; the UI and Connect screen do not say so.

### M3. A mistyped key overwrites the working one
Steps: connect Claude API with a good key. Reopen "Connect a model", paste a wrong key, "Save and test".

Evidence: "The key was refused" appears, but the stored key is already the wrong one (checked the tail of the test key file), the model is still `anthropic/claude-opus-5-5`, and the card still shows a green "key saved". The next turn would fail. Test the pasted key first and save it only if it passes.

## Minor

- **m1.** Each call you deny appears twice in the turn: one row "denied by you" and a second row "denied" (Write, Bash and WebFetch).
- **m2.** The reviewer step recommends a provider whose test just failed: OpenRouter failed with "Couldn't reach the provider", then showed as "key saved · recommended".
- **m3.** Claude Code "not installed" says "install it" with no link or command. Ollama has an "Install Ollama" button. A newcomer would get stuck here.
- **m4.** After a refused key, a first-time card also shows "key saved", which reads as success.

## What worked

- **Connect a model:** every card has clear needs and costs. Missing, too old, signed out and ready Claude Code states are distinct. Refused key, quota, unknown model, server error and network failure give understandable messages. Ollama lists the mock's models and connects. A newcomer with a key or a signed-in Claude Code can get set up alone.
- **Claude Code setup:** connected from the first-run screen in one click.
- **Permission prompts:** clear for outside writes, `curl | sh` and WebFetch. Focus starts on Deny, and the session scope is spelled out. `sudo rm -rf build` was refused.
- **Proposals:** nothing changed before acceptance. "Accept 2 of 3 & run" inserted only Clean and Churn by segment. The rejected filter cell was never written.
- **Numbers:** 12 duplicates, 37 nulls, US 356,048.28 and Enterprise churn 24.3% match independent pandas. Uncited and wrong figures are underlined (but see M1).
- **Cost and limits:** the footer shows "API-equivalent $0.012 (not billed by Ekara)". Usage shows $0.086 and 46k tokens for 7 completed fake turns, which adds up, with $0.00 billed. "5-hour 42% · resets 14:14" matches the fake's rate-limit event.
