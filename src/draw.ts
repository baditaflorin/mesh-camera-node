/**
 * Pure helpers for drawing zones and lines on the preview: mapping between screen
 * pixels and frame fractions (including a mirrored front-camera preview), turning a
 * drag into a rectangle or line, and editing the check list. No DOM, no React.
 */
import { CHECK_DEFAULTS, isValidZoneName, type Check } from "./protocol";
import type { Line, Point, Rect } from "./tracking";

/** The preview's pixel size, and whether it is shown mirrored (a selfie preview). */
export type View = { w: number; h: number; mirrored: boolean };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Screen pixels (relative to the preview's top left) to a frame fraction. Frame coordinates are never mirrored. */
export function toFrame(px: number, py: number, v: View): Point {
  const x = clamp01(v.w > 0 ? px / v.w : 0);
  return { x: v.mirrored ? 1 - x : x, y: clamp01(v.h > 0 ? py / v.h : 0) };
}

/** A frame fraction to screen pixels. */
export function toScreen(p: Point, v: View): Point {
  return { x: (v.mirrored ? 1 - p.x : p.x) * v.w, y: p.y * v.h };
}

/** Smallest zone side, and shortest line, that a drag may create (fractions of the frame). */
export const MIN_ZONE_SIDE = 0.04;
export const MIN_LINE_LENGTH = 0.06;

/** A drag between two frame points as a rectangle, or null when it is too small to mean anything. */
export function rectFromDrag(a: Point, b: Point): Rect | null {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x);
  const h = Math.abs(a.y - b.y);
  if (w < MIN_ZONE_SIDE || h < MIN_ZONE_SIDE) return null;
  return { x: round3(x), y: round3(y), w: round3(Math.min(w, 1 - x)), h: round3(Math.min(h, 1 - y)) };
}

/** A drag as a directed line from where it started to where it ended, or null when too short. */
export function lineFromDrag(a: Point, b: Point): Line | null {
  if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_LINE_LENGTH) return null;
  return { x1: round3(a.x), y1: round3(a.y), x2: round3(b.x), y2: round3(b.y) };
}

/**
 * The direction, as a vector in frame fractions, that counts as "in" for a line:
 * toward the positive side of the spec's `side()`, flipped by `invert`.
 */
export function inDirection(l: Line, invert: boolean): Point {
  const n = { x: -(l.y2 - l.y1), y: l.x2 - l.x1 };
  const len = Math.hypot(n.x, n.y) || 1;
  const s = invert ? -1 : 1;
  return { x: (s * n.x) / len, y: (s * n.y) / len };
}

function uniqueId(existing: readonly Check[], prefix: string): string {
  const used = new Set(existing.map((c) => c.id));
  for (let n = 1; n < 1000; n++) {
    const id = `${prefix}${n}`;
    if (!used.has(id)) return id;
  }
  return `${prefix}${Date.now()}`;
}

function uniqueName(existing: readonly Check[], base: string, asIs = false): string {
  const used = new Set(existing.map((c) => c.params.name));
  if (asIs && !used.has(base)) return base;
  for (let n = 1; n < 1000; n++) {
    const name = `${base} ${n}`;
    if (!used.has(name)) return name;
  }
  return `${base} ${Date.now()}`;
}

/** What the person said a new area or line is for, before drawing it. */
export type Intent = { name: string; label: string };

export function newZoneCheck(existing: readonly Check[], r: Rect, intent?: Intent): Check {
  const name = intent && isValidZoneName(intent.name) ? uniqueName(existing, intent.name.trim(), true) : uniqueName(existing, "zone");
  return {
    id: uniqueId(existing, "zone"),
    type: "zone",
    params: { ...CHECK_DEFAULTS.zone, ...(intent ? { label: intent.label } : {}), name, x: r.x, y: r.y, w: r.w, h: r.h },
  };
}

export function newLineCheck(existing: readonly Check[], l: Line, intent?: Intent): Check {
  const name = intent && isValidZoneName(intent.name) ? uniqueName(existing, intent.name.trim(), true) : uniqueName(existing, "line");
  return {
    id: uniqueId(existing, "line"),
    type: "line_crossing",
    params: { ...CHECK_DEFAULTS.line_crossing, ...(intent ? { label: intent.label } : {}), name, ...l },
  };
}

/** A lights check with the default thresholds; null when one already exists (one per device is enough). */
export function newLightsCheck(existing: readonly Check[]): Check | null {
  if (existing.some((c) => c.type === "lights")) return null;
  return { id: "lights", type: "lights", params: { ...CHECK_DEFAULTS.lights } };
}

/** Rename a zone or line; null when the name is not valid (PROTOCOL.md: letters, digits, space, '_' and '-', up to 32). */
export function renameCheck(checks: readonly Check[], id: string, name: string): Check[] | null {
  const trimmed = name.trim();
  if (!isValidZoneName(trimmed)) return null;
  return checks.map((c) => (c.id === id && (c.type === "zone" || c.type === "line_crossing") ? { ...c, params: { ...c.params, name: trimmed } } : c));
}

/** Swap which direction counts as "in" for a line. */
export function flipLine(checks: readonly Check[], id: string): Check[] {
  return checks.map((c) => (c.id === id && c.type === "line_crossing" ? { ...c, params: { ...c.params, invert: c.params.invert !== true } } : c));
}

export function removeCheck(checks: readonly Check[], id: string): Check[] {
  return checks.filter((c) => c.id !== id);
}
