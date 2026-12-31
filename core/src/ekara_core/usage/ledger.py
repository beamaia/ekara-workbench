"""The usage ledger: `.ekara/events/usage.jsonl`, one record per provider call.

Cost source, in order (doc 09):
- `reported`: the provider reported a cost (OpenRouter).
- `local`: a local model (Ollama, a localhost base_url, the mock is priced instead).
- `computed`: from the bundled `prices.toml` or the user's override.
- `unpriced`: no price known; the UI shows tokens only.
- `api_equivalent` (v0.8): Claude Code reported what the turn would cost at API prices.
  Ekara bills nothing for it (`billed: false`); it is kept out of spend totals and
  budgets and shown as "API-equivalent $X (not billed by Ekara)". Never estimated.
Thinking tokens are part of output and never added on top of it.
"""

from __future__ import annotations

import csv
import io
import threading
import tomllib
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ekara_core._fsutil import atomic_write_text
from ekara_core.errors import InvalidParams
from ekara_core.project.runs import append_jsonl, read_jsonl

if TYPE_CHECKING:
    from ekara_core.project.service import ProjectService

TOKEN_KEYS = ("input", "cache_read", "cache_write", "output", "thinking")
BUNDLED = Path(__file__).with_name("prices.toml")


def load_prices() -> tuple[dict[str, dict[str, float]], str]:
    """Bundled rows, overridden row by row by the user's prices.toml."""
    from ekara_core.agent.keys import config_dir

    data = tomllib.loads(BUNDLED.read_text(encoding="utf-8"))
    date = str(data.pop("meta", {}).get("date", ""))
    rows = {k: v for k, v in data.items() if isinstance(v, dict)}
    user = config_dir() / "prices.toml"
    try:
        extra = tomllib.loads(user.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        extra = {}
    extra.pop("meta", None)
    for k, v in extra.items():
        if isinstance(v, dict):
            rows[k] = {**rows.get(k, {}), **v}
            date = f"{date}+user" if "+user" not in date else date
    return rows, date


def compute_cost(row: dict[str, float], tokens: dict[str, int | None]) -> float:
    inp = float(row.get("input", 0.0))
    out = float(row.get("output", 0.0))
    cr = float(row.get("cache_read", inp * 0.1))
    cw = float(row.get("cache_write", inp * 1.25))

    def t(k: str) -> int:
        return int(tokens.get(k) or 0)

    usd = (t("input") * inp + t("cache_read") * cr + t("cache_write") * cw + t("output") * out) / 1e6
    return round(usd, 8)


def _billed(r: dict[str, Any]) -> bool:
    """Whether a record's cost is money spent through Ekara's providers."""
    return (r.get("cost") or {}).get("billed") is not False


class UsageLedger:
    def __init__(self, service: ProjectService) -> None:
        self.service = service
        self.path = service.state_dir / "events" / "usage.jsonl"
        self.exports = service.state_dir / "exports"
        self._lock = threading.Lock()
        self._records: list[dict[str, Any]] = read_jsonl(self.path)

    def price(self, provider: str, model: str) -> tuple[dict[str, float] | None, str]:
        rows, date = load_prices()
        return rows.get(f"{provider}/{model}"), date

    def record(
        self,
        *,
        feature: str,
        provider: str,
        model: str,
        tokens: dict[str, int | None],
        actor: dict,
        turn_id: str | None = None,
        notebook: str | None = None,
        reported_usd: float | None = None,
        local: bool = False,
        raw: dict | None = None,
        duration_s: float | None = None,
        api_equivalent_usd: float | None = None,
        context_window: int | None = None,
        context_used: int | None = None,
    ) -> dict[str, Any]:
        tokens = {k: tokens.get(k) for k in TOKEN_KEYS}
        if provider == "claude-code":
            # The window comes from the CLI, or the same model's row in the price table;
            # the price table is never used for a Claude Code cost.
            known, _ = self.price("anthropic", model)
            row = {"context_window": context_window or (known or {}).get("context_window")}
            usd = api_equivalent_usd
            if isinstance(usd, (int, float)) and not isinstance(usd, bool):
                usd = round(float(usd), 8)
                cost = {"usd": usd, "source": "api_equivalent", "billed": False,
                        "label": f"API-equivalent ${usd:.4f} (not billed by Ekara)"}
            else:
                cost = {"usd": None, "source": "unpriced", "billed": False,
                        "label": "cost not reported by Claude Code"}
        else:
            row, date = self.price(provider, model)
            if reported_usd is not None:
                cost = {"usd": round(float(reported_usd), 8), "source": "reported"}
            elif row is not None:
                cost = {"usd": compute_cost(row, tokens), "source": "computed", "price_table": date}
            elif local:
                cost = {"usd": 0.0, "source": "local"}
            else:
                cost = {"usd": None, "source": "unpriced"}
        rec: dict[str, Any] = {
            "v": 1,
            "ts": datetime.now(UTC).isoformat(timespec="milliseconds"),
            "actor": actor,
            "feature": feature,
            "turn_id": turn_id,
            "notebook": notebook,
            "provider": provider,
            "model": model,
            "tokens": tokens,
            "cost": cost,
        }
        # Context meter (UC-06): tokens this call sent, against the model's window.
        sent = [tokens.get(k) for k in ("input", "cache_read", "cache_write")]
        window = row.get("context_window") if row else None
        used = None if all(t is None for t in sent) else sum(int(t or 0) for t in sent)
        if provider == "claude-code":
            used = context_used  # its tokens add up a whole turn: only the last call counts
        rec["context"] = {
            "used": used,
            "window": int(window) if isinstance(window, (int, float)) else None,
        }
        if duration_s is not None:
            rec["duration_s"] = round(duration_s, 3)
        if raw:
            rec["raw"] = raw
        with self._lock:
            append_jsonl(self.path, rec)
            self._records.append(rec)
        self.service.bus.emit("usage.recorded", {"record": rec})
        return rec

    def records(self, days: float | None = None) -> list[dict[str, Any]]:
        with self._lock:
            recs = list(self._records)
        if days is None:
            return recs
        cutoff = (datetime.now(UTC) - timedelta(days=days)).isoformat()
        return [r for r in recs if str(r.get("ts", "")) >= cutoff]

    def for_turn(self, turn_id: str) -> list[dict[str, Any]]:
        return [r for r in self.records() if r.get("turn_id") == turn_id]

    def today_usd(self) -> float:
        today = datetime.now(UTC).date().isoformat()
        return sum(
            (r.get("cost", {}).get("usd") or 0.0)
            for r in self.records()
            if str(r.get("ts", "")).startswith(today) and _billed(r)
        )

    def summary(self, days: float | None = None) -> dict[str, Any]:
        if days is not None and (
            not isinstance(days, (int, float)) or isinstance(days, bool) or days <= 0
        ):
            raise InvalidParams("days must be a positive number")
        recs = self.records(days)
        groups: dict[str, dict[str, dict[str, Any]]] = {
            "day": {}, "model": {}, "feature": {}, "notebook": {}
        }

        def add(kind: str, key: str, r: dict[str, Any]) -> None:
            g = groups[kind].setdefault(key, {kind: key, "usd": 0.0, "calls": 0,
                                               "tokens": dict.fromkeys(TOKEN_KEYS, 0),
                                               "unpriced_calls": 0, "api_equivalent_usd": 0.0})
            g["calls"] += 1
            usd = r.get("cost", {}).get("usd")
            if usd is None:
                g["unpriced_calls"] += 1
            elif not _billed(r):
                g["api_equivalent_usd"] = round(g["api_equivalent_usd"] + usd, 8)
            else:
                g["usd"] = round(g["usd"] + usd, 8)
            for k in TOKEN_KEYS:
                g["tokens"][k] += int((r.get("tokens") or {}).get(k) or 0)

        total = 0.0
        api_eq = 0.0
        sources: dict[str, int] = defaultdict(int)
        for r in recs:
            add("day", str(r.get("ts", ""))[:10], r)
            add("model", f"{r.get('provider')}/{r.get('model')}", r)
            add("feature", str(r.get("feature")), r)
            add("notebook", str(r.get("notebook") or ""), r)
            if _billed(r):
                total += r.get("cost", {}).get("usd") or 0.0
            else:
                api_eq += r.get("cost", {}).get("usd") or 0.0
            sources[r.get("cost", {}).get("source", "unpriced")] += 1
        _, date = load_prices()
        return {
            "total_usd": round(total, 8),
            "api_equivalent_usd": round(api_eq, 8),
            "by_day": sorted(groups["day"].values(), key=lambda g: g["day"]),
            "by_model": sorted(groups["model"].values(), key=lambda g: -g["usd"]),
            "by_feature": sorted(groups["feature"].values(), key=lambda g: -g["usd"]),
            "by_notebook": sorted(groups["notebook"].values(), key=lambda g: -g["usd"]),
            "sources": dict(sources),
            "price_table": date,
            "records": list(reversed(recs))[:1000],
        }

    def export_csv(self) -> str:
        recs = self.records()
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["ts", "feature", "turn_id", "notebook", "provider", "model", *TOKEN_KEYS,
                    "usd", "cost_source", "actor"])
        for r in recs:
            t = r.get("tokens") or {}
            c = r.get("cost") or {}
            a = r.get("actor") or {}
            w.writerow([r.get("ts"), r.get("feature"), r.get("turn_id") or "",
                        r.get("notebook") or "", r.get("provider"), r.get("model"),
                        *["" if t.get(k) is None else t.get(k) for k in TOKEN_KEYS],
                        "" if c.get("usd") is None else c.get("usd"), c.get("source"),
                        a.get("kind", "")])
        name = f"usage-{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}.csv"
        path = self.exports / name
        atomic_write_text(path, buf.getvalue())
        return path.relative_to(self.service.root).as_posix()
