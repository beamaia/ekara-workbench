import { describe, expect, it } from "vitest";
import { applyCarriageReturns, parseAnsi, stripAnsi } from "./ansi";
import { diffLines, parseUnified } from "./diff";
import { extractPins, insertMention, mentionAt, mentionOptions } from "./mentions";
import { sumUsage, usageCsv } from "./usage";
import { formatBytes, formatDuration, formatNumber, formatTokens, formatUsd } from "./format";

describe("ansi", () => {
  it("parses colours, bold and resets", () => {
    expect(parseAnsi("\x1b[1;31mErr\x1b[0m ok")).toEqual([{ text: "Err", bold: true, fg: 1 }, { text: " ok" }]);
    expect(parseAnsi("\x1b[92mhi")).toEqual([{ text: "hi", fg: 10 }]);
    expect(parseAnsi("\x1b[38;5;4mx")).toEqual([{ text: "x", fg: 4 }]);
  });
  it("drops non-SGR escapes and applies carriage returns", () => {
    expect(stripAnsi("a\x1b[2Kb")).toBe("ab");
    expect(applyCarriageReturns("10%\r55%\r100%\ndone")).toBe("100%\ndone");
  });
});

describe("diff", () => {
  it("diffs lines", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([{ op: " ", text: "a" }, { op: "-", text: "b" }, { op: "+", text: "B" }, { op: " ", text: "c" }]);
    expect(diffLines("", "x")).toEqual([{ op: "+", text: "x" }]);
  });
  it("parses unified diffs", () => {
    expect(parseUnified("--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n")).toEqual([{ op: "@", text: "@@ -1 +1 @@" }, { op: "-", text: "x" }, { op: "+", text: "y" }]);
  });
});

describe("mentions", () => {
  const cells = [{ id: "c1a2b3c", kind: "python" as const, source: "orders = load()", meta: {} }, { id: "c7a8b9c", kind: "sql" as const, source: "select 1", meta: {} }];
  it("extracts pins", () => {
    expect(extractPins("why is @c1a2b3c.output odd vs @c7a8b9c and @run:r12? @c1a2b3c.output")).toEqual(["c1a2b3c.output", "c7a8b9c", "run:r12"]);
  });
  it("finds the mention at the caret and inserts a choice", () => {
    expect(mentionAt("look at @c1", 11)).toEqual({ start: 8, query: "c1" });
    expect(mentionAt("email a@b", 9)).toBeNull();
    expect(insertMention("look at @c1", 8, 11, "c1a2b3c.output")).toEqual({ text: "look at @c1a2b3c.output ", caret: 24 });
  });
  it("offers cells and outputs", () => {
    const o = mentionOptions(cells, (id) => id === "c1a2b3c", "");
    expect(o.map((x) => x.value)).toEqual(["c1a2b3c", "c1a2b3c.output", "c7a8b9c"]);
    expect(mentionOptions(cells, () => true, "sql").map((x) => x.value)).toEqual(["c7a8b9c", "c7a8b9c.output"]);
  });
});

describe("usage", () => {
  const rec = (src: "computed" | "reported", usd: number, input: number | null = 100) => ({ ts: "2026-12-28T10:00:00Z", feature: "chat", provider: "anthropic", model: "claude-opus-5-5", tokens: { input, cache_read: 1000, cache_write: 0, output: 20, thinking: 5 }, cost: { usd, source: src } });
  it("sums tokens and labels computed cost as estimated", () => {
    const t = sumUsage([rec("computed", 0.01), rec("computed", 0.02)]);
    expect(t).toMatchObject({ input: 200, cache_read: 2000, output: 40, thinking: 10, label: "estimated", models: ["anthropic/claude-opus-5-5"] });
    expect(t.usd).toBeCloseTo(0.03);
    expect(sumUsage([rec("computed", 0.01), rec("reported", 0.02)]).label).toBe("mixed");
    expect(sumUsage([rec("reported", 0.01, null)]).partial).toBe(true);
  });
  it("exports CSV", () => {
    expect(usageCsv([rec("reported", 0.5)]).split("\n")[1]).toBe("2026-12-28T10:00:00Z,chat,,anthropic,claude-opus-5-5,100,1000,0,20,5,0.5,reported");
  });
});

describe("format", () => {
  it("formats money, tokens, bytes and durations", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0004)).toBe("<$0.001");
    expect(formatUsd(0.0256)).toBe("$0.026");
    expect(formatUsd(1.5)).toBe("$1.50");
    expect(formatTokens(31200)).toBe("31k");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatBytes(88412)).toBe("86 KB");
    expect(formatDuration(0.123)).toBe("0.12s");
    expect(formatDuration(63)).toBe("1m 03s");
    expect(formatNumber("2024-02-26T00:00:00.000")).toBe("2024-02-26");
    expect(formatNumber("2024-02-26T13:45:00.000")).toBe("2024-02-26 13:45:00");
    expect(formatNumber("2024-02-26T13:45:00.250Z")).toBe("2024-02-26 13:45:00.250 UTC");
    expect(formatNumber("not a date")).toBe("not a date");
  });
});

import { contextOf } from "../components/chat/ContextMeter";
describe("context meter", () => {
  const rec = (extra = {}) => ({ ts: "", feature: "chat", provider: "anthropic", model: "claude-opus-5-5", tokens: { input: 1200, cache_read: 30000, cache_write: 0, output: 850, thinking: 400 }, cost: { usd: 0.02, source: "computed" as const }, ...extra });
  it("uses the reported context, else input + cache from the last call", () => {
    expect(contextOf([rec({ context: { used: 31200, window: 1000000 } })])).toEqual({ used: 31200, window: 1000000 });
    expect(contextOf([rec()])).toEqual({ used: 31200, window: 1000000 });
    expect(contextOf([{ ...rec(), provider: "mock", model: "ekara-mock" }])).toEqual({ used: 31200, window: undefined });
    expect(contextOf([])).toBeNull();
  });
});
