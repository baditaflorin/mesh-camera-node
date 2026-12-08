/**
 * Pure geometry for zones and line crossings: no DOM, no clock, so it is unit-testable.
 * All coordinates are fractions of the camera frame (0..1, origin top left, y down),
 * measured on the unmirrored frame (see PROTOCOL.md, "Spatial and light checks").
 */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Line = { x1: number; y1: number; x2: number; y2: number };

/** True when `p` lies inside the rectangle, edges included. */
export function inRect(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** The spec's signed side of a point relative to the directed line p1 -> p2. */
export function side(l: Line, p: Point): number {
  return (l.x2 - l.x1) * (p.y - l.y1) - (l.y2 - l.y1) * (p.x - l.x1);
}

const lineLength = (l: Line) => Math.hypot(l.x2 - l.x1, l.y2 - l.y1);

/** Position of p's projection along the line: 0 at (x1,y1), 1 at (x2,y2). */
function along(l: Line, p: Point): number {
  const dx = l.x2 - l.x1;
  const dy = l.y2 - l.y1;
  return ((p.x - l.x1) * dx + (p.y - l.y1) * dy) / (dx * dx + dy * dy);
}

export type TrackedPoint = { id: number; point: Point };

/**
 * Follows detections from frame to frame by nearest neighbour on their reference
 * points. A detection is matched to a track only within `maxDist`; a track that is
 * not matched for more than `maxMissed` frames is dropped. Ids are never reused.
 * Two people who cross paths can swap ids, which is a limit of this simple tracker.
 */
export class CentroidTracker {
  private tracks = new Map<number, { point: Point; missed: number }>();
  private nextId = 1;

  constructor(
    private readonly maxDist = 0.3,
    private readonly maxMissed = 4,
  ) {}

  /** Feed this frame's points; returns the tracks that have a point this frame. */
  update(points: readonly Point[]): TrackedPoint[] {
    const pairs: { id: number; j: number; d: number }[] = [];
    for (const [id, t] of this.tracks) {
      points.forEach((p, j) => {
        const d = Math.hypot(p.x - t.point.x, p.y - t.point.y);
        if (d <= this.maxDist) pairs.push({ id, j, d });
      });
    }
    pairs.sort((a, b) => a.d - b.d || a.id - b.id || a.j - b.j);

    const usedTrack = new Set<number>();
    const usedPoint = new Set<number>();
    const out: TrackedPoint[] = [];
    for (const pr of pairs) {
      if (usedTrack.has(pr.id) || usedPoint.has(pr.j)) continue;
      usedTrack.add(pr.id);
      usedPoint.add(pr.j);
      const point = points[pr.j]!;
      this.tracks.set(pr.id, { point, missed: 0 });
      out.push({ id: pr.id, point });
    }
    for (const [id, t] of [...this.tracks]) {
      if (usedTrack.has(id)) continue;
      t.missed += 1;
      if (t.missed > this.maxMissed) this.tracks.delete(id);
    }
    points.forEach((point, j) => {
      if (usedPoint.has(j)) return;
      const id = this.nextId++;
      this.tracks.set(id, { point, missed: 0 });
      out.push({ id, point });
    });
    return out;
  }

  get size(): number {
    return this.tracks.size;
  }
}

export type Direction = "in" | "out";

type Side = { sign: -1 | 0 | 1; anchor: Point; pending: { sign: -1 | 1; n: number } | null; lastCrossAt: number; seenAt: number };

/**
 * Counts tracks crossing a directed line. A crossing is `in` when a track's reference
 * point goes from the negative to the positive side of `side()`, `out` for the reverse
 * (`invert` swaps them). Against jitter:
 *  - a track only changes side after it is more than `margin` (a fraction of the frame)
 *    away from the line on the new side, and stays there for `confirm` consecutive frames;
 *  - one track cannot cross twice within `minGapMs`;
 *  - the crossing must happen along the drawn segment (its ends plus a little slack), so
 *    walking past the end of the line does not count.
 */
export class LineCounter {
  private sides = new Map<number, Side>();

  constructor(
    private readonly line: Line,
    private readonly invert = false,
    private readonly opts: { margin?: number; confirm?: number; minGapMs?: number; slack?: number; forgetAfterMs?: number } = {},
  ) {}

  update(tracks: readonly TrackedPoint[], t: number): Direction[] {
    const margin = this.opts.margin ?? 0.025;
    const confirm = this.opts.confirm ?? 2;
    const minGap = this.opts.minGapMs ?? 800;
    const slack = this.opts.slack ?? 0.05;
    const forgetAfterMs = this.opts.forgetAfterMs ?? 3000;
    const len = lineLength(this.line);
    const events: Direction[] = [];

    for (const { id, point } of tracks) {
      const d = side(this.line, point) / len; // signed distance from the line, in frame fractions
      let st = this.sides.get(id);
      if (!st) {
        st = { sign: 0, anchor: point, pending: null, lastCrossAt: Number.NEGATIVE_INFINITY, seenAt: t };
        this.sides.set(id, st);
      }
      st.seenAt = t;
      if (Math.abs(d) < margin) continue; // inside the dead band: no information
      const s: -1 | 1 = d > 0 ? 1 : -1;
      if (st.sign === 0 || s === st.sign) {
        st.sign = s;
        st.anchor = point;
        st.pending = null;
        continue;
      }
      st.pending = st.pending && st.pending.sign === s ? { sign: s, n: st.pending.n + 1 } : { sign: s, n: 1 };
      if (st.pending.n < confirm) continue;

      const mid = { x: (st.anchor.x + point.x) / 2, y: (st.anchor.y + point.y) / 2 };
      const u = along(this.line, mid);
      const onSegment = u >= -slack && u <= 1 + slack;
      if (onSegment && t - st.lastCrossAt >= minGap) {
        const positive = s > 0; // negative -> positive is "in"
        events.push(positive !== this.invert ? "in" : "out");
        st.lastCrossAt = t;
      }
      st.sign = s;
      st.anchor = point;
      st.pending = null;
    }
    // A track the tracker still holds through a short dropout keeps its side; forget the rest by time.
    for (const [id, st] of this.sides) if (t - st.seenAt > forgetAfterMs) this.sides.delete(id);
    return events;
  }
}
