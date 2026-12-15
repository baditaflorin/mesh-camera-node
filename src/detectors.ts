import type { ObjectDetector } from "@mediapipe/tasks-vision";
import type { Detection, Observation } from "./engine";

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

/**
 * In server mode (`camhub serve`) the model is served from the page's own origin, which ships it as
 * `models/efficientdet_lite0.tflite` (see public/models/README.md); nothing is fetched from a third party.
 */
export function serverModelUrl(base: string = import.meta.env.BASE_URL): string {
  return `${base}models/efficientdet_lite0.tflite`;
}

/**
 * Resolution order: `?model=` query, stored override, default. Only http(s) or same-origin paths are
 * accepted; in server mode only same-origin paths, and the default is the model shipped with the page.
 */
export function resolveModelUrl(search: string, storage?: Pick<Storage, "getItem">, server = false): string {
  const candidates: (string | null)[] = [new URLSearchParams(search).get("model")];
  try {
    candidates.push(storage?.getItem(MODEL_STORAGE_KEY) ?? null);
  } catch {
    /* storage blocked */
  }
  const ok = server ? /^\/(?!\/)[^\s]+$/ : /^(https?:\/\/|\/)[^\s]+$/;
  for (const c of candidates) {
    if (c && ok.test(c)) return c;
  }
  return server ? serverModelUrl() : DEFAULT_MODEL_URL;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * Turns a MediaPipe bounding box (pixels of the video frame) into a detection with a
 * normalized box and its reference point, the bottom centre of the box, as frame
 * fractions. Without a box or a frame size the detection simply has no position.
 */
export function toDetection(
  label: string,
  conf: number,
  box: { originX: number; originY: number; width: number; height: number } | undefined,
  frameW: number,
  frameH: number,
): Detection {
  const d: Detection = { label: label.toLowerCase(), conf };
  if (!box || !(frameW > 0) || !(frameH > 0)) return d;
  const x = clamp01(box.originX / frameW);
  const y = clamp01(box.originY / frameH);
  const w = clamp01((box.originX + box.width) / frameW) - x;
  const h = clamp01((box.originY + box.height) / frameH) - y;
  d.box = { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
  d.x = round4(x + w / 2);
  d.y = round4(y + h);
  return d;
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

  detect(video: HTMLVideoElement, nowMs: number): Detection[] {
    // MediaPipe requires strictly increasing timestamps.
    const ts = nowMs > this.lastTs ? nowMs : this.lastTs + 1;
    this.lastTs = ts;
    const res = this.detector.detectForVideo(video, ts);
    const out: Detection[] = [];
    for (const d of res.detections) {
      const top = d.categories[0];
      if (top) out.push(toDetection(top.categoryName, top.score, d.boundingBox, video.videoWidth, video.videoHeight));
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

/** Mean brightness of an RGBA frame, 0 (black) to 1 (white), by the same luma weights as motionScore. */
export function meanBrightness(rgba: Uint8ClampedArray): number {
  const n = rgba.length >> 2;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i << 2;
    sum += rgba[o]! * 0.299 + rgba[o + 1]! * 0.587 + rgba[o + 2]! * 0.114;
  }
  return sum / n / 255;
}

/**
 * One cheap look at a 64x48 downscale of the video: how much changed since the previous
 * frame (motion; the first frame has nothing to compare with) and how bright it is (lights).
 */
export class FrameAnalyzer {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D | null;
  private prev: Uint8ClampedArray | null = null;

  constructor() {
    this.canvas.width = 64;
    this.canvas.height = 48;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
  }

  analyze(video: HTMLVideoElement): { motion?: number; brightness: number } | undefined {
    if (!this.ctx) return undefined;
    this.ctx.drawImage(video, 0, 0, 64, 48);
    const cur = this.ctx.getImageData(0, 0, 64, 48).data;
    const prev = this.prev;
    this.prev = cur;
    const brightness = meanBrightness(cur);
    return prev ? { motion: motionScore(prev, cur), brightness } : { brightness };
  }
}

/**
 * Synthetic frames for `?sim=1`, so the node can be exercised without a camera.
 * A 12 s cycle that touches every event type with the default hold times:
 * 0-2 s one person walks left to right along the bottom of the frame, 2-4 s that person
 * walks back while a second one stands at the left, 4-12 s nobody (absent fires at 9 s).
 * Zones and lines drawn on the frame see them move; the room is lit for the first 6 s of
 * the cycle and dark for the rest, so a lights check reports on (at 3 s) and off (at 9 s).
 */
export function simObservation(elapsedMs: number): Observation {
  const phase = ((elapsedMs % 12_000) + 12_000) % 12_000;
  const people = phase < 2_000 ? 1 : phase < 4_000 ? 2 : 0;
  const objects: Detection[] = [];
  const at = (label: string, conf: number, x: number, y: number, w: number, h: number): Detection => ({
    label,
    conf,
    x,
    y,
    box: { x: Math.max(0, x - w / 2), y: Math.max(0, y - h), w, h },
  });
  if (people > 0) {
    const ax = phase < 2_000 ? 0.1 + 0.8 * (phase / 2_000) : 0.9 - 0.8 * ((phase - 2_000) / 2_000);
    objects.push(at("person", 0.9, round4(ax), 0.85, 0.12, 0.45));
    if (people > 1) objects.push(at("person", 0.85, 0.25, 0.85, 0.12, 0.45));
    objects.push(at("cup", 0.8, 0.7, 0.6, 0.06, 0.08));
  }
  return { objects, motion: people > 0 ? 0.08 : 0, brightness: phase < 6_000 ? 0.55 : 0.08 };
}
