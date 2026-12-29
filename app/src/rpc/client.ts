import type { EventName, Events, MethodName, ParamsOf, ResultOf } from "./types";

/** The minimal WebSocket surface the client uses; the fake backend implements it in memory. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = () => SocketLike;

export type ConnStatus = "connecting" | "open" | "reconnecting" | "closed" | "unauthorized";

/** WebSocket close code the server uses for a missing or wrong token. */
export const CLOSE_UNAUTHORIZED = 4401;

export class RpcError extends Error {
  code: number;
  data?: { kind?: string; [k: string]: unknown };
  constructor(code: number, message: string, data?: RpcError["data"]) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export const DISCONNECTED = -32001;
export const TIMEOUT = -32002;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
  method: string;
}

export interface ClientOptions {
  reconnect?: boolean;
  /** Backoff schedule in ms; the last value repeats. */
  backoff?: number[];
  timeoutMs?: number;
}

type AnyHandler = (method: string, params: unknown) => void;

export class RpcClient {
  private socket: SocketLike | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private queue: string[] = [];
  private handlers = new Map<string, Set<(p: unknown) => void>>();
  private anyHandlers = new Set<AnyHandler>();
  private statusHandlers = new Set<(s: ConnStatus, reconnected: boolean) => void>();
  private attempts = 0;
  private everOpened = false;
  private closedByUser = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  status: ConnStatus = "connecting";
  private factory: SocketFactory;
  private opts: Required<ClientOptions>;

  constructor(factory: SocketFactory, opts: ClientOptions = {}) {
    this.factory = factory;
    this.opts = { reconnect: true, backoff: [250, 500, 1000, 2000, 4000, 8000], timeoutMs: 0, ...opts };
  }

  connect(): void {
    this.closedByUser = false;
    this.open();
  }

  private open() {
    this.setStatus(this.everOpened ? "reconnecting" : "connecting");
    let s: SocketLike;
    try {
      s = this.factory();
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = s;
    s.onopen = () => {
      const reconnected = this.everOpened;
      this.everOpened = true;
      this.attempts = 0;
      this.setStatus("open", reconnected);
      const q = this.queue;
      this.queue = [];
      for (const m of q) s.send(m);
    };
    s.onmessage = (ev) => this.handleMessage(ev.data);
    s.onerror = () => {};
    s.onclose = (ev) => {
      if (this.socket !== s) return;
      this.socket = null;
      this.failPending();
      if (ev?.code === CLOSE_UNAUTHORIZED) {
        // A wrong token will not get better by retrying.
        this.closedByUser = true;
        this.queue = [];
        this.setStatus("unauthorized");
      } else if (this.closedByUser || !this.opts.reconnect) this.setStatus("closed");
      else this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.closedByUser) return;
    this.setStatus("reconnecting");
    const b = this.opts.backoff;
    const delay = b[Math.min(this.attempts, b.length - 1)];
    this.attempts++;
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private failPending() {
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new RpcError(DISCONNECTED, `connection lost during ${p.method}`));
      this.pending.delete(id);
    }
  }

  private setStatus(s: ConnStatus, reconnected = false) {
    this.status = s;
    for (const h of this.statusHandlers) h(s, reconnected);
  }

  private handleMessage(raw: string) {
    let msg: { id?: number | string | null; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: RpcError["data"] } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.id !== null && (msg.result !== undefined || msg.error !== undefined)) {
      const id = Number(msg.id);
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message, msg.error.data));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      for (const h of this.anyHandlers) h(msg.method, msg.params);
      const set = this.handlers.get(msg.method);
      if (set) for (const h of set) h(msg.params);
    }
  }

  call<M extends MethodName>(method: M, ...args: ParamsOf<M> extends undefined | Record<string, never> ? [params?: ParamsOf<M>] : [params: ParamsOf<M>]): Promise<ResultOf<M>> {
    const id = this.nextId++;
    const params = args[0] ?? {};
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise<ResultOf<M>>((resolve, reject) => {
      const p: Pending = { resolve: resolve as (v: unknown) => void, reject, method };
      if (this.opts.timeoutMs > 0)
        p.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new RpcError(TIMEOUT, `${method} timed out`));
        }, this.opts.timeoutMs);
      this.pending.set(id, p);
      if (this.socket && this.status === "open") this.socket.send(payload);
      else if (this.closedByUser) {
        this.pending.delete(id);
        reject(new RpcError(DISCONNECTED, "client closed"));
      } else this.queue.push(payload);
    });
  }

  on<E extends EventName>(event: E, fn: (params: Events[E]) => void): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(fn as (p: unknown) => void);
    return () => set!.delete(fn as (p: unknown) => void);
  }

  onAny(fn: AnyHandler): () => void {
    this.anyHandlers.add(fn);
    return () => this.anyHandlers.delete(fn);
  }

  onStatus(fn: (s: ConnStatus, reconnected: boolean) => void): () => void {
    this.statusHandlers.add(fn);
    return () => this.statusHandlers.delete(fn);
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const s = this.socket;
    this.socket = null;
    this.failPending();
    for (const q of this.queue) void q;
    this.queue = [];
    s?.close();
    this.setStatus("closed");
  }
}

const TOKEN_KEY = "ekara.token";

/** Reads `?token=` from the URL, keeps it in sessionStorage and strips it from the address bar. */
export function resolveToken(loc: Location = window.location, storage: Storage = window.sessionStorage, history: History | null = window.history): string | null {
  const url = new URL(loc.href);
  const t = url.searchParams.get("token");
  if (t) {
    storage.setItem(TOKEN_KEY, t);
    url.searchParams.delete("token");
    try {
      history?.replaceState(history.state, "", url.pathname + (url.search ? url.search : "") + url.hash);
    } catch {
      /* ignore */
    }
    return t;
  }
  return storage.getItem(TOKEN_KEY);
}

export function websocketFactory(token: string | null, loc: Location = window.location): SocketFactory {
  const proto = loc.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${loc.host}/rpc${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  return () => new WebSocket(url) as unknown as SocketLike;
}

/** URL for an output media file (v0.2 image-ref): relative /media URLs get the access token. */
export function mediaUrl(url: string, storage: Storage | null = typeof sessionStorage !== "undefined" ? sessionStorage : null): string {
  if (/^(data:|blob:|https?:)/.test(url)) return url;
  const token = storage?.getItem(TOKEN_KEY);
  if (!token) return url;
  return url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token);
}

/** v0.3: a project file served by the core at /raw/<path>?token= (inline for images, PDF and text). */
export function rawUrl(path: string, storage: Storage | null = typeof sessionStorage !== "undefined" ? sessionStorage : null): string {
  return mediaUrl("/raw/" + path.split("/").map(encodeURIComponent).join("/"), storage);
}
