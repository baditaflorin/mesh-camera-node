import { useEffect, useRef, useState, type RefObject } from "react";
import { StallDetector, cameraPermission, readWanted, saveWanted, shouldResume, watchBattery, type Battery, type BatteryNavigator } from "./unattended";

const CHECK_MS = 1000;
const REOPEN_MS = 500; // how long the camera stays released before it is opened again

/** `armed` is what the person wants; it survives reloads, so the camera comes back by itself. */
export function useArmed(enabled: boolean): [boolean, (on: boolean) => void] {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!enabled || !readWanted(localStorage)) return;
    let cancelled = false;
    void cameraPermission(navigator).then((p) => {
      if (!cancelled && shouldResume(readWanted(localStorage), p)) setArmed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  const set = (on: boolean) => {
    saveWanted(localStorage, on);
    setArmed(on);
  };
  return [armed, set];
}

/**
 * Notices a frozen or lost picture and reopens the camera. `reopening` is true for the moment the camera
 * must be released; `stalled` while there is no picture to work with.
 */
export function useCameraWatchdog(o: { armed: boolean; ready: boolean; error: string | null; videoRef: RefObject<HTMLVideoElement | null> }): { stalled: boolean; reopening: boolean } {
  const [stalled, setStalled] = useState(false);
  const [reopening, setReopening] = useState(false);
  const now = useRef(o);
  now.current = o;

  useEffect(() => {
    if (!o.armed) return;
    const detector = new StallDetector();
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;
    const id = setInterval(() => {
      if (reopenTimer !== null) return;
      const { ready, error, videoRef } = now.current;
      const video = videoRef.current;
      const stream = video?.srcObject;
      const track = typeof MediaStream !== "undefined" && stream instanceof MediaStream ? stream.getVideoTracks()[0] : undefined;
      const v = detector.sample({
        t: Date.now(),
        ready,
        failed: !!error && !/permission|denied|not ?allowed/i.test(error),
        position: video?.currentTime ?? 0,
        live: track?.readyState === "live",
        visible: document.visibilityState === "visible",
      });
      setStalled(v.stalled);
      if (v.restart) {
        setReopening(true);
        reopenTimer = setTimeout(() => {
          reopenTimer = null;
          setReopening(false);
        }, REOPEN_MS);
      }
    }, CHECK_MS);
    return () => {
      clearInterval(id);
      if (reopenTimer !== null) clearTimeout(reopenTimer);
      setStalled(false);
      setReopening(false);
    };
  }, [o.armed]);

  return { stalled, reopening };
}

export function useBattery(): Battery | null {
  const [battery, setBattery] = useState<Battery | null>(null);
  useEffect(() => watchBattery(navigator as BatteryNavigator, setBattery), []);
  return battery;
}
