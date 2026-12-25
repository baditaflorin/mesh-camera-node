/**
 * The phone's side of `camhub serve` (go-camera-mesh/SERVER.md): one-time enrollment over HTTPS, then a
 * WebSocket that carries this phone's state up and its check assignments down. No React and no
 * globals: the WebSocket constructor, fetch and timers are injected so it can be tested.
 */

import { parseCreds, type ServerCreds } from "./serverMode";

export class EnrollError extends Error {
  /** HTTP status, or 0 when the server could not be reached. */
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "EnrollError";
    this.status = status;
  }
}

/** Exchanges the one-time token from the invite link for this phone's id and secret. */
export async function enroll(token: string, fetchFn: typeof fetch = fetch): Promise<ServerCreds> {
  let res: Response;
  try {
    res = await fetchFn("/api/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CamHub": "1" },
      body: JSON.stringify({ token }),
      credentials: "same-origin",
    });
  } catch {
    throw new EnrollError("Could not reach the server. Check the connection and reload this page.", 0);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = typeof (body as { error?: unknown } | null)?.error === "string" ? (body as { error: string }).error : "";
    throw new EnrollError(msg.slice(0, 200) || `The server refused this link (${res.status}).`, res.status);
  }
  const creds = parseCreds(body);
  if (!creds) throw new EnrollError("The server's answer was not understood.", res.status);
  return creds;
}

export type LinkStatus = "connecting" | "connected" | "offline";

/** An assignment from the server: what to watch, at a revision, and whether alerts take photos. */
export type ServerAssign = { rev: number; checks: unknown; name?: string; photos?: boolean };

/** Something the server asks this phone to do when an alert rule fires. */
export type ServerAct = { say?: string; beep?: boolean; photo?: string };

const PHOTO_ID_RE = /^[0-9a-f]{16}$/;

export type LinkHandlers = {
  onStatus: (s: LinkStatus) => void;
  onAssign: (a: ServerAssign) => void;
  onAct?: (a: ServerAct) => void;
  /**
   * The link ended for good. `rejected` (bad id or secret) and `revoked` (the owner removed the phone) mean
   * the credentials are dead. `replaced` means the same phone connected again elsewhere (another tab): the
   * credentials stay valid, but this socket must not reconnect or the two tabs would kick each other forever.
   */
  onLost: (why: "rejected" | "revoked" | "replaced") => void;
};

type WS = {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  readonly readyState?: number;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
};
export type WSCtor = new (url: string) => WS;

export type LinkDeps = {
  WebSocket?: WSCtor;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  now?: () => number;
  random?: () => number;
};

/** The server closes with this code when the id or secret is wrong or the phone was revoked. */
export const CLOSE_REJECTED = 4401;
/** The server closes the OLDER socket with this code when the same phone connects a second time. */
export const CLOSE_REPLACED = 4409;
export const MIN_SEND_MS = 200; // at most about 5 state frames a second
export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
export const OK_TIMEOUT_MS = 10_000; // the server answers hello at once; a silent socket is dropped
const MAX_FRAME = 256 * 1024;

export function deviceSocketUrl(loc: Pick<Location, "protocol" | "host">): string {
  return `${loc.protocol === "http:" ? "ws" : "wss"}://${loc.host}/ws/device`;
}

export class ServerLink {
  private readonly creds: ServerCreds;
  private readonly h: LinkHandlers;
  private readonly url: string;
  private readonly WS: WSCtor;
  private readonly setT: (fn: () => void, ms: number) => unknown;
  private readonly clearT: (h: unknown) => void;
  private readonly now: () => number;
  private readonly random: () => number;

  private ws: WS | null = null;
  private running = false;
  private ready = false; // `ok` received on this socket
  private attempt = 0;
  private reconnectTimer: unknown = null;
  private okTimer: unknown = null;
  private sendTimer: unknown = null;
  private lastSentAt = -Infinity;
  private pending: string | null = null; // the newest state, as JSON
  private sent: string | null = null; // what this socket last carried
  private areas: string | null = null; // areas drawn while there was no connection

  constructor(creds: ServerCreds, url: string, handlers: LinkHandlers, deps: LinkDeps = {}) {
    this.creds = creds;
    this.url = url;
    this.h = handlers;
    this.WS = deps.WebSocket ?? (WebSocket as unknown as WSCtor);
    this.setT = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearT = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
  }

  /** Connects (and keeps reconnecting) until stop() or a final rejection. Safe to call twice. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.teardown();
  }

  /** Offers the newest state. It is sent when the socket is ready, at most ~5 times a second, and only if it changed. */
  send(cam: unknown): void {
    this.pending = JSON.stringify(cam);
    this.flush();
  }

  private connect(): void {
    this.reconnectTimer = null;
    if (!this.running) return;
    this.h.onStatus("connecting");
    let ws: WS;
    try {
      ws = new this.WS(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.ready = false;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(JSON.stringify({ t: "hello", v: 1, id: this.creds.id, secret: this.creds.secret }));
      this.okTimer = this.setT(() => {
        if (this.ws === ws && !this.ready) ws.close(4000, "no answer");
      }, OK_TIMEOUT_MS);
    };
    ws.onmessage = (ev) => {
      if (this.ws === ws) this.onFrame(ev.data);
    };
    ws.onerror = () => {
      /* a close always follows; handled there */
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      this.clearTimers();
      if (!this.running) return;
      if (ev.code === CLOSE_REJECTED) {
        this.running = false;
        this.h.onLost("rejected");
        return;
      }
      if (ev.code === CLOSE_REPLACED) {
        this.running = false;
        this.h.onLost("replaced");
        return;
      }
      this.h.onStatus("offline");
      this.scheduleReconnect();
    };
  }

  private onFrame(data: unknown): void {
    if (typeof data !== "string" || data.length > MAX_FRAME) return;
    let m: { t?: unknown; rev?: unknown; checks?: unknown; name?: unknown; photos?: unknown; say?: unknown; beep?: unknown; photo?: unknown };
    try {
      m = JSON.parse(data) as typeof m;
    } catch {
      return;
    }
    if (typeof m !== "object" || m === null) return;
    const assignment = (rev: number): ServerAssign => ({
      rev,
      checks: m.checks,
      ...(typeof m.name === "string" ? { name: m.name } : {}),
      ...(typeof m.photos === "boolean" ? { photos: m.photos } : {}),
    });
    switch (m.t) {
      case "ok": {
        if (this.ready) return;
        this.ready = true;
        this.attempt = 0;
        if (this.okTimer !== null) this.clearT(this.okTimer);
        this.okTimer = null;
        this.h.onStatus("connected");
        if (typeof m.rev === "number") this.h.onAssign(assignment(m.rev));
        this.flushAreas();
        this.sent = null; // a new socket: say everything again
        this.flush();
        return;
      }
      case "assign":
        if (this.ready && typeof m.rev === "number") this.h.onAssign(assignment(m.rev));
        return;
      case "act":
        if (!this.ready) return;
        this.h.onAct?.({
          ...(typeof m.say === "string" && m.say ? { say: m.say.slice(0, 80) } : {}),
          ...(m.beep === true ? { beep: true } : {}),
          ...(typeof m.photo === "string" && PHOTO_ID_RE.test(m.photo) ? { photo: m.photo } : {}),
        });
        return;
      case "revoked":
        this.running = false;
        this.teardown();
        this.h.onLost("revoked");
        return;
    }
  }

  /** Keeps the areas and lines drawn on this phone at the server, now or as soon as it is connected. */
  sendAreas(checks: unknown[]): void {
    this.areas = JSON.stringify(checks);
    this.flushAreas();
  }

  /** Sends the picture the server asked for. Without a connection it is simply not sent. */
  sendPhoto(id: string, jpegBase64: string): void {
    if (this.open()) this.ws?.send(JSON.stringify({ t: "photo", id, jpeg: jpegBase64 }));
  }

  private open(): boolean {
    // closing already, the close event not yet here: nothing should go into it
    return this.ready && !!this.ws && (this.ws.readyState === undefined || this.ws.readyState === 1);
  }

  private flushAreas(): void {
    if (this.areas === null || !this.open()) return;
    this.ws?.send(`{"t":"areas","checks":${this.areas}}`);
    this.areas = null;
  }

  private flush(): void {
    if (!this.ready || !this.ws || this.pending === null || this.pending === this.sent) return;
    if (!this.open()) return; // the next socket says everything again
    const wait = this.lastSentAt + MIN_SEND_MS - this.now();
    if (wait > 0) {
      if (this.sendTimer === null) {
        this.sendTimer = this.setT(() => {
          this.sendTimer = null;
          this.flush();
        }, wait);
      }
      return;
    }
    const json = this.pending;
    this.ws.send(`{"t":"state","cam":${json}}`);
    this.sent = json;
    this.lastSentAt = this.now();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer !== null) return;
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.attempt);
    this.attempt = Math.min(this.attempt + 1, 10);
    const delay = Math.min(BACKOFF_MAX_MS, Math.round(base * (0.8 + 0.4 * this.random())));
    this.reconnectTimer = this.setT(() => this.connect(), delay);
  }

  private clearTimers(): void {
    for (const t of [this.reconnectTimer, this.okTimer, this.sendTimer]) if (t !== null) this.clearT(t);
    this.reconnectTimer = this.okTimer = this.sendTimer = null;
  }

  private teardown(): void {
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    if (ws) {
      try {
        ws.close(1000, "bye");
      } catch {
        /* already closed */
      }
    }
  }
}
