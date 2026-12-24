/**
 * What a phone left on a shelf needs, as plain logic (no React): remember that the camera was on and
 * start it again after a reload, notice a picture that stopped moving, and report battery state.
 */

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** localStorage key: "1" while the owner of this phone wants the camera on. */
export const WANTED_KEY = "mesh-camera-node:on";

export function readWanted(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(WANTED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveWanted(storage: Store, on: boolean): void {
  try {
    if (on) storage.setItem(WANTED_KEY, "1");
    else storage.removeItem(WANTED_KEY);
  } catch {
    /* storage blocked: the camera has to be started by hand after a reload */
  }
}

export type Permission = "granted" | "prompt" | "denied" | "unknown";

/** The camera permission without asking for it. "unknown" where the browser cannot say. */
export async function cameraPermission(nav: { permissions?: Permissions } | undefined): Promise<Permission> {
  try {
    const s = await nav?.permissions?.query({ name: "camera" as PermissionName });
    return s?.state ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Whether to start the camera by itself: only if it was on before, and unless the browser already says no.
 * Where the answer is "prompt" or "unknown" the browser may show its own question, which is fine for
 * someone who had turned the camera on.
 */
export function shouldResume(wanted: boolean, permission: Permission): boolean {
  return wanted && permission !== "denied";
}

export const STALL_MS = 8_000; // no new picture for this long means it is frozen
export const RETRY_MIN_MS = 5_000;
export const RETRY_MAX_MS = 60_000;

export type FrameSample = {
  t: number;
  /** The camera handed over a stream. */
  ready: boolean;
  /** The camera failed in a way another try might fix (not "permission denied"). */
  failed: boolean;
  /** The video element's playback position: it moves while frames arrive. */
  position: number;
  /** The camera track is still running. */
  live: boolean;
  /** The page is on screen: restarting a hidden camera cannot work. */
  visible: boolean;
};

export type Verdict = { stalled: boolean; restart: boolean };

/** Watches the samples and says when the picture is frozen and when to reopen the camera (with backoff). */
export class StallDetector {
  private position = -1;
  private movedAt = 0;
  private nextRestart = 0;
  private backoff = RETRY_MIN_MS;

  sample(s: FrameSample): Verdict {
    if (!s.failed) {
      if (!s.ready) {
        this.movedAt = s.t; // still opening (or the browser is asking): not a fault
        return { stalled: false, restart: false };
      }
      if (s.live && s.position !== this.position) {
        this.position = s.position;
        this.movedAt = s.t;
        this.backoff = RETRY_MIN_MS;
        this.nextRestart = 0;
        return { stalled: false, restart: false };
      }
      if (s.live && s.t - this.movedAt < STALL_MS) return { stalled: false, restart: false };
    }
    const restart = s.visible && s.t >= this.nextRestart;
    if (restart) {
      this.nextRestart = s.t + this.backoff;
      this.backoff = Math.min(RETRY_MAX_MS, this.backoff * 2);
      this.movedAt = s.t;
      this.position = -1;
    }
    return { stalled: true, restart };
  }
}

export type Battery = { battery: number; charging: boolean };

type BatteryManager = {
  level: number;
  charging: boolean;
  addEventListener: (type: "levelchange" | "chargingchange", cb: () => void) => void;
  removeEventListener: (type: "levelchange" | "chargingchange", cb: () => void) => void;
};

export type BatteryNavigator = { getBattery?: () => Promise<BatteryManager> };

/** Calls `onChange` with the battery now and on every change. Does nothing where the browser has no battery API. */
export function watchBattery(nav: BatteryNavigator | undefined, onChange: (b: Battery) => void): () => void {
  let stop = () => {};
  let stopped = false;
  nav
    ?.getBattery?.()
    .then((m) => {
      if (stopped) return;
      const read = () => onChange({ battery: Math.round(Math.max(0, Math.min(1, m.level)) * 100), charging: m.charging });
      m.addEventListener("levelchange", read);
      m.addEventListener("chargingchange", read);
      stop = () => {
        m.removeEventListener("levelchange", read);
        m.removeEventListener("chargingchange", read);
      };
      read();
    })
    .catch(() => {});
  return () => {
    stopped = true;
    stop();
  };
}

/** The token of a phone link pasted by hand ("https://…/#enroll=TOKEN"), or null. */
export function tokenFromLink(text: string): string | null {
  const m = /[#&]enroll=([A-Za-z0-9_-]{16,128})(?:&|\s*$)/.exec(text.trim());
  return m ? m[1]! : null;
}
