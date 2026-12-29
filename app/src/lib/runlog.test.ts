import { describe, expect, it } from "vitest";
import { buildRunLog } from "./runlog";
import { emptyData, reduce, restoreTurn, type Data } from "../store/reducers";

const turnSummary = (turn_id: string, started_at: string, calls: [string, string][]) => ({
  turn_id, kind: "user", message: "q", status: "ok" as const, answer: "a", started_at,
  tool_calls: calls.map(([id, at]) => ({ tool_call_id: id, name: "cell_read_output", input: {}, status: "done" as const, result_summary: "ok", started_at: at })),
});

describe("buildRunLog (DA-r2-02)", () => {
  it("shows each tool call once even when history and live events both describe it", () => {
    let d: Data = emptyData();
    d = restoreTurn(d, { thread_id: "th" }, "a.py", turnSummary("t1", "2026-12-28T05:36:00Z", [["mock_tool_1", "2026-12-28T05:36:01Z"]]));
    // The same call arrives live again (reconnect, or a second history load).
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "mock_tool_1", name: "cell_read_output", input: {}, status: "done", result_summary: "ok" });
    d = restoreTurn(d, { thread_id: "th" }, "a.py", turnSummary("t1", "2026-12-28T05:36:00Z", [["mock_tool_1", "2026-12-28T05:36:01Z"]]));
    const log = buildRunLog([], d.turns, [...d.turnOrder, ...d.turnOrder], []);
    expect(log.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(log[0].ts).toBe("2026-12-28T05:36:01Z");
  });

  it("keeps calls with the same id in different turns apart, in time order", () => {
    let d: Data = emptyData();
    d = restoreTurn(d, { thread_id: "th" }, "a.py", turnSummary("t1", "2026-12-28T05:36:00Z", [["mock_tool_1", "2026-12-28T05:36:01Z"]]));
    d = restoreTurn(d, { thread_id: "th" }, "a.py", turnSummary("t2", "2026-12-28T05:40:00Z", [["mock_tool_1", "2026-12-28T05:40:01Z"]]));
    const runs = [{ run_id: "r1", cell_id: "c1", status: "ok" as const, started_at: "2026-12-28T05:37:00Z", duration_s: 1, actor: { kind: "user" as const } }];
    const log = buildRunLog(runs, d.turns, d.turnOrder, []);
    expect(log.map((i) => i.key)).toEqual(["tool:t2:mock_tool_1", "run:r1", "tool:t1:mock_tool_1"]);
  });
});
