import { describe, expect, it } from "vitest";
import { meanBrightness, simObservation, toDetection } from "../../src/detectors";
import { Engine } from "../../src/engine";
import { CHECK_DEFAULTS, type CamEvent, type Check } from "../../src/protocol";

describe("toDetection", () => {
  it("turns a pixel box into fractions of the frame and a bottom-centre reference point", () => {
    const d = toDetection("Person", 0.8, { originX: 160, originY: 120, width: 80, height: 240 }, 640, 480);
    expect(d.label).toBe("person");
    expect(d.box).toEqual({ x: 0.25, y: 0.25, w: 0.125, h: 0.5 });
    expect(d.x).toBeCloseTo(0.3125, 4); // centre of x: 0.25 + 0.125/2
    expect(d.y).toBeCloseTo(0.75, 4); // the bottom edge: 0.25 + 0.5
  });

  it("clamps a box that sticks out of the frame", () => {
    const d = toDetection("person", 0.9, { originX: -20, originY: 400, width: 200, height: 200 }, 640, 480);
    expect(d.box!.x).toBe(0);
    expect(d.box!.y).toBeCloseTo(400 / 480, 3);
    expect(d.y).toBe(1);
    expect(d.box!.w).toBeCloseTo(180 / 640, 3);
  });

  it("has no position without a box or a frame size, so zones and lines ignore it", () => {
    expect(toDetection("cat", 0.7, undefined, 640, 480)).toEqual({ label: "cat", conf: 0.7 });
    const noSize = toDetection("cat", 0.7, { originX: 1, originY: 1, width: 5, height: 5 }, 0, 0);
    expect(noSize.x).toBeUndefined();
    expect(noSize.box).toBeUndefined();
  });
});

describe("meanBrightness", () => {
  const solid = (r: number, g: number, b: number, n = 16) => new Uint8ClampedArray(Array.from({ length: n * 4 }, (_, i) => [r, g, b, 255][i % 4]!));

  it("is 0 for black and 1 for white", () => {
    expect(meanBrightness(solid(0, 0, 0))).toBe(0);
    expect(meanBrightness(solid(255, 255, 255))).toBeCloseTo(1, 5);
  });

  it("weights green most, like the motion check does", () => {
    expect(meanBrightness(solid(0, 255, 0))).toBeCloseTo(0.587, 3);
    expect(meanBrightness(solid(255, 0, 0))).toBeCloseTo(0.299, 3);
  });

  it("averages a half-lit frame", () => {
    const f = solid(0, 0, 0, 10);
    for (let i = 0; i < 5; i++) f.fill(255, i * 4, i * 4 + 3);
    expect(meanBrightness(f)).toBeCloseTo(0.5, 2);
  });

  it("is 0 for an empty frame", () => {
    expect(meanBrightness(new Uint8ClampedArray(0))).toBe(0);
  });
});

describe("simulated scene", () => {
  it("gives every detection a position and a box inside the frame", () => {
    for (let t = 0; t < 12_000; t += 100) {
      for (const o of simObservation(t).objects!) {
        expect(o.x).toBeGreaterThanOrEqual(0);
        expect(o.x).toBeLessThanOrEqual(1);
        expect(o.y).toBeGreaterThanOrEqual(0);
        expect(o.y).toBeLessThanOrEqual(1);
        expect(o.box).toBeDefined();
      }
    }
  });

  it("walks a person left to right, then back, so a vertical line sees an out and an in", () => {
    const x = (t: number) => simObservation(t).objects!.find((o) => o.label === "person")!.x!;
    expect(x(0)).toBeCloseTo(0.1, 2);
    expect(x(1_900)).toBeGreaterThan(0.8);
    expect(x(2_100)).toBeGreaterThan(0.8);
    expect(x(3_900)).toBeLessThan(0.2);
  });

  it("is lit for the first half of the cycle and dark for the rest", () => {
    expect(simObservation(1_000).brightness).toBeGreaterThan(0.3);
    expect(simObservation(5_900).brightness).toBeGreaterThan(0.3);
    expect(simObservation(6_100).brightness).toBeLessThan(0.18);
    expect(simObservation(11_900).brightness).toBeLessThan(0.18);
  });

  it("produces zone, line and lights events from checks over a few cycles", () => {
    const e = new Engine("sim");
    const checks: Check[] = [
      { id: "z", type: "zone", params: { ...CHECK_DEFAULTS.zone, name: "right", x: 0.6, y: 0.4, w: 0.4, h: 0.6 } },
      { id: "l", type: "line_crossing", params: { ...CHECK_DEFAULTS.line_crossing, name: "mid", x1: 0.5, y1: 0, x2: 0.5, y2: 1 } },
      { id: "lt", type: "lights", params: { ...CHECK_DEFAULTS.lights } },
    ];
    e.setChecks(checks, 0);
    const seen: string[] = [];
    for (let t = 0; t <= 36_000; t += 200) for (const ev of e.observe(simObservation(t), t) as CamEvent[]) seen.push(`${ev.type}:${ev.state}`);
    const uniq = new Set(seen);
    for (const want of ["zone:present", "zone:absent", "line_crossing:in", "line_crossing:out", "lights:on", "lights:off"]) expect(uniq, want).toContain(want);
  });
});
