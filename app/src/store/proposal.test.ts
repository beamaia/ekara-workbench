import { describe, expect, it } from "vitest";
import { FakeBackend } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp } from "./app";

const wait = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("one proposal, one draft (T8, MLE-r2-03, CV-r2-07)", () => {
  it("Accept & run sends the shared draft wherever it was edited, and remembers the edit", async () => {
    const be = new FakeBackend();
    const c = new RpcClient(be.factory());
    c.connect();
    const s = useApp.getState();
    s.init(c);
    await useApp.getState().boot();
    await useApp.getState().sendMessage("what is in orders?");
    await wait(() => Object.keys(useApp.getState().proposals).length > 0);
    const id = Object.keys(useApp.getState().proposals)[0];
    const original = useApp.getState().proposals[id].cells[0].source;
    // Edit "on the notebook card" (both views read the same store entry).
    useApp.getState().editProposal(id, ["orders.head(3)"]);
    expect(useApp.getState().proposals[id].draft).toEqual(["orders.head(3)"]);
    // Accept "on the chat card".
    await useApp.getState().acceptProposal(id, true);
    const accept = be.log.filter((x) => x.method === "proposal.accept").at(-1)!;
    expect(accept.params).toMatchObject({ proposal_id: id, run: true, edits: [{ index: 0, source: "orders.head(3)" }] });
    const p = useApp.getState().proposals[id];
    expect(p.status).toBe("accepted");
    expect(p.draft).toBeUndefined();
    expect(p.acceptedSources).toEqual(["orders.head(3)"]);
    const nb = useApp.getState().notebooks["analysis.py"];
    expect(nb.cells.find((x) => x.id === p.acceptedCellIds![0])!.source).toBe("orders.head(3)");
    expect(original).not.toBe("orders.head(3)");
  });

  it("an unedited accept sends no edits", async () => {
    const be = new FakeBackend();
    const c = new RpcClient(be.factory());
    c.connect();
    useApp.setState({ proposals: {}, turns: {}, turnOrder: [] });
    useApp.getState().init(c);
    await useApp.getState().boot();
    await useApp.getState().sendMessage("again");
    await wait(() => Object.values(useApp.getState().proposals).some((p) => p.status === "pending"));
    const id = Object.values(useApp.getState().proposals).find((p) => p.status === "pending")!.proposal_id;
    useApp.getState().editProposal(id, useApp.getState().proposals[id].cells.map((x) => x.source));
    await useApp.getState().acceptProposal(id, false);
    const accept = be.log.filter((x) => x.method === "proposal.accept").at(-1)!;
    expect((accept.params as { edits?: unknown }).edits).toBeUndefined();
    expect(useApp.getState().proposals[id].acceptedSources).toBeUndefined();
  });
});
