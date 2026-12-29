import { describe, expect, it, vi } from "vitest";
import { DISCONNECTED, RpcClient, RpcError, mediaUrl, rawUrl, resolveToken, type SocketLike } from "./client";
import { FakeBackend } from "./fake";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function setup(opts = {}) {
  const be = new FakeBackend({ latency: 0 });
  const c = new RpcClient(be.factory(), { backoff: [5], ...opts });
  c.connect();
  return { be, c };
}

describe("RpcClient", () => {
  it("queues requests until the socket opens, then resolves them", async () => {
    const { c } = setup();
    expect(c.status).toBe("connecting");
    const hello = await c.call("server.hello");
    expect(hello.project.name).toBe("churn-study");
    expect(hello.notebooks).toContain("analysis.py");
    expect(c.status).toBe("open");
  });

  it("maps JSON-RPC errors to RpcError with code and data.kind", async () => {
    const { c } = setup();
    const err = await c.call("notebook.open", { path: "missing.py" }).catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err.code).toBe(-32000);
    expect(err.data.kind).toBe("not_found");
  });

  it("delivers notifications to typed and catch-all handlers", async () => {
    const { c } = setup();
    const view = await c.call("notebook.open", { path: "analysis.py" });
    const started = vi.fn();
    const any = vi.fn();
    const off = c.on("cell.started", started);
    c.onAny(any);
    await c.call("cell.run", { path: "analysis.py", ids: [view.cells[1].id] });
    await tick(10);
    expect(started).toHaveBeenCalledWith(expect.objectContaining({ path: "analysis.py", id: view.cells[1].id }));
    expect(any.mock.calls.map((x) => x[0])).toEqual(expect.arrayContaining(["cell.queued", "cell.started", "cell.output", "cell.finished", "kernel.status"]));
    off();
    await c.call("cell.run", { path: "analysis.py", ids: [view.cells[1].id] });
    await tick(10);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("rejects in-flight calls on disconnect and reconnects automatically", async () => {
    const { be, c } = setup();
    await c.call("server.hello");
    const statuses: [string, boolean][] = [];
    c.onStatus((s, re) => statuses.push([s, re]));
    // A request whose reply never comes, because the connection drops first.
    const orig = be.methods["project.notebooks"];
    be.methods["project.notebooks"] = () => new Promise(() => {});
    const inflight = c.call("project.notebooks");
    await tick();
    be.dropConnections();
    const err = await inflight.catch((e) => e);
    expect(err.code).toBe(DISCONNECTED);
    be.methods["project.notebooks"] = orig;
    await tick(20);
    expect(c.status).toBe("open");
    expect(statuses).toContainEqual(["reconnecting", false]);
    expect(statuses).toContainEqual(["open", true]);
    expect(await c.call("project.notebooks")).toContain("analysis.py");
  });

  it("sends requests made while reconnecting once the socket is back", async () => {
    const { be, c } = setup();
    await c.call("server.hello");
    be.dropConnections();
    const p = c.call("project.notebooks");
    expect(await p).toContain("analysis.py");
  });

  it("stops reconnecting after close()", async () => {
    const { c } = setup();
    await c.call("server.hello");
    c.close();
    expect(c.status).toBe("closed");
    await expect(c.call("server.hello")).rejects.toMatchObject({ code: DISCONNECTED });
  });

  it("stops retrying when the server rejects the token (close 4401)", async () => {
    let made = 0;
    let sock!: SocketLike;
    const c = new RpcClient(() => {
      made++;
      sock = { send: () => {}, close: () => {}, onopen: null, onclose: null, onmessage: null, onerror: null };
      setTimeout(() => sock.onclose?.({ code: 4401 }), 0);
      return sock;
    }, { backoff: [1] });
    c.connect();
    const p = c.call("server.hello");
    await expect(p).rejects.toMatchObject({ code: DISCONNECTED });
    await tick(20);
    expect(c.status).toBe("unauthorized");
    expect(made).toBe(1);
  });

  it("ignores malformed frames and unknown response ids", async () => {
    let sock!: SocketLike;
    const c = new RpcClient(() => {
      sock = { send: () => {}, close: () => {}, onopen: null, onclose: null, onmessage: null, onerror: null };
      setTimeout(() => sock.onopen?.(), 0);
      return sock;
    });
    c.connect();
    await tick();
    expect(() => sock.onmessage?.({ data: "{not json" })).not.toThrow();
    expect(() => sock.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: 999, result: 1 }) })).not.toThrow();
  });
});

describe("resolveToken", () => {
  it("reads ?token=, stores it in sessionStorage and strips it from the URL", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as Storage;
    const replace = vi.fn();
    const t = resolveToken({ href: "http://127.0.0.1:8765/?token=abc123&fake=0" } as Location, storage, { state: null, replaceState: replace } as unknown as History);
    expect(t).toBe("abc123");
    expect(store.get("ekara.token")).toBe("abc123");
    expect(replace).toHaveBeenCalledWith(null, "", "/?fake=0");
    // Later loads without the query param fall back to sessionStorage.
    expect(resolveToken({ href: "http://127.0.0.1:8765/" } as Location, storage, null)).toBe("abc123");
  });
});

describe("mediaUrl", () => {
  it("adds the token to /media URLs and leaves data URLs alone", () => {
    const storage = { getItem: () => "tok 1" } as unknown as Storage;
    expect(mediaUrl("/media/r1/0.png", storage)).toBe("/media/r1/0.png?token=tok%201");
    expect(mediaUrl("data:image/png;base64,xx", storage)).toBe("data:image/png;base64,xx");
    expect(rawUrl("reports/q 1/fig#2.png", storage)).toBe("/raw/reports/q%201/fig%232.png?token=tok%201");
  });
});
