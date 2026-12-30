import { describe, expect, it } from "vitest";
import { applyCarriageReturns, parseAnsi, stripAnsi } from "./ansi";
import { diffLines, parseUnified } from "./diff";
import { extractPins, insertMention, mentionAt, mentionOptions } from "./mentions";
import { sumUsage, usageCsv } from "./usage";
import { columnFormat, columnGroups, isDescribeIndex, formatBytes, formatDateTime, formatDuration, formatGridValue, formatNumber, formatStat, formatTokens, formatUsd } from "./format";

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
    // One convention per column (DES-r2-04), at natural precision (DA-rc-01).
    const g = columnFormat([1142, 120431]);
    expect(g).toEqual({ group: true, decimals: 0, exp: false });
    expect(formatGridValue(1142, { fmt: g })).toBe("1,142");
    expect(formatGridValue(1142, { fmt: columnFormat([1142, 9]) })).toBe("1142");
    expect(formatGridValue(100023, { id: true, fmt: g })).toBe("100023");
    const money = columnFormat([0.1, 0.05, 0]);
    expect([0.1, 0.05, 0].map((v) => formatGridValue(v, { fmt: money }))).toEqual(["0.10", "0.05", "0.00"]);
    expect(formatGridValue(85.28106)).toBe("85.28106");
    expect(formatGridValue(12345.678, { fmt: columnFormat([12345.678, 3]) })).toBe("12,345.678");
    expect(columnFormat([1e-7, 2]).exp).toBe(true);
    expect(formatGridValue(1e-7, { fmt: columnFormat([1e-7, 2]) })).toBe("1.000e-7");
    // describe() frames: compact, but never fewer integer digits.
    const d = columnFormat([4800, 102400.5, 100001, 1385.7934]);
    expect(formatGridValue(4800, { describe: true, fmt: d })).toBe("4,800");
    expect(formatGridValue(100001, { describe: true, fmt: d })).toBe("100,001");
    expect(formatGridValue(102400.5, { describe: true, fmt: d })).toBe("102,401");
    expect(formatGridValue(1385.7934, { describe: true, fmt: d })).toBe("1,386");
    expect(formatGridValue(85.28106, { describe: true, fmt: columnFormat([85.28106]) })).toBe("85.28");
    expect(isDescribeIndex(["count", "mean", "std", "min", "25%", "50%", "75%", "max"])).toBe(true);
    expect(isDescribeIndex(["count", "unique", "top", "freq"])).toBe(true);
    expect(isDescribeIndex(["DE", "FR", "IT"])).toBe(false);
    expect(isDescribeIndex(["min", "max", "mean"])).toBe(false);
    expect(columnGroups([1, 2, 9999])).toBe(false);
    expect(columnGroups([1, "x", 10000])).toBe(true);
    // Profile tiles keep every integer digit (DA-rc-05).
    expect(formatStat(66.178583)).toBe("66.18");
    expect(formatStat(4105)).toBe("4105");
    expect(formatStat(12345.678)).toBe("12,345.68");
    expect(formatStat(1234567.89)).toBe("1,234,567.89");
    expect(formatStat(5.78341)).toBe("5.783");
    expect(formatStat(0.000123456)).toBe("0.0001235");
    expect(formatDateTime("2026-12-29T20:20:44")).toBe("2026-12-29 20:20:44");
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

import { histQuantile } from "./profile";
describe("histQuantile (DES-r1-10)", () => {
  it("interpolates within the bin", () => {
    const h = { bins: [0, 10, 20, 30, 40], counts: [10, 10, 10, 10] };
    expect(histQuantile(h, 0.5)).toBe(20);
    expect(histQuantile(h, 0.25)).toBe(10);
    expect(histQuantile(h, 0.125)).toBe(5);
    expect(histQuantile(undefined, 0.5)).toBeUndefined();
    expect(histQuantile({ bins: [0, 1], counts: [0] }, 0.5)).toBeUndefined();
  });
});

import { shortenKernelPaths } from "./ansi";
describe("shortenKernelPaths (DES-r1-21)", () => {
  it("rewrites scratch paths, Cell In[n] and site-packages prefixes", () => {
    const w = "/tmp/x/proj/.ekara/scratch/083959944667/ipykernel_24056/1129119459.py:5: UserWarning: discount";
    expect(shortenKernelPaths(w)).toEqual([{ tag: "cell:5", raw: "/tmp/x/proj/.ekara/scratch/083959944667/ipykernel_24056/1129119459.py:5" }, ": UserWarning: discount"]);
    expect(shortenKernelPaths("Cell In[25], line 1", "cerr001")).toEqual([{ tag: "cell cerr001, line 1", raw: "Cell In[25], line 1" }]);
    expect(shortenKernelPaths("File /home/u/.venv/lib/python3.13/site-packages/pandas/core/frame.py:4330")).toEqual(["File ", { tag: "site-packages/", raw: "/home/u/.venv/lib/python3.13/site-packages/" }, "pandas/core/frame.py:4330"]);
    expect(shortenKernelPaths("plain text")).toEqual(["plain text"]);
  });
});

import { movePathProblem } from "./format";
describe("movePathProblem (DES-r1-20)", () => {
  it("flags absolute paths and paths above the root", () => {
    expect(movePathProblem("outputs/a.png")).toBeNull();
    expect(movePathProblem("a/../b.png")).toBeNull();
    expect(movePathProblem("../outside.png")).toMatch(/leaves the project/);
    expect(movePathProblem("a/../../x")).toMatch(/leaves the project/);
    expect(movePathProblem("/etc/x")).toMatch(/relative/);
    expect(movePathProblem("")).toBeNull();
  });
});

import { joinCellRefs } from "./ansi";
describe("joinCellRefs (DES-r2-05)", () => {
  it("joins IPython's coloured Cell In[n] runs so the rewrite sees one phrase", () => {
    const raw = "\x1b[0;32mCell\x1b[0m\x1b[0;32m In[8], line 1\x1b[0m\n----> 1 x";
    const joined = joinCellRefs(raw);
    expect(joined).toBe("\x1b[0;32mCell In[8], line 1\x1b[0m\n----> 1 x");
    const span = parseAnsi(joined).find((s) => s.text.includes("Cell In"))!;
    expect(shortenKernelPaths(span.text, "cell cerr001 (#9)")).toEqual([{ tag: "cell cerr001 (#9), line 1", raw: "Cell In[8], line 1" }]);
    expect(joinCellRefs("plain Cell In[2], line 3")).toBe("plain Cell In[2], line 3");
  });
});
