import { describe, expect, it } from "vitest";
import {
  flipLine,
  inDirection,
  lineFromDrag,
  newLightsCheck,
  newLineCheck,
  newZoneCheck,
  rectFromDrag,
  removeCheck,
  renameCheck,
  toFrame,
  toScreen,
} from "../../src/draw";
import { parseChecks } from "../../src/protocol";
import { side } from "../../src/tracking";

const view = { w: 400, h: 300, mirrored: false };
const mirror = { ...view, mirrored: true };

describe("coordinates", () => {
  it("maps pixels to frame fractions and back", () => {
    expect(toFrame(100, 75, view)).toEqual({ x: 0.25, y: 0.25 });
    expect(toScreen({ x: 0.25, y: 0.25 }, view)).toEqual({ x: 100, y: 75 });
  });

  it("a mirrored preview flips x only, and the two directions agree", () => {
    expect(toFrame(100, 75, mirror)).toEqual({ x: 0.75, y: 0.25 });
    expect(toScreen({ x: 0.75, y: 0.25 }, mirror)).toEqual({ x: 100, y: 75 });
    const p = { x: 0.3, y: 0.6 };
    const back = toFrame(toScreen(p, mirror).x, toScreen(p, mirror).y, mirror);
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it("clamps a pointer that left the preview", () => {
    expect(toFrame(-50, 999, view)).toEqual({ x: 0, y: 1 });
    expect(toFrame(10, 10, { w: 0, h: 0, mirrored: false })).toEqual({ x: 0, y: 0 });
  });
});

describe("drags", () => {
  it("a rectangle can be dragged from any corner", () => {
    const want = { x: 0.2, y: 0.3, w: 0.4, h: 0.5 };
    expect(rectFromDrag({ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.8 })).toEqual(want);
    expect(rectFromDrag({ x: 0.6, y: 0.8 }, { x: 0.2, y: 0.3 })).toEqual(want);
    expect(rectFromDrag({ x: 0.6, y: 0.3 }, { x: 0.2, y: 0.8 })).toEqual(want);
  });

  it("a tiny drag (a tap) makes nothing", () => {
    expect(rectFromDrag({ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.52 })).toBeNull();
    expect(rectFromDrag({ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.11 })).toBeNull(); // too flat
    expect(lineFromDrag({ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.5 })).toBeNull();
  });

  it("a line keeps the direction it was dragged in", () => {
    expect(lineFromDrag({ x: 0.5, y: 0.1 }, { x: 0.5, y: 0.9 })).toEqual({ x1: 0.5, y1: 0.1, x2: 0.5, y2: 0.9 });
    expect(lineFromDrag({ x: 0.5, y: 0.9 }, { x: 0.5, y: 0.1 })).toEqual({ x1: 0.5, y1: 0.9, x2: 0.5, y2: 0.1 });
  });

  it("drawn shapes are valid checks", () => {
    const r = rectFromDrag({ x: 0.05, y: 0.4 }, { x: 0.95, y: 1 })!;
    const l = lineFromDrag({ x: 0.5, y: 0 }, { x: 0.5, y: 1 })!;
    const checks = [newZoneCheck([], r), newLineCheck([], l), newLightsCheck([])!];
    const parsed = parseChecks(checks);
    expect(parsed.unsupported).toEqual([]);
    expect(parsed.checks.map((c) => c.type)).toEqual(["zone", "line_crossing", "lights"]);
  });
});

describe("the in direction", () => {
  const down = { x1: 0.5, y1: 0, x2: 0.5, y2: 1 };

  it("points to the positive side of side(), so crossing it counts as in", () => {
    const dir = inDirection(down, false);
    expect(dir.x).toBeCloseTo(-1); // the positive side of a top-to-bottom line is the left
    expect(dir.y).toBeCloseTo(0);
    const p = { x: 0.5, y: 0.5 };
    expect(side(down, { x: p.x + dir.x * 0.1, y: p.y + dir.y * 0.1 })).toBeGreaterThan(0);
  });

  it("invert points the other way", () => {
    const dir = inDirection(down, true);
    expect(dir.x).toBeCloseTo(1);
    const p = { x: 0.5, y: 0.5 };
    expect(side(down, { x: p.x + dir.x * 0.1, y: p.y + dir.y * 0.1 })).toBeLessThan(0);
  });

  it("is a unit vector for a diagonal line, and agrees with side() there too", () => {
    const diag = { x1: 0.1, y1: 0.2, x2: 0.9, y2: 0.8 };
    const dir = inDirection(diag, false);
    expect(Math.hypot(dir.x, dir.y)).toBeCloseTo(1);
    const mid = { x: 0.5, y: 0.5 };
    expect(side(diag, { x: mid.x + dir.x * 0.1, y: mid.y + dir.y * 0.1 })).toBeGreaterThan(0);
  });
});

describe("editing the list", () => {
  const r = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };

  it("gives new zones and lines unique ids and names", () => {
    const z1 = newZoneCheck([], r);
    const z2 = newZoneCheck([z1], r);
    const l1 = newLineCheck([z1, z2], { x1: 0.5, y1: 0, x2: 0.5, y2: 1 });
    expect([z1.id, z2.id, l1.id]).toEqual(["zone1", "zone2", "line1"]);
    expect([z1.params.name, z2.params.name, l1.params.name]).toEqual(["zone 1", "zone 2", "line 1"]);
    // a deleted id is reused, but never one that exists
    expect(newZoneCheck([z2], r).id).toBe("zone1");
  });

  it("adds one lights check, not two", () => {
    const l = newLightsCheck([])!;
    expect(l).toMatchObject({ id: "lights", type: "lights" });
    expect(newLightsCheck([l])).toBeNull();
  });

  it("renames a zone or line with a valid name only", () => {
    const z = newZoneCheck([], r);
    expect(renameCheck([z], z.id, "  Front door ")![0]!.params.name).toBe("Front door");
    for (const bad of ["", "   ", "a/b", "x".repeat(33), "<b>"]) expect(renameCheck([z], z.id, bad)).toBeNull();
    const lights = newLightsCheck([])!;
    expect(renameCheck([lights], lights.id, "kitchen")![0]).toEqual(lights); // only zones and lines have names
  });

  it("flips a line and leaves everything else alone", () => {
    const l = newLineCheck([], { x1: 0.5, y1: 0, x2: 0.5, y2: 1 });
    const z = newZoneCheck([l], r);
    const once = flipLine([l, z], l.id);
    expect(once[0]!.params.invert).toBe(true);
    expect(once[1]).toBe(z);
    expect(flipLine(once, l.id)[0]!.params.invert).toBe(false);
  });

  it("removes by id", () => {
    const z = newZoneCheck([], r);
    const l = newLightsCheck([])!;
    expect(removeCheck([z, l], z.id)).toEqual([l]);
    expect(removeCheck([z, l], "nope")).toEqual([z, l]);
  });
});

describe("an area with an intent", () => {
  const r = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };

  it("takes the chosen name and thing, and numbers a second one of the same name", () => {
    const first = newZoneCheck([], r, { name: "Driveway", label: "car" });
    expect(first.params).toMatchObject({ name: "Driveway", label: "car" });
    expect(newZoneCheck([first], r, { name: "Driveway", label: "car" }).params.name).toBe("Driveway 1");
  });

  it("falls back to a numbered name when the typed one is not usable", () => {
    expect(newLineCheck([], { x1: 0, y1: 0, x2: 1, y2: 1 }, { name: "a/b", label: "person" }).params.name).toBe("line 1");
  });
});
