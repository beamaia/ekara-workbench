# 09 · Usage & cost

Requirements: UC-01–08, CX-03, AG-08. Designed for one person paying their own bills. That person is you.

## The usage record (UC-01)

Every provider call (agent turn, review, verifier, digest summary, document embedding) appends one record to `.ekara/events/usage.jsonl`:

```json
{"v": 1, "ts": "...", "actor": {...}, "feature": "chat|review|verify|summarize|embed|claude-code",
 "turn_id": "t-...", "run_id": null, "notebook": "analysis.py",
 "provider": "anthropic", "model": "claude-opus-5-5", "speed": "standard",
 "tokens": {"input": 1200, "cache_read": 30000, "cache_write": 0, "output": 850, "thinking": 400},
 "cost": {"usd": 0.0255, "source": "reported|computed|unpriced", "price_table": "2026-12-01"},
 "context": {"used": 31200, "window": 1000000}}
```

Rules:
- **Anthropic fields** map directly from `response.usage`: `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens`.
- **Thinking tokens** are a breakdown inside output. They are never added on top of it, so they aren't counted twice.
- **LiteLLM providers** report usage in OpenAI's shape, which maps to the same fields. Missing fields stay `null`, never 0.
- **Claude Code** reports through the result messages' `usage` and `modelUsage`, mapped the way T3's `ClaudeTurnTokenUsage` does it. Steered or aborted segments are summed, and the context window comes per model.
- **Local models** record tokens and wall time, with cost $0 and `source: "local"`.

## Dollars (UC-02)

1. If the provider reports a cost (OpenRouter, the Claude Code result), use it with `source: "reported"`.
2. Otherwise compute it from `prices.toml`, a bundled table: per model, $/MTok for input, cache read, cache write and output, plus speed multipliers. The source is `"computed"`.
   - Users can override any row in `~/.config/ekara/prices.toml`.
   - The bundled table carries its date, and the UI shows that date next to computed figures.
3. With no price available, the source is `"unpriced"` and the UI shows tokens only.

This follows T3's `usagePricing.ts`: reported cost wins, list price is the fallback, and the label always says which one was used.

## Where you see it

| Place | Shows |
|---|---|
| send button (CX-03 / UC-07) | estimated tokens and $ for this message, from `count_tokens` |
| each turn footer | tokens in, cached and out · $ (reported/estimated) · model |
| each review | the same, as a separate line, so review cost is visible |
| title bar | today's spend for this project. With a subscription, plan bars for the 5-hour and weekly windows (UC-04) |
| context meter (UC-06) | ring showing `used / window`, warning at 80% |
| Usage panel (UC-05) | stacked bars by day, by model, by feature. Table by notebook. CSV export |

## Budgets & warnings (AG-08, UC-07)

```toml
[budget]
per_turn_usd    = 1.00     # ask before a turn estimated above this
per_day_usd     = 10.00    # warn at 80%, block at 100% (override button)
per_project_usd = 50.00
```

- An expensive action asks first and shows its estimate: a large attachment, a whole-branch review, a long agent run.
- An agent run gets a token budget. With Anthropic models, the turn is sent with a task budget so the model paces itself, and the hard cap is enforced by the loop.

## Privacy (UC-03)

Usage records never leave `.ekara/` (NF-03). `ekara usage export --csv` writes them for a spreadsheet.

## Outside-Ekara Claude Code usage (UC-08, v2)

This is opt-in. Ekara reads the local Claude Code transcripts for this project directory, using the same parser approach as T3's `usageTranscriptReader`, and adds those records with `actor.kind = "claude-code-external"`.

## Open questions

- How to keep `prices.toml` fresh without network calls. Ship it with each release, add a "check for price updates" button that fetches a signed file, and show the table's date in the UI.
- Some providers report cache writes differently, for example 1-hour and 5-minute TTL tiers. Keep the raw provider usage in the record (`raw`), so it can be repriced later.
