import { RpcClient, resolveToken, websocketFactory } from "./client";
import { FakeBackend } from "./fake";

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
    fake = new FakeBackend({ latency: 40 });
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
