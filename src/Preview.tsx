import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { lineFromDrag, rectFromDrag, toFrame } from "./draw";
import { drawOverlay, type Draft } from "./overlay";
import type { Check } from "./protocol";
import type { Line, Rect } from "./tracking";
import type { LiveFrame } from "./useCamNode";

export type DrawKind = "zone" | "line";

type Props = {
  /** The camera's video element ref; null when the camera is simulated (no video, just the overlay). */
  videoRef: RefObject<HTMLVideoElement | null> | null;
  /** Show the picture. When false the video element stays mounted (detection needs it) but is invisible and nothing is painted. */
  visible: boolean;
  /** The preview is flipped like a mirror (front camera). Frame coordinates stay unmirrored. */
  mirrored: boolean;
  checks: readonly Check[];
  getLive: () => LiveFrame;
  /** When set, a drag on the picture draws this kind of shape. */
  draw: DrawKind | null;
  onZone: (r: Rect) => void;
  onLine: (l: Line) => void;
};

const PAINT_MS = 66; // about 15 overlay frames per second is plenty and kind to the battery

/**
 * The live picture with the overlay on top: zones, lines (with the arrow that shows which way
 * counts as "in"), detection boxes and the lights level. The video is shown only here and is
 * never sent anywhere. The stage takes the video's own aspect ratio, so frame fractions map
 * straight onto it.
 */
export function Preview(p: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const draft = useRef<Draft | null>(null);
  const latest = useRef(p);
  latest.current = p;

  // keep the canvas pixel size in step with the stage
  useEffect(() => {
    const st = stage.current;
    const cv = canvas.current;
    if (!st || !cv || !p.visible) return;
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(st.clientWidth * dpr));
      cv.height = Math.max(1, Math.round(st.clientHeight * dpr));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(st);
    return () => ro.disconnect();
  }, [p.visible]);

  // paint, only while the picture is shown
  useEffect(() => {
    if (!p.visible) return;
    let raf = 0;
    let last = 0;
    let ar = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < PAINT_MS) return;
      last = now;
      const st = stage.current;
      const cv = canvas.current;
      if (!st || !cv) return;
      const cur = latest.current;
      const video = cur.videoRef?.current;
      if (video && video.videoWidth > 0 && video.videoHeight > 0) {
        const next = video.videoWidth / video.videoHeight;
        if (Math.abs(next - ar) > 0.001) {
          ar = next;
          st.style.setProperty("--ar", String(next));
        }
      }
      const ctx = cv.getContext("2d");
      if (!ctx) return;
      const w = st.clientWidth;
      const h = st.clientHeight;
      if (w === 0 || h === 0) return;
      const dpr = cv.width / w;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const live = cur.getLive();
      drawOverlay(ctx, w, h, {
        checks: cur.checks,
        objects: live.objects,
        state: live.state,
        brightness: live.brightness,
        draft: draft.current,
        mirrored: cur.mirrored,
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [p.visible]);

  const pointAt = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return toFrame(e.clientX - r.left, e.clientY - r.top, { w: r.width, h: r.height, mirrored: p.mirrored });
  };

  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!p.draw) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const a = pointAt(e);
    draft.current = { kind: p.draw, a, b: a };
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (draft.current) draft.current = { ...draft.current, b: pointAt(e) };
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = draft.current;
    draft.current = null;
    if (!d) return;
    const b = pointAt(e);
    if (d.kind === "zone") {
      const r = rectFromDrag(d.a, b);
      if (r) p.onZone(r);
    } else {
      const l = lineFromDrag(d.a, b);
      if (l) p.onLine(l);
    }
  };

  return (
    <div ref={stage} className={`cam-stage${p.visible ? "" : " cam-stage-off"}${p.videoRef ? "" : " cam-stage-sim"}`}>
      {p.videoRef && <video ref={p.videoRef} playsInline muted aria-label="camera preview" className={p.mirrored ? "cam-mirror" : undefined} />}
      <canvas
        ref={canvas}
        className={`cam-overlay${p.draw ? " cam-drawing" : ""}`}
        role="img"
        aria-label="preview with zones, lines and detections"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          draft.current = null;
        }}
      />
    </div>
  );
}
