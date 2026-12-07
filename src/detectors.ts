import type { ObjectDetector } from "@mediapipe/tasks-vision";
import type { Observation } from "./engine";

/**
 * Where the object-detection model comes from. EfficientDet-Lite0 (float16,
 * about 7 MB, 80 COCO labels) is Google's published MediaPipe model. It is
 * fetched by the browser on demand, only after the user arms the camera and
 * only when a person/object check is active. Override with `?model=<url>` or
 * localStorage `mesh-camera-node:modelUrl` to self-host (for example from
 * `public/models/efficientdet_lite0.tflite`) so a LAN install needs no internet.
 */
export const DEFAULT_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

const MODEL_STORAGE_KEY = "mesh-camera-node:modelUrl";

/** Resolution order: `?model=` query, stored override, default. Only http(s) or same-origin paths are accepted. */
export function resolveModelUrl(search: string, storage?: Pick<Storage, "getItem">): string {
  const candidates: (string | null)[] = [new URLSearchParams(search).get("model")];
  try {
    candidates.push(storage?.getItem(MODEL_STORAGE_KEY) ?? null);
  } catch {
    /* storage blocked */
  }
  for (const c of candidates) {
    if (c && /^(https?:\/\/|\/)[^\s]+$/.test(c)) return c;
  }
  return DEFAULT_MODEL_URL;
}

/** MediaPipe object detector, created lazily so its bundle and wasm load only when needed. */
export class ObjectModel {
  private lastTs = 0;

  private constructor(private readonly detector: ObjectDetector) {}

  static async create(opts: { modelUrl: string; wasmBase: string; minScore: number }): Promise<ObjectModel> {
    const { FilesetResolver, ObjectDetector } = await import("@mediapipe/tasks-vision");
    const fileset = await FilesetResolver.forVisionTasks(opts.wasmBase);
    const make = (delegate: "GPU" | "CPU") =>
      ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: opts.modelUrl, delegate },
        runningMode: "VIDEO",
        scoreThreshold: Math.max(0.05, Math.min(opts.minScore, 0.9)),
        maxResults: 12,
      });
    try {
      return new ObjectModel(await make("GPU"));
    } catch {
      return new ObjectModel(await make("CPU"));
    }
  }

  detect(video: HTMLVideoElement, nowMs: number): { label: string; conf: number }[] {
    // MediaPipe requires strictly increasing timestamps.
    const ts = nowMs > this.lastTs ? nowMs : this.lastTs + 1;
    this.lastTs = ts;
    const res = this.detector.detectForVideo(video, ts);
    const out: { label: string; conf: number }[] = [];
    for (const d of res.detections) {
      const top = d.categories[0];
      if (top) out.push({ label: top.categoryName.toLowerCase(), conf: top.score });
    }
    return out;
  }

  close(): void {
    this.detector.close();
  }
}

/** Fraction of pixels whose brightness changed by more than `pixelThreshold` (0..255) between two RGBA frames. */
export function motionScore(prev: Uint8ClampedArray, cur: Uint8ClampedArray, pixelThreshold = 25): number {
  const n = Math.min(prev.length, cur.length) >> 2;
  if (n === 0) return 0;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const o = i << 2;
    const a = prev[o]! * 0.299 + prev[o + 1]! * 0.587 + prev[o + 2]! * 0.114;
    const b = cur[o]! * 0.299 + cur[o + 1]! * 0.587 + cur[o + 2]! * 0.114;
    if (Math.abs(a - b) > pixelThreshold) changed++;
  }
  return changed / n;
}

/** Frame differencing on a 64x48 downscale of the video. The first frame has nothing to compare with. */
export class MotionDetector {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D | null;
  private prev: Uint8ClampedArray | null = null;

  constructor() {
    this.canvas.width = 64;
    this.canvas.height = 48;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
  }

  score(video: HTMLVideoElement): number | undefined {
    if (!this.ctx) return undefined;
    this.ctx.drawImage(video, 0, 0, 64, 48);
    const cur = this.ctx.getImageData(0, 0, 64, 48).data;
    const prev = this.prev;
    this.prev = cur;
    return prev ? motionScore(prev, cur) : undefined;
  }
}

/**
 * Synthetic frames for `?sim=1`, so the node can be exercised without a camera.
 * A 12 s cycle that touches every event type with the default hold times:
 * 0-2 s one person, 2-4 s two people, 4-12 s nobody (absent fires at 9 s).
 */
export function simObservation(elapsedMs: number): Observation {
  const phase = ((elapsedMs % 12_000) + 12_000) % 12_000;
  const people = phase < 2_000 ? 1 : phase < 4_000 ? 2 : 0;
  const objects: { label: string; conf: number }[] = [];
  for (let i = 0; i < people; i++) objects.push({ label: "person", conf: 0.9 - i * 0.05 });
  if (people > 0) objects.push({ label: "cup", conf: 0.8 });
  return { objects, motion: people > 0 ? 0.08 : 0 };
}
