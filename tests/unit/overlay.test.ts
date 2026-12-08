import { describe, expect, it } from "vitest";
import { drawOverlay, type Ctx, type OverlayModel } from "../../src/overlay";
import { CHECK_DEFAULTS, type Check } from "../../src/protocol";

/** A drawing surface that records what was drawn, so tests can see where things landed. */
function recorder() {
  const calls: { op: string; args: number[]; text?: string }[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "",
    clearRect: (...a: number[]) => calls.push({ op: "clearRect", args: a }),
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    moveTo: (...a: number[]) => calls.push({ op: "moveTo", args: a }),
    lineTo: (...a: number[]) => calls.push({ op: "lineTo", args: a }),
    closePath: () => undefined,
    stroke: () => undefined,
    fill: () => undefined,
    fillRect: (...a: number[]) => calls.push({ op: "fillRect", args: a }),
    strokeRect: (...a: number[]) => calls.push({ op: "strokeRect", args: a }),
    fillText: (t: string, ...a: number[]) => calls.push({ op: "fillText", args: a, text: t }),
    measureText: (t: string) => ({ width: t.length * 6 }),
    setLineDash: () => undefined,
  };
  return { ctx: ctx as unknown as Ctx, calls };
}

const zone: Check = { id: "z", type: "zone", params: { ...CHECK_DEFAULTS.zone, name: "mat", x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };
const line: Check = { id: "l", type: "line_crossing", params: { ...CHECK_DEFAULTS.line_crossing, name: "door", x1: 0.5, y1: 0.1, x2: 0.5, y2: 0.9 } };
const base = (over: Partial<OverlayModel> = {}): OverlayModel => ({ checks: [], objects: [], state: {}, mirrored: false, ...over });

describe("drawOverlay", () => {
  it("draws a zone where its fractions say, and mirrors it for a mirrored preview", () => {
    const a = recorder();
    drawOverlay(a.ctx, 100, 100, base({ checks: [zone] }));
    expect(a.calls.find((c) => c.op === "strokeRect")!.args.map((n) => Math.round(n))).toEqual([10, 20, 30, 40]);
    const b = recorder();
    drawOverlay(b.ctx, 100, 100, base({ checks: [zone], mirrored: true }));
    const [x, y, w, h] = b.calls.find((c) => c.op === "strokeRect")!.args;
    expect([x, y, w, h].map((n) => Math.round(n!))).toEqual([60, 20, 30, 40]); // 1 - (0.1 + 0.3) = 0.6
  });

  it("labels zones and shows the counters of a line", () => {
    const r = recorder();
    drawOverlay(r.ctx, 200, 100, base({ checks: [zone, line], state: { l: { in: 3, out: 2, inside: 1 }, z: { present: true, count: 1, conf: 0.9, since: 0 } } }));
    const texts = r.calls.filter((c) => c.op === "fillText").map((c) => c.text);
    expect(texts).toContain("mat - occupied");
    expect(texts).toContain("door: in 3  out 2  inside 1");
    expect(texts).toContain("IN");
  });

  it("the arrow points toward the in side and flips with invert and with mirroring", () => {
    // vertical line top to bottom: "in" is toward the left (smaller x) unless inverted
    const tipX = (l: Check, mirrored: boolean) => {
      const r = recorder();
      drawOverlay(r.ctx, 100, 100, base({ checks: [l], mirrored }));
      const lines = r.calls.filter((c) => c.op === "lineTo");
      return lines[1]!.args[0]!; // lineTo #0 is the line's end, #1 the arrow's shaft end
    };
    const normal = tipX(line, false);
    const inverted = tipX({ ...line, params: { ...line.params, invert: true } }, false);
    expect(normal).toBeLessThan(50);
    expect(inverted).toBeGreaterThan(50);
    expect(tipX(line, true)).toBeGreaterThan(50); // mirrored: left of the frame is on the right of the screen
  });

  it("draws detection boxes and the reference point", () => {
    const r = recorder();
    drawOverlay(r.ctx, 100, 100, base({ objects: [{ label: "person", conf: 0.91, x: 0.5, y: 0.9, box: { x: 0.4, y: 0.5, w: 0.2, h: 0.4 } }] }));
    expect(r.calls.find((c) => c.op === "strokeRect")!.args.map((n) => Math.round(n))).toEqual([40, 50, 20, 40]);
    expect(r.calls.some((c) => c.op === "fillText" && c.text === "person 91%")).toBe(true);
    expect(r.calls.some((c) => c.op === "fillRect" && c.args[0] === 47 && c.args[1] === 87)).toBe(true); // 6px marker centred on (50, 90)
  });

  it("shows the live lights level next to its thresholds, only with a lights check", () => {
    const lights: Check = { id: "lt", type: "lights", params: { ...CHECK_DEFAULTS.lights } };
    const r = recorder();
    drawOverlay(r.ctx, 200, 100, base({ checks: [lights], brightness: 0.41, state: { lt: { on: true, level: 0.41, since: 0 } } }));
    expect(r.calls.some((c) => c.op === "fillText" && c.text === "lights 41% on")).toBe(true);
    const none = recorder();
    drawOverlay(none.ctx, 200, 100, base({ brightness: 0.41 }));
    expect(none.calls.some((c) => c.op === "fillText")).toBe(false);
  });

  it("draws the shape being dragged and survives an empty model", () => {
    const r = recorder();
    expect(() => drawOverlay(r.ctx, 100, 100, base())).not.toThrow();
    drawOverlay(r.ctx, 100, 100, base({ draft: { kind: "zone", a: { x: 0.2, y: 0.2 }, b: { x: 0.6, y: 0.5 } } }));
    expect(r.calls.filter((c) => c.op === "strokeRect").pop()!.args.map((n) => Math.round(n))).toEqual([20, 20, 40, 30]);
  });
});
