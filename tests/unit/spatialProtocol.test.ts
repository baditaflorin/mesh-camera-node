import { describe, expect, it } from "vitest";
import { CHECK_TYPES, isLightsState, isLineState, parseChecks, parseNodeLink } from "../../src/protocol";

const z = (params: Record<string, unknown>) => ({ id: "z", type: "zone", params });
const l = (params: Record<string, unknown>) => ({ id: "n", type: "line_crossing", params });

describe("zone validation", () => {
  it("accepts a rectangle and fills the defaults", () => {
    const { checks, unsupported } = parseChecks([z({ name: "front door", x: 0.1, y: 0.2, w: 0.3, h: 0.4 })]);
    expect(unsupported).toEqual([]);
    expect(checks[0]).toEqual({
      id: "z",
      type: "zone",
      params: { label: "person", minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000, name: "front door", x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    });
  });

  it("keeps dwellMs, label and the hold times", () => {
    const p = parseChecks([z({ name: "a", x: 0, y: 0, w: 1, h: 1, dwellMs: 30000, label: "Cat", presentAfterMs: 100 })]).checks[0]!.params;
    expect(p).toMatchObject({ dwellMs: 30000, label: "cat", presentAfterMs: 100 });
  });

  it.each([
    ["missing name", { x: 0, y: 0, w: 0.5, h: 0.5 }],
    ["bad name", { name: "a/b", x: 0, y: 0, w: 0.5, h: 0.5 }],
    ["name too long", { name: "x".repeat(33), x: 0, y: 0, w: 0.5, h: 0.5 }],
    ["missing coordinates", { name: "a", x: 0, y: 0, w: 0.5 }],
    ["zero width", { name: "a", x: 0.2, y: 0.2, w: 0, h: 0.5 }],
    ["zero height", { name: "a", x: 0.2, y: 0.2, w: 0.5, h: 0 }],
    ["x+w beyond the frame", { name: "a", x: 0.6, y: 0, w: 0.5, h: 0.5 }],
    ["y+h beyond the frame", { name: "a", x: 0, y: 0.6, w: 0.5, h: 0.5 }],
    ["negative x", { name: "a", x: -0.1, y: 0, w: 0.5, h: 0.5 }],
    ["not a number", { name: "a", x: "0.1", y: 0, w: 0.5, h: 0.5 }],
    ["bad label", { name: "a", x: 0, y: 0, w: 0.5, h: 0.5, label: "Bad Label!" }],
  ])("rejects %s as invalid", (_what, params) => {
    const { checks, unsupported } = parseChecks([z(params)]);
    expect(checks).toEqual([]);
    expect(unsupported).toEqual(["invalid"]);
  });

  it("accepts a rectangle that exactly fills the frame", () => {
    expect(parseChecks([z({ name: "all", x: 0, y: 0, w: 1, h: 1 })]).checks).toHaveLength(1);
  });
});

describe("line_crossing validation", () => {
  it("accepts a line, defaults invert to false and the label to person", () => {
    const p = parseChecks([l({ name: "door", x1: 0.5, y1: 0, x2: 0.5, y2: 1 })]).checks[0]!.params;
    expect(p).toMatchObject({ name: "door", x1: 0.5, y1: 0, x2: 0.5, y2: 1, invert: false, label: "person", minConfidence: 0.5 });
    expect(parseChecks([l({ name: "door", x1: 0.5, y1: 0, x2: 0.5, y2: 1, invert: true })]).checks[0]!.params.invert).toBe(true);
  });

  it.each([
    ["missing name", { x1: 0, y1: 0, x2: 1, y2: 1 }],
    ["missing point", { name: "a", x1: 0, y1: 0, x2: 1 }],
    ["out of the frame", { name: "a", x1: 0, y1: 0, x2: 1.2, y2: 1 }],
    ["a point, not a line", { name: "a", x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 }],
    ["a tiny line", { name: "a", x1: 0.5, y1: 0.5, x2: 0.505, y2: 0.5 }],
  ])("rejects %s as invalid", (_what, params) => {
    expect(parseChecks([l(params)]).unsupported).toEqual(["invalid"]);
  });
});

describe("lights validation", () => {
  it("fills the defaults", () => {
    expect(parseChecks([{ id: "lt", type: "lights" }]).checks[0]!.params).toEqual({ onAbove: 0.3, offBelow: 0.18, stableMs: 3000 });
  });

  it("takes custom thresholds and rejects an inverted band", () => {
    expect(parseChecks([{ id: "lt", type: "lights", params: { onAbove: 0.5, offBelow: 0.2, stableMs: 1000 } }]).checks[0]!.params).toEqual({
      onAbove: 0.5,
      offBelow: 0.2,
      stableMs: 1000,
    });
    expect(parseChecks([{ id: "lt", type: "lights", params: { onAbove: 0.2, offBelow: 0.4 } }]).unsupported).toEqual(["invalid"]);
    expect(parseChecks([{ id: "lt", type: "lights", params: { onAbove: 0.18 } }]).unsupported).toEqual(["invalid"]); // equal to the default offBelow
  });
});

describe("the new types are real types", () => {
  it("are listed so they are reported in caps", () => {
    expect(CHECK_TYPES).toEqual(expect.arrayContaining(["zone", "line_crossing", "lights"]));
  });

  it("arrive through a join link like any other check", () => {
    const x = {
      v: 1,
      name: "door",
      checks: [
        { id: "z1", type: "zone", params: { name: "mat", x: 0.1, y: 0.5, w: 0.4, h: 0.4 } },
        { id: "l1", type: "line_crossing", params: { name: "door", x1: 0.5, y1: 0, x2: 0.5, y2: 1 } },
        { id: "lt", type: "lights" },
        { id: "bad", type: "zone", params: { name: "nope" } },
      ],
    };
    const link = parseNodeLink(x);
    expect(link.checks.map((c) => c.type)).toEqual(["zone", "line_crossing", "lights"]);
    expect(link.unsupported).toEqual(["invalid"]);
  });

  it("state shapes can be told apart", () => {
    expect(isLineState({ in: 1, out: 0, inside: 1 })).toBe(true);
    expect(isLightsState({ on: true, level: 0.4, since: 1 })).toBe(true);
    expect(isLineState({ count: 1, conf: 0.9, since: 1 })).toBe(false);
    expect(isLightsState({ present: true, count: 1, conf: 0.9, since: 1 })).toBe(false);
  });
});
