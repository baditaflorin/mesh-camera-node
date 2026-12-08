/**
 * Draws the preview overlay (zones, lines with their "in" arrow and counters, detection
 * boxes, the lights level) on a 2D canvas. Every coordinate in the model is a frame
 * fraction of the UNMIRRORED frame; `mirrored` only changes where things land on screen,
 * so text is never drawn backwards.
 */
import type { Detection } from "./engine";
import { inDirection, toScreen, type View } from "./draw";
import { isLightsState, isLineState, type Check, type CheckState } from "./protocol";
import type { Point } from "./tracking";

export type Draft = { kind: "zone" | "line"; a: Point; b: Point };

export type OverlayModel = {
  checks: readonly Check[];
  objects: readonly Detection[];
  state: Record<string, CheckState>;
  brightness?: number;
  draft?: Draft | null;
  mirrored: boolean;
};

const ACCENT = "#3aa8a1";
const HOT = "#f2a43a";
const BOX = "rgba(255,255,255,0.85)";

/** Minimal drawing surface, so tests can pass a recorder instead of a real canvas. */
export type Ctx = Pick<
  CanvasRenderingContext2D,
  | "clearRect"
  | "save"
  | "restore"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "stroke"
  | "fill"
  | "fillRect"
  | "strokeRect"
  | "fillText"
  | "measureText"
  | "setLineDash"
> & { fillStyle: unknown; strokeStyle: unknown; lineWidth: number; font: string; textBaseline: unknown };

function label(ctx: Ctx, text: string, x: number, y: number, color: string, w: number): void {
  ctx.font = "12px system-ui, sans-serif";
  ctx.textBaseline = "top";
  const tw = ctx.measureText(text).width;
  const px = Math.max(2, Math.min(x, w - tw - 8));
  ctx.fillStyle = "rgba(0,0,0,0.65)";
  ctx.fillRect(px - 2, y - 1, tw + 6, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, px + 1, y + 1);
}

function arrow(ctx: Ctx, from: Point, to: Point, color: string): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - ux * 9 - uy * 6, to.y - uy * 9 + ux * 6);
  ctx.lineTo(to.x - ux * 9 + uy * 6, to.y - uy * 9 - ux * 6);
  ctx.closePath();
  ctx.fill();
}

export function drawOverlay(ctx: Ctx, w: number, h: number, m: OverlayModel): void {
  const view: View = { w, h, mirrored: m.mirrored };
  const at = (p: Point) => toScreen(p, view);
  ctx.clearRect(0, 0, w, h);
  ctx.save();

  // detection boxes
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = BOX;
  for (const o of m.objects) {
    if (!o.box) continue;
    const a = at({ x: o.box.x, y: o.box.y });
    const b = at({ x: o.box.x + o.box.w, y: o.box.y + o.box.h });
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    label(ctx, `${o.label} ${Math.round(o.conf * 100)}%`, Math.min(a.x, b.x), Math.min(a.y, b.y) - 16, BOX, w);
    if (o.x !== undefined && o.y !== undefined) {
      const p = at({ x: o.x, y: o.y }); // the reference point zones and lines use
      ctx.fillStyle = HOT;
      ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
    }
  }

  for (const c of m.checks) {
    const p = c.params;
    const st = m.state[c.id];
    if (c.type === "zone") {
      const a = at({ x: p.x ?? 0, y: p.y ?? 0 });
      const b = at({ x: (p.x ?? 0) + (p.w ?? 0), y: (p.y ?? 0) + (p.h ?? 0) });
      const left = Math.min(a.x, b.x);
      const top = Math.min(a.y, b.y);
      const present = !!st && !isLineState(st) && !isLightsState(st) && st.present === true;
      ctx.fillStyle = present ? "rgba(58,168,161,0.35)" : "rgba(58,168,161,0.12)";
      ctx.fillRect(left, top, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = present ? 3 : 2;
      ctx.strokeRect(left, top, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      label(ctx, `${p.name ?? c.id}${present ? " - occupied" : ""}`, left + 2, top + 2, "#fff", w);
    } else if (c.type === "line_crossing") {
      const a = at({ x: p.x1 ?? 0, y: p.y1 ?? 0 });
      const b = at({ x: p.x2 ?? 0, y: p.y2 ?? 0 });
      ctx.strokeStyle = HOT;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      // arrow from the line's middle toward the side that counts as "in"
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const dir = inDirection({ x1: p.x1 ?? 0, y1: p.y1 ?? 0, x2: p.x2 ?? 0, y2: p.y2 ?? 0 }, p.invert === true);
      const sx = (m.mirrored ? -dir.x : dir.x) * w;
      const sy = dir.y * h;
      const sl = Math.hypot(sx, sy) || 1;
      arrow(ctx, mid, { x: mid.x + (sx / sl) * 30, y: mid.y + (sy / sl) * 30 }, HOT);
      label(ctx, "IN", mid.x + (sx / sl) * 34 - 8, mid.y + (sy / sl) * 34 - 6, HOT, w);
      const counts = isLineState(st) ? `in ${st.in}  out ${st.out}  inside ${st.inside}` : "in 0  out 0  inside 0";
      label(ctx, `${p.name ?? c.id}: ${counts}`, Math.min(a.x, b.x) + 2, Math.min(a.y, b.y) + 4, "#fff", w);
    }
  }

  // lights: the live level against the thresholds, top right
  const lights = m.checks.find((c) => c.type === "lights");
  if (lights && m.brightness !== undefined) {
    const on = lights.params.onAbove ?? 0.3;
    const off = lights.params.offBelow ?? 0.18;
    const ls = m.state[lights.id];
    const lit = isLightsState(ls) ? ls.on : undefined;
    const bw = Math.min(120, w * 0.4);
    const x0 = 8; // bottom left: the top edge is where zone names and line counters go
    const y0 = h - 36;
    label(ctx, `lights ${Math.round(m.brightness * 100)}%${lit === undefined ? "" : lit ? " on" : " off"}`, x0, y0, "#fff", w);
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(x0, y0 + 20, bw, 8);
    ctx.fillStyle = m.brightness >= on ? ACCENT : m.brightness <= off ? "#8892a6" : HOT;
    ctx.fillRect(x0, y0 + 20, bw * Math.min(1, Math.max(0, m.brightness)), 8);
    ctx.fillStyle = "#fff";
    ctx.fillRect(x0 + bw * off - 1, y0 + 18, 2, 12);
    ctx.fillRect(x0 + bw * on - 1, y0 + 18, 2, 12);
  }

  // the shape being dragged
  if (m.draft) {
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    const a = at(m.draft.a);
    const b = at(m.draft.b);
    if (m.draft.kind === "zone") ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    else {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  ctx.restore();
}
