import { describe, expect, it } from "vitest";
import { CentroidTracker, LineCounter, inRect, side, type Line, type Point } from "../../src/tracking";

describe("side()", () => {
  // the formula from PROTOCOL.md: (x2-x1)*(py-y1) - (y2-y1)*(px-x1)
  it("is positive on one side of a directed line, negative on the other, zero on it", () => {
    const l: Line = { x1: 0.5, y1: 0, x2: 0.5, y2: 1 }; // top to bottom
    expect(side(l, { x: 0.2, y: 0.5 })).toBeCloseTo(0.3);
    expect(side(l, { x: 0.8, y: 0.5 })).toBeCloseTo(-0.3);
    expect(side(l, { x: 0.5, y: 0.7 })).toBeCloseTo(0);
  });

  it("flips when the line is reversed", () => {
    const l: Line = { x1: 0.5, y1: 1, x2: 0.5, y2: 0 };
    expect(side(l, { x: 0.2, y: 0.5 })).toBeCloseTo(-0.3);
  });
});

describe("inRect", () => {
  it("includes the edges", () => {
    const r = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
    expect(inRect({ x: 0.2, y: 0.2 }, r)).toBe(true);
    expect(inRect({ x: 0.6, y: 0.6 }, r)).toBe(true);
    expect(inRect({ x: 0.61, y: 0.4 }, r)).toBe(false);
    expect(inRect({ x: 0.4, y: 0.19 }, r)).toBe(false);
  });
});

describe("CentroidTracker", () => {
  it("keeps an id for a point that moves a little", () => {
    const t = new CentroidTracker();
    const a = t.update([{ x: 0.2, y: 0.5 }]);
    const b = t.update([{ x: 0.27, y: 0.5 }]);
    expect(b[0]!.id).toBe(a[0]!.id);
  });

  it("starts a new track for a point that is too far away", () => {
    const t = new CentroidTracker(0.3);
    const a = t.update([{ x: 0.1, y: 0.5 }]);
    const b = t.update([{ x: 0.9, y: 0.5 }]);
    expect(b[0]!.id).not.toBe(a[0]!.id);
  });

  it("matches two people to their own tracks, not each other's", () => {
    const t = new CentroidTracker();
    const first = t.update([{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }]);
    const left = first.find((p) => p.point.x === 0.2)!.id;
    const right = first.find((p) => p.point.x === 0.8)!.id;
    const next = t.update([{ x: 0.78, y: 0.5 }, { x: 0.24, y: 0.5 }]); // listed in the other order
    expect(next.find((p) => p.point.x === 0.24)!.id).toBe(left);
    expect(next.find((p) => p.point.x === 0.78)!.id).toBe(right);
  });

  it("keeps a track through a short dropout, then forgets it; ids are not reused", () => {
    const t = new CentroidTracker(0.3, 2);
    const id = t.update([{ x: 0.5, y: 0.5 }])[0]!.id;
    t.update([]);
    t.update([]);
    expect(t.update([{ x: 0.52, y: 0.5 }])[0]!.id).toBe(id); // 2 missed frames: still there
    t.update([]);
    t.update([]);
    t.update([]); // 3 missed: dropped
    expect(t.size).toBe(0);
    expect(t.update([{ x: 0.52, y: 0.5 }])[0]!.id).toBeGreaterThan(id);
  });
});

/** Walk one track along `path`, one point per 200 ms, and collect the crossings. */
function walk(counter: LineCounter, path: Point[], startT = 0, id = 1) {
  const out: string[] = [];
  path.forEach((point, i) => out.push(...counter.update([{ id, point }], startT + i * 200)));
  return out;
}
const line: Line = { x1: 0.5, y1: 0, x2: 0.5, y2: 1 }; // top to bottom: side > 0 on the left
const across = (from: number, to: number, y = 0.8, step = 0.08): Point[] => {
  const pts: Point[] = [];
  const n = Math.round(Math.abs(to - from) / step);
  for (let i = 0; i <= n; i++) pts.push({ x: from + ((to - from) * i) / n, y });
  return pts;
};

describe("LineCounter", () => {
  it("negative to positive is in, positive to negative is out", () => {
    // for this line the positive side is the LEFT, so walking right to left is "in"
    expect(walk(new LineCounter(line), across(0.9, 0.1))).toEqual(["in"]);
    expect(walk(new LineCounter(line), across(0.1, 0.9))).toEqual(["out"]);
  });

  it("invert swaps the directions", () => {
    expect(walk(new LineCounter(line, true), across(0.9, 0.1))).toEqual(["out"]);
    expect(walk(new LineCounter(line, true), across(0.1, 0.9))).toEqual(["in"]);
  });

  it("counts one event per crossing, in each direction, for a track that goes there and back", () => {
    const there = across(0.9, 0.1);
    const back = across(0.1, 0.9);
    expect(walk(new LineCounter(line), [...there, ...back])).toEqual(["in", "out"]);
  });

  it("ignores jitter around the line", () => {
    const c = new LineCounter(line);
    const jitter: Point[] = [];
    for (let i = 0; i < 20; i++) jitter.push({ x: 0.5 + (i % 2 === 0 ? 0.015 : -0.015), y: 0.8 }); // inside the dead band
    expect(walk(c, [...across(0.9, 0.55), ...jitter])).toEqual([]);
  });

  it("does not double count a track that flickers across with big jumps every frame", () => {
    const c = new LineCounter(line);
    const flicker: Point[] = [{ x: 0.7, y: 0.8 }];
    for (let i = 0; i < 20; i++) flicker.push({ x: i % 2 === 0 ? 0.3 : 0.7, y: 0.8 }); // flips side every frame
    expect(walk(c, flicker)).toEqual([]); // never stays on a side for 2 frames
  });

  it("ignores a track that passes the end of the segment", () => {
    const short: Line = { x1: 0.5, y1: 0.4, x2: 0.5, y2: 0.6 };
    expect(walk(new LineCounter(short), across(0.9, 0.1, 0.95))).toEqual([]); // far below the drawn segment
    expect(walk(new LineCounter(short), across(0.9, 0.1, 0.5))).toEqual(["in"]);
  });

  it("works with a diagonal line", () => {
    const diag: Line = { x1: 0, y1: 0, x2: 1, y2: 1 };
    const sideOf = (p: Point) => side(diag, p);
    const from = { x: 0.8, y: 0.2 };
    const to = { x: 0.2, y: 0.8 };
    expect(sideOf(from)).toBeLessThan(0);
    expect(sideOf(to)).toBeGreaterThan(0);
    const path: Point[] = [];
    for (let i = 0; i <= 8; i++) path.push({ x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
    expect(walk(new LineCounter(diag), path)).toEqual(["in"]); // negative to positive
  });

  it("keeps a track's side through a gap in its frames", () => {
    const c = new LineCounter(line);
    const out: string[] = [];
    out.push(...c.update([{ id: 1, point: { x: 0.8, y: 0.8 } }], 0));
    // two frames with no detection (the tracker still holds the track), then it is on the other side
    out.push(...c.update([], 200), ...c.update([], 400));
    out.push(...c.update([{ id: 1, point: { x: 0.3, y: 0.8 } }], 600));
    out.push(...c.update([{ id: 1, point: { x: 0.25, y: 0.8 } }], 800));
    expect(out).toEqual(["in"]);
  });

  it("does not count the same track twice within the minimum gap", () => {
    const c = new LineCounter(line, false, { minGapMs: 5000 });
    const a = walk(c, across(0.9, 0.1)); // in
    const b = walk(c, across(0.1, 0.9), 2000); // straight back: within the gap
    expect([...a, ...b]).toEqual(["in"]);
  });
});
