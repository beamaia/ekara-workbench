import { describe, expect, it } from "vitest";
import type { Cell, RunSummary } from "../rpc/types";
import { sectionRun } from "../components/chat/PlanView";

const run = (status: RunSummary["status"]) => ({ run_id: "r" + status, status } as RunSummary);

describe("DA-r5c minor 2: a plan card after a restart", () => {
  const cells: Cell[] = [
    { id: "h", kind: "markdown", source: "## Explore", meta: {} },
    { id: "c1", kind: "python", source: "x", meta: {} }, { id: "c2", kind: "python", source: "y", meta: {} },
  ];
  it("sections whose cells ran before the restart read 'ran in an earlier session', not 'not run'", () => {
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "never_run", c2: "never_run" }, { c1: run("ok"), c2: run("ok") }))
      .toEqual({ tone: "earlier", text: "ran in an earlier session" });
  });
  it("an earlier run that failed says so", () => {
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "never_run", c2: "never_run" }, { c1: run("ok"), c2: run("error") }))
      .toEqual({ tone: "error", text: "error in an earlier session" });
  });
  it("a cell with no stored run is still not run", () => {
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "never_run", c2: "never_run" }, { c1: run("ok") }))
      .toEqual({ tone: "partial", text: "1 of 2 cells ran" });
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "never_run", c2: "never_run" })).toEqual({ tone: "never_run", text: "2 cells not run" });
  });
  it("this session's own state wins", () => {
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "ok", c2: "ok" }, { c1: run("ok"), c2: run("ok") })).toEqual({ tone: "ok", text: "ran" });
    expect(sectionRun(["h", "c1", "c2"], cells, { c1: "error", c2: "never_run" }, { c2: run("ok") })).toMatchObject({ tone: "error", text: "error" });
  });
});
