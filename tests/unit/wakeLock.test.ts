import { describe, expect, it, vi } from "vitest";
import {
  createWakeLockController,
  wakeLockLine,
  wakeLockSupported,
  type VisibilityDoc,
  type WakeLockView,
} from "../../src/wakeLock";

function fakeSentinel() {
  let onRelease: (() => void) | null = null;
  return {
    release: vi.fn(async () => undefined),
    addEventListener: (_t: "release", cb: () => void) => {
      onRelease = cb;
    },
    /** what the browser does when the tab is hidden */
    browserReleases: () => onRelease?.(),
  };
}

function fakeDoc(state = "visible") {
  const subs = new Set<() => void>();
  const doc: VisibilityDoc & { set: (s: string) => void } = {
    visibilityState: state,
    addEventListener: (_t, cb) => void subs.add(cb),
    removeEventListener: (_t, cb) => void subs.delete(cb),
    set(s) {
      doc.visibilityState = s;
      subs.forEach((cb) => cb());
    },
  };
  return { doc, listeners: subs };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: { state?: string; request?: () => Promise<ReturnType<typeof fakeSentinel>> } = {}) {
  const sentinels: ReturnType<typeof fakeSentinel>[] = [];
  const request = vi.fn(
    opts.request ??
      (async () => {
        const s = fakeSentinel();
        sentinels.push(s);
        return s;
      }),
  );
  const { doc, listeners } = fakeDoc(opts.state);
  const views: WakeLockView[] = [];
  const ctl = createWakeLockController({ wakeLock: { request } }, doc, (v) => views.push(v));
  return { ctl, doc, listeners, request, sentinels, last: () => views[views.length - 1]! };
}

describe("wake lock controller", () => {
  it("holds the lock while wanted and releases it when not", async () => {
    const t = setup();
    t.ctl.setWanted(true);
    await flush();
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.request).toHaveBeenCalledWith("screen");
    expect(t.last()).toEqual({ supported: true, active: true, error: null });
    t.ctl.setWanted(false);
    expect(t.sentinels[0]!.release).toHaveBeenCalledTimes(1);
    expect(t.last().active).toBe(false);
  });

  it("asks again when the tab becomes visible after the browser took the lock", async () => {
    const t = setup();
    t.ctl.setWanted(true);
    await flush();
    t.doc.set("hidden");
    t.sentinels[0]!.browserReleases(); // browsers release the lock when the tab hides
    expect(t.last().active).toBe(false);
    t.doc.set("visible");
    await flush();
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(t.last().active).toBe(true);
  });

  it("does not ask while the tab is hidden, and does not double-request on repeated events", async () => {
    const t = setup({ state: "hidden" });
    t.ctl.setWanted(true);
    await flush();
    expect(t.request).not.toHaveBeenCalled();
    t.doc.set("visible");
    t.doc.set("visible");
    await flush();
    expect(t.request).toHaveBeenCalledTimes(1);
  });

  it("does not ask again after it was told to stop", async () => {
    const t = setup();
    t.ctl.setWanted(true);
    await flush();
    t.ctl.setWanted(false);
    t.doc.set("hidden");
    t.doc.set("visible");
    await flush();
    expect(t.request).toHaveBeenCalledTimes(1);
  });

  it("releases a lock that arrives after it was told to stop", async () => {
    let resolve!: (s: ReturnType<typeof fakeSentinel>) => void;
    const s = fakeSentinel();
    const t = setup({ request: () => new Promise((r) => (resolve = r)) });
    t.ctl.setWanted(true);
    t.ctl.setWanted(false);
    resolve(s);
    await flush();
    expect(s.release).toHaveBeenCalledTimes(1);
    expect(t.last().active).toBe(false);
  });

  it("reports a refused request as an error, not as active, and can retry", async () => {
    let n = 0;
    const t = setup({
      request: async () => {
        if (n++ === 0) throw new Error("NotAllowedError: low battery");
        return fakeSentinel();
      },
    });
    t.ctl.setWanted(true);
    await flush();
    expect(t.last()).toMatchObject({ active: false, error: "NotAllowedError: low battery" });
    t.doc.set("visible");
    await flush();
    expect(t.last()).toMatchObject({ active: true, error: null });
  });

  it("dispose releases the lock and stops listening", async () => {
    const t = setup();
    t.ctl.setWanted(true);
    await flush();
    t.ctl.dispose();
    expect(t.sentinels[0]!.release).toHaveBeenCalledTimes(1);
    expect(t.listeners.size).toBe(0);
  });

  it("without the API it says so and never throws", async () => {
    const { doc } = fakeDoc();
    const views: WakeLockView[] = [];
    const ctl = createWakeLockController({}, doc, (v) => views.push(v));
    ctl.setWanted(true);
    await flush();
    expect(views[views.length - 1]!).toEqual({ supported: false, active: false, error: null });
    expect(wakeLockSupported(undefined)).toBe(false);
    ctl.dispose();
  });
});

describe("wakeLockLine", () => {
  it("is honest about whether the screen is being kept on", () => {
    expect(wakeLockLine({ supported: true, active: true, error: null })).toMatch(/Keeping the screen awake/);
    expect(wakeLockLine({ supported: false, active: false, error: null })).toMatch(/Keep the screen on/);
    expect(wakeLockLine({ supported: true, active: false, error: "x" })).toMatch(/Keep the screen on/);
  });
});
