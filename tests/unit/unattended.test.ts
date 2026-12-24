import { describe, expect, it, vi } from "vitest";
import {
  RETRY_MAX_MS,
  STALL_MS,
  StallDetector,
  cameraPermission,
  readWanted,
  saveWanted,
  shouldResume,
  tokenFromLink,
  watchBattery,
  type FrameSample,
} from "../../src/unattended";

const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};

describe("resume after a reload", () => {
  it("remembers that the camera was on, and that it was stopped", () => {
    const s = memory();
    expect(readWanted(s)).toBe(false);
    saveWanted(s, true);
    expect(readWanted(s)).toBe(true);
    saveWanted(s, false);
    expect(readWanted(s)).toBe(false);
  });

  it("does not throw when storage is blocked", () => {
    const broken = () => {
      throw new Error("blocked");
    };
    expect(readWanted({ getItem: broken })).toBe(false);
    expect(() => saveWanted({ getItem: broken, setItem: broken, removeItem: broken }, true)).not.toThrow();
  });

  it("starts by itself only if it was on, and never against a refusal", () => {
    expect(shouldResume(true, "granted")).toBe(true);
    expect(shouldResume(true, "prompt")).toBe(true);
    expect(shouldResume(true, "unknown")).toBe(true);
    expect(shouldResume(true, "denied")).toBe(false);
    expect(shouldResume(false, "granted")).toBe(false);
  });

  it("says unknown when the browser cannot tell", async () => {
    expect(await cameraPermission(undefined)).toBe("unknown");
    expect(await cameraPermission({ permissions: { query: () => Promise.reject(new TypeError("no")) } as unknown as Permissions })).toBe("unknown");
    expect(await cameraPermission({ permissions: { query: () => Promise.resolve({ state: "granted" }) } as unknown as Permissions })).toBe("granted");
  });
});

describe("a frozen picture", () => {
  const frame = (t: number, over: Partial<FrameSample> = {}): FrameSample => ({ t, ready: true, failed: false, position: t / 1000, live: true, visible: true, ...over });

  it("is fine while the picture moves", () => {
    const d = new StallDetector();
    for (let t = 0; t <= 60_000; t += 1000) expect(d.sample(frame(t))).toEqual({ stalled: false, restart: false });
  });

  it("is stalled once the position stops for long enough, and reopens with a growing pause", () => {
    const d = new StallDetector();
    d.sample(frame(0));
    d.sample(frame(1000));
    const frozen = (t: number) => d.sample(frame(t, { position: 1 }));
    expect(frozen(1000 + STALL_MS - 1).stalled).toBe(false);
    const restarts: number[] = [];
    for (let t = 1000 + STALL_MS; t <= 200_000; t += 1000) {
      const v = d.sample(frame(t, { position: 1 }));
      if (v.restart) restarts.push(t);
    }
    expect(restarts.length).toBeGreaterThan(2);
    expect(restarts[0]).toBe(1000 + STALL_MS);
    const gaps = restarts.slice(1).map((t, i) => t - restarts[i]!);
    expect(gaps[1]!).toBeGreaterThanOrEqual(gaps[0]!);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(RETRY_MAX_MS + STALL_MS + 1000);
  });

  it("notices an ended track at once", () => {
    const d = new StallDetector();
    d.sample(frame(0));
    expect(d.sample(frame(1000, { live: false }))).toEqual({ stalled: true, restart: true });
  });

  it("retries a failed camera, but not while the page is hidden", () => {
    const d = new StallDetector();
    expect(d.sample(frame(0, { ready: false, failed: true, visible: false }))).toEqual({ stalled: true, restart: false });
    expect(d.sample(frame(1000, { ready: false, failed: true }))).toEqual({ stalled: true, restart: true });
    expect(d.sample(frame(2000, { ready: false, failed: true })).restart).toBe(false);
  });

  it("waits while the camera is still opening", () => {
    const d = new StallDetector();
    for (let t = 0; t <= 60_000; t += 1000) expect(d.sample(frame(t, { ready: false, position: 0 }))).toEqual({ stalled: false, restart: false });
  });
});

describe("battery and pasted links", () => {
  it("reports the level in percent and follows changes", async () => {
    const listeners: (() => void)[] = [];
    const manager = { level: 0.625, charging: true, addEventListener: (_: string, cb: () => void) => listeners.push(cb), removeEventListener: vi.fn() };
    const seen: unknown[] = [];
    const stop = watchBattery({ getBattery: () => Promise.resolve(manager) }, (b) => seen.push(b));
    await Promise.resolve();
    await Promise.resolve();
    manager.level = 0.1;
    manager.charging = false;
    listeners[0]!();
    stop();
    expect(seen).toEqual([{ battery: 63, charging: true }, { battery: 10, charging: false }]);
    expect(manager.removeEventListener).toHaveBeenCalled();
  });

  it("does nothing without a battery API", () => {
    expect(() => watchBattery(undefined, () => {})()).not.toThrow();
  });

  it("takes the token out of a pasted link and rejects everything else", () => {
    const tok = "abcdefghijklmnop_-123456";
    expect(tokenFromLink(`  https://cams.example.org/mesh-camera-node/#enroll=${tok}  `)).toBe(tok);
    expect(tokenFromLink(`https://x/#enroll=${tok}&sim=1`)).toBe(tok);
    for (const bad of ["", "hello", "https://x/#join=abc", "https://x/#enroll=short", `https://x/#enroll=${tok}<script>`]) expect(tokenFromLink(bad)).toBeNull();
  });
});
