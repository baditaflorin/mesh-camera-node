import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ENROLL_KEY,
  SRV_KEY,
  blockCrossOriginFetch,
  captureEnrollToken,
  clearEnrollToken,
  clearServerCreds,
  parseCreds,
  readEnrollToken,
  readServerCreds,
  saveServerCreds,
  serverMode,
  splitEnrollHash,
} from "../../src/serverMode";

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
}

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const CREDS = { id: "0123456789abcdef", secret: "s3cretS3cretS3cretS3cretS3cretS3cret_-1234", name: "kitchen" };

describe("serverMode", () => {
  afterEach(() => {
    document.head.innerHTML = "";
  });

  it("is off without the marker and on with it", () => {
    expect(serverMode()).toBe(false);
    document.head.innerHTML = '<meta name="camhub-server" content="1">';
    expect(serverMode()).toBe(true);
  });

  it("needs content=1", () => {
    document.head.innerHTML = '<meta name="camhub-server" content="0">';
    expect(serverMode()).toBe(false);
    document.head.innerHTML = '<meta name="camhub-server">';
    expect(serverMode()).toBe(false);
  });
});

describe("enroll token capture", () => {
  it("splits the token out and keeps the rest of the hash", () => {
    expect(splitEnrollHash(`#enroll=${TOKEN}`)).toEqual({ token: TOKEN, rest: "" });
    expect(splitEnrollHash(`#sim=1&enroll=${TOKEN}`)).toEqual({ token: TOKEN, rest: "sim=1" });
    expect(splitEnrollHash("#sim=1")).toEqual({ token: null, rest: "sim=1" });
    expect(splitEnrollHash("")).toEqual({ token: null, rest: "" });
  });

  it("refuses a token that does not look like one, but still removes the parameter", () => {
    expect(splitEnrollHash("#enroll=short")).toEqual({ token: null, rest: "" });
    expect(splitEnrollHash("#enroll=<script>alert(1)</script>")).toEqual({ token: null, rest: "" });
  });

  it("removes the token from the address bar and parks it in session storage", () => {
    const session = memory();
    const replaceState = vi.fn();
    captureEnrollToken({ hash: `#enroll=${TOKEN}`, pathname: "/mesh-camera-node/", search: "?a=1" }, { replaceState }, session);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/mesh-camera-node/?a=1");
    expect(readEnrollToken(session)).toBe(TOKEN);
  });

  it("keeps other hash parameters", () => {
    const replaceState = vi.fn();
    captureEnrollToken({ hash: `#enroll=${TOKEN}&sim=1`, pathname: "/p", search: "" }, { replaceState }, memory());
    expect(replaceState).toHaveBeenCalledWith(null, "", "/p#sim=1");
  });

  it("does nothing when there is no enroll parameter", () => {
    const session = memory();
    const replaceState = vi.fn();
    captureEnrollToken({ hash: "#sim=1", pathname: "/p", search: "" }, { replaceState }, session);
    captureEnrollToken({ hash: "", pathname: "/p", search: "" }, { replaceState }, session);
    expect(replaceState).not.toHaveBeenCalled();
    expect(readEnrollToken(session)).toBeNull();
  });

  it("a bad token is removed from the bar and never stored", () => {
    const session = memory();
    const replaceState = vi.fn();
    captureEnrollToken({ hash: "#enroll=nope", pathname: "/p", search: "" }, { replaceState }, session);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/p");
    expect(session.raw.has(ENROLL_KEY)).toBe(false);
  });

  it("works on the real window (jsdom): the hash is gone afterwards", () => {
    window.history.replaceState(null, "", `/mesh-camera-node/#enroll=${TOKEN}`);
    captureEnrollToken(window.location, window.history, sessionStorage);
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem(ENROLL_KEY)).toBe(TOKEN);
    clearEnrollToken(sessionStorage);
    expect(sessionStorage.getItem(ENROLL_KEY)).toBeNull();
  });
});

describe("stored credentials", () => {
  it("round-trips and clears", () => {
    const s = memory();
    expect(readServerCreds(s)).toBeNull();
    saveServerCreds(s, CREDS);
    expect(readServerCreds(s)).toEqual(CREDS);
    clearServerCreds(s);
    expect(readServerCreds(s)).toBeNull();
  });

  it("rejects damaged or odd values", () => {
    const s = memory();
    s.setItem(SRV_KEY, "{broken");
    expect(readServerCreds(s)).toBeNull();
    expect(parseCreds({ ...CREDS, id: "../x" })).toBeNull();
    expect(parseCreds({ ...CREDS, secret: "short" })).toBeNull();
    expect(parseCreds({ ...CREDS, name: "<b>" })).toBeNull();
    expect(parseCreds({ id: CREDS.id })).toBeNull();
    expect(parseCreds(null)).toBeNull();
    expect(parseCreds("x")).toBeNull();
  });
});

describe("blockCrossOriginFetch", () => {
  it("lets same-origin requests through and refuses everything else", async () => {
    const original = vi.fn(async () => new Response("ok"));
    const win = { fetch: original as unknown as typeof fetch, location: new URL("https://cams.example.org/mesh-camera-node/") } as unknown as Pick<Window, "fetch" | "location">;
    const undo = blockCrossOriginFetch(win);
    await expect(win.fetch("/api/enroll")).resolves.toBeInstanceOf(Response);
    await expect(win.fetch("https://cams.example.org/models/x.tflite")).resolves.toBeInstanceOf(Response);
    await expect(win.fetch("blob:https://cams.example.org/1234")).resolves.toBeInstanceOf(Response);
    expect(original).toHaveBeenCalledTimes(3);
    for (const bad of ["https://odml.pa.googleapis.com/v1/log", "http://cams.example.org/x", "//evil.example/x", "https://cams.example.org.evil.example/"]) {
      await expect(win.fetch(bad)).rejects.toThrow(/blocked/);
    }
    await expect(win.fetch(new Request("https://evil.example/x", { method: "POST", body: "x" }))).rejects.toThrow(/blocked/);
    expect(original).toHaveBeenCalledTimes(3);
    undo();
    expect(win.fetch).toBe(original);
  });
});
