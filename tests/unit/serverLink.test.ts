import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  CLOSE_REJECTED,
  CLOSE_REPLACED,
  EnrollError,
  MIN_SEND_MS,
  OK_TIMEOUT_MS,
  ServerLink,
  deviceSocketUrl,
  enroll,
  type LinkStatus,
  type ServerAct,
  type ServerAssign,
  type WSCtor,
} from "../../src/serverLink";

const CREDS = { id: "0123456789abcdef", secret: "s3cretS3cretS3cretS3cretS3cretS3cret_-1234", name: "kitchen" };
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";

class FakeWS {
  static all: FakeWS[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: string[] = [];
  closed: { code?: number } | null = null;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number) {
    this.closed = { code };
  }
  // test helpers
  open() {
    this.onopen?.({});
  }
  say(m: unknown) {
    this.onmessage?.({ data: typeof m === "string" ? m : JSON.stringify(m) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
  frames() {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  }
}

/** A manual clock and timer queue, so backoff and rate limits are exact. */
function clock() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(++id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (h: unknown) => void timers.delete(h as number),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    pending: () => timers.size,
    nextIn: () => Math.min(...[...timers.values()].map((t) => t.at - now)),
  };
}

function setup(random = () => 0.5) {
  const c = clock();
  const status: LinkStatus[] = [];
  const assigns: ServerAssign[] = [];
  const acts: ServerAct[] = [];
  const lost: string[] = [];
  const link = new ServerLink(
    CREDS,
    "wss://cams.example.org/ws/device",
    { onStatus: (s) => status.push(s), onAssign: (a) => assigns.push(a), onAct: (a) => acts.push(a), onLost: (w) => lost.push(w) },
    { WebSocket: FakeWS as unknown as WSCtor, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now, random },
  );
  const ws = () => FakeWS.all[FakeWS.all.length - 1]!;
  return { c, link, status, assigns, acts, lost, ws };
}

/** start, open, answer ok */
function connected(s: ReturnType<typeof setup>, ok: Record<string, unknown> = { name: "kitchen", rev: 1, checks: [] }) {
  s.link.start();
  s.ws().open();
  s.ws().say({ t: "ok", ...ok });
}

beforeEach(() => {
  FakeWS.all = [];
});

describe("deviceSocketUrl", () => {
  it("is wss on https and ws only on http", () => {
    expect(deviceSocketUrl({ protocol: "https:", host: "cams.example.org" })).toBe("wss://cams.example.org/ws/device");
    expect(deviceSocketUrl({ protocol: "http:", host: "127.0.0.1:8080" })).toBe("ws://127.0.0.1:8080/ws/device");
  });
});

describe("ServerLink handshake", () => {
  it("sends hello first, with id and secret, and is connected only after ok", () => {
    const s = setup();
    s.link.start();
    expect(s.status).toEqual(["connecting"]);
    expect(s.ws().url).toBe("wss://cams.example.org/ws/device");
    s.ws().open();
    expect(s.ws().frames()).toEqual([{ t: "hello", v: 1, id: CREDS.id, secret: CREDS.secret }]);
    expect(s.status).toEqual(["connecting"]);
    s.ws().say({ t: "ok", name: "porch", rev: 3, checks: [{ id: "c1", type: "motion" }] });
    expect(s.status).toEqual(["connecting", "connected"]);
    expect(s.assigns).toEqual([{ rev: 3, name: "porch", checks: [{ id: "c1", type: "motion" }] }]);
  });

  it("sends no state before ok, then the newest one right after it", () => {
    const s = setup();
    s.link.start();
    s.link.send({ n: 1 });
    s.ws().open();
    s.link.send({ n: 2 });
    expect(s.ws().frames().filter((f) => f.t === "state")).toEqual([]);
    s.ws().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    expect(s.ws().frames().filter((f) => f.t === "state")).toEqual([{ t: "state", cam: { n: 2 } }]);
  });

  it("gives up on a socket that never answers hello", () => {
    const s = setup();
    s.link.start();
    s.ws().open();
    s.c.advance(OK_TIMEOUT_MS + 1);
    expect(s.ws().closed).not.toBeNull();
  });

  it("applies later assign frames, ignores junk and frames before ok", () => {
    const s = setup();
    s.link.start();
    s.ws().open();
    s.ws().say({ t: "assign", rev: 9, checks: [] }); // before ok
    expect(s.assigns).toEqual([]);
    s.ws().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    s.ws().say("not json");
    s.ws().say({ t: "mystery" });
    s.ws().say({ t: "assign", rev: 2, checks: [{ id: "z", type: "zone" }] });
    s.ws().say({ t: "assign", checks: [] }); // no rev
    expect(s.assigns.map((a) => a.rev)).toEqual([1, 2]);
    s.ws().say({ t: "assign", name: "pantry", rev: 2, checks: [] }); // renamed on the open line
    expect(s.assigns.at(-1)?.name).toBe("pantry");
  });
});

describe("ServerLink state frames", () => {
  it("sends only when the state changed", () => {
    const s = setup();
    connected(s);
    s.link.send({ n: 1 });
    s.c.advance(MIN_SEND_MS);
    s.link.send({ n: 1 });
    s.c.advance(MIN_SEND_MS);
    s.link.send({ n: 2 });
    expect(s.ws().frames().filter((f) => f.t === "state")).toEqual([
      { t: "state", cam: { n: 1 } },
      { t: "state", cam: { n: 2 } },
    ]);
  });

  it("sends at most about five a second, and the newest wins", () => {
    const s = setup();
    connected(s);
    s.link.send({ n: 0 });
    for (let i = 1; i <= 10; i++) s.link.send({ n: i }); // a burst inside one interval
    expect(s.ws().frames().filter((f) => f.t === "state")).toEqual([{ t: "state", cam: { n: 0 } }]);
    s.c.advance(MIN_SEND_MS);
    expect(s.ws().frames().filter((f) => f.t === "state")).toEqual([
      { t: "state", cam: { n: 0 } },
      { t: "state", cam: { n: 10 } },
    ]);
    s.c.advance(10 * MIN_SEND_MS);
    expect(s.ws().frames().filter((f) => f.t === "state")).toHaveLength(2);
  });

  it("resends the full state on a new socket", () => {
    const s = setup();
    connected(s);
    s.link.send({ n: 1 });
    s.ws().drop();
    s.c.advance(BACKOFF_MAX_MS);
    const second = s.ws();
    second.open();
    second.say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    expect(second.frames().filter((f) => f.t === "state")).toEqual([{ t: "state", cam: { n: 1 } }]);
  });
});

describe("ServerLink reconnects", () => {
  it("backs off 1 s, 2 s, 4 s ... up to 30 s, with jitter, and resets after ok", () => {
    const s = setup(() => 0.5); // jitter factor exactly 1
    s.link.start();
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      s.ws().drop();
      delays.push(s.c.nextIn());
      s.c.advance(delays[delays.length - 1]!);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    s.ws().open();
    s.ws().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    s.ws().drop();
    expect(s.c.nextIn()).toBe(1000);
    expect(s.status.at(-1)).toBe("offline");
  });

  it("jitter stays inside 0.8x..1.2x and never above the cap", () => {
    for (const r of [0, 1]) {
      const s = setup(() => r);
      s.link.start();
      s.ws().drop();
      const d = s.c.nextIn();
      expect(d).toBeGreaterThanOrEqual(800);
      expect(d).toBeLessThanOrEqual(1200);
    }
    const s = setup(() => 1);
    s.link.start();
    for (let i = 0; i < 12; i++) {
      s.ws().drop();
      expect(s.c.nextIn()).toBeLessThanOrEqual(BACKOFF_MAX_MS);
      s.c.advance(BACKOFF_MAX_MS);
    }
  });

  it("goes connecting again when the retry starts", () => {
    const s = setup();
    connected(s);
    s.ws().drop();
    expect(s.status.at(-1)).toBe("offline");
    s.c.advance(2000);
    expect(s.status.at(-1)).toBe("connecting");
    expect(FakeWS.all).toHaveLength(2);
  });

  it("stop() ends everything: no reconnect, socket closed", () => {
    const s = setup();
    connected(s);
    const first = s.ws();
    s.link.stop();
    expect(first.closed).not.toBeNull();
    first.drop();
    s.c.advance(BACKOFF_MAX_MS * 2);
    expect(FakeWS.all).toHaveLength(1);
    expect(s.c.pending()).toBe(0);
  });

  it("can be restarted after stop (React strict mode)", () => {
    const s = setup();
    s.link.start();
    s.link.stop();
    s.link.start();
    expect(FakeWS.all).toHaveLength(2);
    s.ws().open();
    expect(s.ws().frames()[0]).toMatchObject({ t: "hello" });
  });
});

describe("ServerLink final closes", () => {
  it("4401: credentials rejected, reported once, never reconnects", () => {
    const s = setup();
    s.link.start();
    s.ws().open();
    s.ws().drop(CLOSE_REJECTED);
    expect(s.lost).toEqual(["rejected"]);
    s.c.advance(BACKOFF_MAX_MS * 3);
    expect(FakeWS.all).toHaveLength(1);
    expect(s.status).toEqual(["connecting"]); // no "offline" blip
  });

  it("revoked frame: reported, socket closed, never reconnects", () => {
    const s = setup();
    connected(s);
    const ws = s.ws();
    ws.say({ t: "revoked" });
    expect(s.lost).toEqual(["revoked"]);
    expect(ws.closed).not.toBeNull();
    ws.drop(1000);
    s.c.advance(BACKOFF_MAX_MS * 3);
    expect(FakeWS.all).toHaveLength(1);
    expect(s.lost).toEqual(["revoked"]);
  });

  it("4409: replaced by another tab, reported, never reconnects (or the two tabs would kick each other forever)", () => {
    const s = setup();
    connected(s);
    s.ws().drop(CLOSE_REPLACED);
    expect(s.lost).toEqual(["replaced"]);
    s.c.advance(BACKOFF_MAX_MS * 3);
    expect(FakeWS.all).toHaveLength(1);
    expect(s.c.pending()).toBe(0);
  });

  it("any other close code reconnects", () => {
    for (const code of [1000, 1001, 1006, 1011, 4000, 4408]) {
      FakeWS.all = [];
      const s = setup();
      connected(s);
      s.ws().drop(code);
      expect(s.lost).toEqual([]);
      s.c.advance(BACKOFF_MAX_MS);
      expect(FakeWS.all).toHaveLength(2);
    }
  });
});

describe("enroll", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

  it("posts the token with the CSRF header and returns the credentials", async () => {
    const f = reply(200, CREDS);
    await expect(enroll(TOKEN, f as unknown as typeof fetch)).resolves.toEqual(CREDS);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/enroll");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-CamHub": "1", "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ token: TOKEN });
    expect(init.credentials).toBe("same-origin");
  });

  it("surfaces the server's message for a bad, used or expired link", async () => {
    const f = reply(403, { error: "this link was already used or has expired" });
    await expect(enroll(TOKEN, f as unknown as typeof fetch)).rejects.toMatchObject({ status: 403, message: "this link was already used or has expired" });
  });

  it("explains a throttled request and a refusal without a body", async () => {
    await expect(enroll(TOKEN, reply(429, {}) as unknown as typeof fetch)).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/429/) });
    const noBody = vi.fn(async () => new Response("", { status: 500 }));
    await expect(enroll(TOKEN, noBody as unknown as typeof fetch)).rejects.toBeInstanceOf(EnrollError);
  });

  it("reports an unreachable server as status 0", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("network down");
    });
    await expect(enroll(TOKEN, f as unknown as typeof fetch)).rejects.toMatchObject({ status: 0 });
  });

  it("refuses an answer that is not credentials", async () => {
    await expect(enroll(TOKEN, reply(200, { id: "x" }) as unknown as typeof fetch)).rejects.toBeInstanceOf(EnrollError);
  });
});

describe("alerts, areas and photos", () => {
  it("says whether alerts take photos, and passes on what camhub asks for", () => {
    const s = setup();
    connected(s, { name: "porch", rev: 1, checks: [], photos: true });
    expect(s.assigns[0]!.photos).toBe(true);
    s.ws().say({ t: "act", beep: true, say: "x".repeat(200), photo: "../etc", other: 1 });
    s.ws().say({ t: "act", photo: "0123456789abcdef" });
    expect(s.acts).toEqual([{ beep: true, say: "x".repeat(80) }, { photo: "0123456789abcdef" }]);
  });

  it("ignores requests before camhub has accepted the phone", () => {
    const s = setup();
    s.link.start();
    s.ws().open();
    s.ws().say({ t: "act", beep: true });
    expect(s.acts).toEqual([]);
  });

  it("keeps drawn areas until connected, then sends the newest once", () => {
    const s = setup();
    s.link.start();
    s.ws().open();
    s.link.sendAreas([{ id: "zone1" }]);
    s.link.sendAreas([{ id: "zone2" }]);
    s.link.sendPhoto("0123456789abcdef", "QUJD"); // no connection: not sent, not kept
    expect(s.ws().frames().map((f) => f.t)).toEqual(["hello"]);
    s.ws().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    expect(s.ws().frames().slice(1)).toEqual([{ t: "areas", checks: [{ id: "zone2" }] }]);
    s.link.sendPhoto("0123456789abcdef", "QUJD");
    expect(s.ws().frames().at(-1)).toEqual({ t: "photo", id: "0123456789abcdef", jpeg: "QUJD" });
  });
});
