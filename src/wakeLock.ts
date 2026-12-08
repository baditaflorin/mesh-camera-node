import { useEffect, useRef, useState } from "react";

/**
 * Keeps the screen on while the node is running. A phone screen that sleeps stops the
 * camera and takes the node offline, so this matters for a camera left on a shelf.
 *
 * The browser drops a wake lock whenever the tab is hidden, so the lock is requested
 * again when the tab becomes visible. (mesh-common's `useWakeLock` never does that: it
 * keeps its released sentinel and so never passes its own re-acquire check.)
 */

type Sentinel = {
  release: () => Promise<void>;
  addEventListener: (type: "release", cb: () => void) => void;
};

export type WakeLockNavigator = {
  wakeLock?: { request: (type: "screen") => Promise<Sentinel> };
};

export type VisibilityDoc = {
  visibilityState: string;
  addEventListener: (type: "visibilitychange", cb: () => void) => void;
  removeEventListener: (type: "visibilitychange", cb: () => void) => void;
};

export type WakeLockView = { supported: boolean; active: boolean; error: string | null };

export function wakeLockSupported(nav: WakeLockNavigator | undefined): boolean {
  return typeof nav?.wakeLock?.request === "function";
}

export type WakeLockController = {
  /** Ask for the lock (true) or give it up (false). Safe to call repeatedly. */
  setWanted: (wanted: boolean) => void;
  /** Stop listening and give the lock up. */
  dispose: () => void;
};

export function createWakeLockController(
  nav: WakeLockNavigator | undefined,
  doc: VisibilityDoc,
  onChange: (v: WakeLockView) => void,
): WakeLockController {
  const supported = wakeLockSupported(nav);
  let wanted = false;
  let sentinel: Sentinel | null = null;
  let requesting = false;
  let disposed = false;
  let error: string | null = null;
  const emit = () => onChange({ supported, active: sentinel !== null, error });

  const drop = () => {
    const s = sentinel;
    sentinel = null;
    if (s) void s.release().catch(() => undefined);
  };

  const acquire = async () => {
    if (!supported || disposed || !wanted || sentinel || requesting) return;
    if (doc.visibilityState !== "visible") return; // the browser refuses while hidden
    requesting = true;
    try {
      const s = await nav!.wakeLock!.request("screen");
      if (disposed || !wanted) {
        void s.release().catch(() => undefined); // asked to stop while the request was in flight
        return;
      }
      sentinel = s;
      error = null;
      s.addEventListener("release", () => {
        if (sentinel === s) {
          sentinel = null; // the browser took it back (tab hidden, low battery); see onVisible
          emit();
        }
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      requesting = false;
      emit();
    }
  };

  const onVisible = () => {
    if (doc.visibilityState === "visible") void acquire();
  };
  doc.addEventListener("visibilitychange", onVisible);
  emit();

  return {
    setWanted(w) {
      if (w === wanted) return;
      wanted = w;
      if (w) void acquire();
      else {
        drop();
        emit();
      }
    },
    dispose() {
      disposed = true;
      wanted = false;
      doc.removeEventListener("visibilitychange", onVisible);
      drop();
    },
  };
}

/** React binding: holds the screen awake while `wanted` is true. */
export function useScreenAwake(wanted: boolean): WakeLockView {
  const [view, setView] = useState<WakeLockView>({
    supported: typeof navigator !== "undefined" && wakeLockSupported(navigator as WakeLockNavigator),
    active: false,
    error: null,
  });
  const ctl = useRef<WakeLockController | null>(null);

  useEffect(() => {
    const c = createWakeLockController(navigator as WakeLockNavigator, document, setView);
    ctl.current = c;
    return () => {
      c.dispose();
      ctl.current = null;
    };
  }, []);

  useEffect(() => {
    ctl.current?.setWanted(wanted);
  }, [wanted]);

  return view;
}

/** The one line the page shows while the node runs. */
export function wakeLockLine(v: WakeLockView): string {
  if (v.supported && v.active) return "Keeping the screen awake while this page is open.";
  return "Keep the screen on: the camera stops when it sleeps.";
}
