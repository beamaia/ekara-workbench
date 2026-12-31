import { RpcClient, resolveToken, websocketFactory } from "./client";
import { FakeBackend, type CcScenario } from "./fake";

export * from "./types";
export { RpcClient, RpcError } from "./client";

let client: RpcClient | null = null;
let fake: FakeBackend | null = null;

export function isFakeMode(loc: Location = window.location): boolean {
  return new URLSearchParams(loc.search).get("fake") === "1";
}

/** The app-wide client: the real WebSocket, or the in-memory fake behind `?fake=1`. */
export function getClient(): RpcClient {
  if (client) return client;
  if (isFakeMode()) {
    // ?cc=missing|old|signed_out plays a Claude Code install that isn't usable (v0.8); default: ready.
    const cc = new URLSearchParams(window.location.search).get("cc") as CcScenario | null;
    fake = new FakeBackend({ latency: 40, cc: cc ?? undefined });
    (window as unknown as { __ekaraFake?: FakeBackend }).__ekaraFake = fake;
    client = new RpcClient(fake.factory());
  } else {
    client = new RpcClient(websocketFactory(resolveToken()));
  }
  client.connect();
  return client;
}

/** Tests inject their own client. */
export function setClient(c: RpcClient | null) {
  client = c;
}
