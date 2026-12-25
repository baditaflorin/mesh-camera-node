import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerApp } from "../../src/ServerApp";
import { ENROLL_KEY, SRV_KEY } from "../../src/serverMode";
import { NOT_REGISTERED, REMOVED, REPLACED } from "../../src/useServerLink";

const CREDS = { id: "0123456789abcdef", secret: "s3cretS3cretS3cretS3cretS3cretS3cret_-1234", name: "kitchen" };
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";

class FakeWS {
  static all: FakeWS[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d) as Record<string, unknown>);
  }
  close() {}
  open() {
    act(() => this.onopen?.({}));
  }
  say(m: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(m) }));
  }
  drop(code: number) {
    act(() => this.onclose?.({ code }));
  }
}

const lastWs = () => FakeWS.all[FakeWS.all.length - 1]!;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  FakeWS.all = [];
  window.history.replaceState(null, "", "/?sim=1"); // simulated detector: no camera needed
  vi.stubGlobal("WebSocket", FakeWS);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ServerApp", () => {
  it("says so when the phone has no registration and no link, and opens no socket", () => {
    render(<ServerApp />);
    expect(screen.getByText(NOT_REGISTERED)).toBeInTheDocument();
    expect(FakeWS.all).toHaveLength(0);
  });

  it("trades the link's token for credentials, stores them, and connects to the same host", async () => {
    sessionStorage.setItem(ENROLL_KEY, TOKEN);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(CREDS), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ServerApp />);
    await waitFor(() => expect(FakeWS.all).toHaveLength(1));
    expect(lastWs().url).toBe(`ws://${window.location.host}/ws/device`);
    expect(JSON.parse(localStorage.getItem(SRV_KEY)!)).toEqual(CREDS);
    expect(sessionStorage.getItem(ENROLL_KEY)).toBeNull(); // spent
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("kitchen");
  });

  it("lets a newly opened link replace what the phone was before", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify({ ...CREDS, name: "hall" }));
    sessionStorage.setItem(ENROLL_KEY, TOKEN);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(CREDS), { status: 200 })));
    render(<ServerApp />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("kitchen"));
    expect(JSON.parse(localStorage.getItem(SRV_KEY)!)).toEqual(CREDS);
  });

  it("keeps being the camera it was when the new link does not work", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    sessionStorage.setItem(ENROLL_KEY, TOKEN);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "this link was already used or has expired" }), { status: 403 })));
    render(<ServerApp />);
    await waitFor(() => expect(FakeWS.all).toHaveLength(1));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("kitchen");
    expect(screen.getByText("this link was already used or has expired")).toBeInTheDocument();
  });

  it("shows the server's reason when the link is bad, and forgets the spent token", async () => {
    sessionStorage.setItem(ENROLL_KEY, TOKEN);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "this link was already used or has expired" }), { status: 403 })));
    render(<ServerApp />);
    expect(await screen.findByText("this link was already used or has expired")).toBeInTheDocument();
    expect(sessionStorage.getItem(ENROLL_KEY)).toBeNull();
    expect(localStorage.getItem(SRV_KEY)).toBeNull();
    expect(FakeWS.all).toHaveLength(0);
  });

  it("keeps the token when the server could not be reached, so a reload can retry", async () => {
    sessionStorage.setItem(ENROLL_KEY, TOKEN);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("down"))));
    render(<ServerApp />);
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    expect(sessionStorage.getItem(ENROLL_KEY)).toBe(TOKEN);
  });

  it("a reload with stored credentials goes straight to the socket and says hello", () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    expect(FakeWS.all).toHaveLength(1);
    lastWs().open();
    expect(lastWs().sent[0]).toEqual({ t: "hello", v: 1, id: CREDS.id, secret: CREDS.secret });
    expect(screen.getByText("Connecting to your camhub…")).toBeInTheDocument();
  });

  it("uses the server's name and checks, reports state under that name, and shows the link status", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    lastWs().open();
    lastWs().say({ t: "ok", name: "porch", rev: 4, checks: [{ id: "m1", type: "motion" }] });
    expect(await screen.findByText("Connected to your camhub")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("porch");
    expect(screen.getByText("Looks for: movement")).toBeInTheDocument(); // the assigned check replaced the default
    expect(JSON.parse(localStorage.getItem(SRV_KEY)!).name).toBe("porch");
    // The state published before `ok` carried the stored name; the next one (within the 5/s guard) is the server's.
    type Sent = { t: string; cam: { name: string; role: string; v: number; checks: Array<{ id: string }> } };
    const states = () => lastWs().sent.filter((f) => f.t === "state") as unknown as Sent[];
    await waitFor(() => expect(states().at(-1)?.cam.name).toBe("porch"), { timeout: 3000 });
    expect(states().at(-1)!.cam).toMatchObject({ v: 1, role: "camera" });
    expect(states().at(-1)!.cam.checks.map((c) => c.id)).toEqual(["m1"]);
    // no name field to edit: the name is only text
    expect(screen.queryByLabelText("name")).toBeNull();
  });

  it("an empty assignment means the default presence check", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    lastWs().open();
    lastWs().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    expect(await screen.findByText("Looks for: a person")).toBeInTheDocument();
  });

  it("applies a later assign frame", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    lastWs().open();
    lastWs().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    lastWs().say({ t: "assign", rev: 2, checks: [{ id: "l1", type: "lights" }] });
    expect(await screen.findByText("lights")).toBeInTheDocument();
  });

  it("4401: forgets the credentials and says the phone was removed", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    lastWs().open();
    lastWs().drop(4401);
    expect(await screen.findByText(REMOVED)).toBeInTheDocument();
    expect(localStorage.getItem(SRV_KEY)).toBeNull();
    expect(FakeWS.all).toHaveLength(1);
  });

  it("a revoked frame does the same", async () => {
    localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
    render(<ServerApp />);
    lastWs().open();
    lastWs().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
    lastWs().say({ t: "revoked" });
    expect(await screen.findByText(REMOVED)).toBeInTheDocument();
    expect(localStorage.getItem(SRV_KEY)).toBeNull();
  });

  it("4409: says the camera is open in another tab, keeps the credentials, does not reconnect", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      localStorage.setItem(SRV_KEY, JSON.stringify(CREDS));
      render(<ServerApp />);
      lastWs().open();
      lastWs().say({ t: "ok", name: "kitchen", rev: 1, checks: [] });
      lastWs().drop(4409);
      expect(await screen.findByText(REPLACED)).toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem(SRV_KEY)!)).toMatchObject({ id: CREDS.id, secret: CREDS.secret });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(FakeWS.all).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
