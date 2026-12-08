import { describe, expect, it } from "vitest";
import { Engine, type Detection, type Observation } from "../../src/engine";
import { CHECK_DEFAULTS, type CamEvent, type Check } from "../../src/protocol";

const zone = (over: Check["params"] = {}): Check => ({
  id: "z1",
  type: "zone",
  params: { ...CHECK_DEFAULTS.zone, name: "door", x: 0.6, y: 0.4, w: 0.3, h: 0.5, ...over },
});
const lineCheck = (over: Check["params"] = {}): Check => ({
  id: "l1",
  type: "line_crossing",
  params: { ...CHECK_DEFAULTS.line_crossing, name: "door", x1: 0.5, y1: 0, x2: 0.5, y2: 1, ...over },
});
const lights = (over: Check["params"] = {}): Check => ({ id: "lt", type: "lights", params: { ...CHECK_DEFAULTS.lights, ...over } });

const at = (x: number, y: number, conf = 0.9, label = "person"): Detection => ({ label, conf, x, y });
const frame = (...objects: Detection[]): Observation => ({ objects });

/** Feed `obs` every 200 ms from `from` to `to` (inclusive). */
function feed(e: Engine, obs: Observation, from: number, to: number, step = 200): CamEvent[] {
  const out: CamEvent[] = [];
  for (let t = from; t <= to; t += step) out.push(...e.observe(obs, t));
  return out;
}

describe("zone", () => {
  it("is present once a person's feet are inside for presentAfterMs, absent after absentAfterMs", () => {
    const e = new Engine("i");
    e.setChecks([zone()], 0);
    expect(feed(e, frame(at(0.7, 0.8)), 0, 400)).toEqual([]); // not held long enough
    const present = feed(e, frame(at(0.7, 0.8)), 600, 2000);
    expect(present).toHaveLength(1);
    expect(present[0]).toMatchObject({ id: "i-1", check: "z1", type: "zone", state: "present", count: 1, conf: 0.9 });
    expect(feed(e, frame(), 2200, 6800)).toEqual([]); // empty, but not for 5 s yet
    const absent = feed(e, frame(), 7000, 7200);
    expect(absent).toHaveLength(1);
    expect(absent[0]).toMatchObject({ state: "absent", count: 0 });
  });

  it("ignores people outside the rectangle and detections with no position", () => {
    const e = new Engine("i");
    e.setChecks([zone()], 0);
    const noPosition: Detection = { label: "person", conf: 0.9 };
    // outside the rectangle, or with no position: nobody is in the zone, so the baseline is "absent" after the hold
    expect(feed(e, frame(at(0.3, 0.8), at(0.7, 0.2), noPosition), 0, 5200).map((x) => x.state)).toEqual(["absent"]);
    expect(e.state().z1).toMatchObject({ present: false, count: 0 });
  });

  it("uses the bottom centre: the same person is in or out depending on where the feet are", () => {
    const e = new Engine("i");
    e.setChecks([zone({ y: 0.7, h: 0.3 })], 0); // a strip along the floor
    // the head would be inside the strip's rows, the feet (y=0.65) are above it: not inside
    expect(feed(e, frame(at(0.7, 0.65)), 0, 1000)).toEqual([]); // not inside, so no "present"
    expect(feed(e, frame(at(0.7, 0.75)), 1200, 2200).map((x) => x.state)).toEqual(["present"]);
  });

  it("counts everyone inside and respects label and minConfidence", () => {
    const e = new Engine("i");
    e.setChecks([zone({ minConfidence: 0.6 })], 0);
    const ev = feed(e, frame(at(0.7, 0.8, 0.9), at(0.8, 0.7, 0.7), at(0.65, 0.6, 0.4), at(0.75, 0.8, 0.9, "cat")), 0, 1000);
    expect(ev.map((x) => [x.state, x.count])).toEqual([["present", 2]]);
    const cats = new Engine("c");
    cats.setChecks([zone({ label: "cat" })], 0);
    expect(feed(cats, frame(at(0.75, 0.8, 0.9, "cat")), 0, 1000).map((x) => x.state)).toEqual(["present"]);
  });

  it("fires one dwell after dwellMs, with ms, and again only after the zone emptied and was re-entered", () => {
    const e = new Engine("i");
    e.setChecks([zone({ dwellMs: 3000 })], 0);
    const first = feed(e, frame(at(0.7, 0.8)), 0, 8000);
    expect(first.map((x) => x.state)).toEqual(["present", "dwell"]);
    const dwell = first[1]!;
    expect(dwell.ms).toBeGreaterThanOrEqual(3000);
    expect(dwell.ms).toBeLessThan(3400); // measured from when the person entered, not from "present"
    expect(dwell).toMatchObject({ type: "zone", check: "z1", count: 1 });
    // left for a short moment: the stay is not interrupted, no second dwell
    expect(feed(e, frame(), 8200, 9400).map((x) => x.state)).toEqual([]);
    expect(feed(e, frame(at(0.7, 0.8)), 9600, 14000)).toEqual([]);
    // really left (absent), came back: a new stay, a new dwell
    const leave = feed(e, frame(), 14200, 20000).map((x) => x.state);
    expect(leave).toEqual(["absent"]);
    const again = feed(e, frame(at(0.7, 0.8)), 20200, 26000).map((x) => x.state);
    expect(again).toEqual(["present", "dwell"]);
  });

  it("emits no dwell without dwellMs", () => {
    const e = new Engine("i");
    e.setChecks([zone()], 0);
    expect(feed(e, frame(at(0.7, 0.8)), 0, 20000).map((x) => x.state)).toEqual(["present"]);
  });

  it("stays silent when no object detection ran", () => {
    const e = new Engine("i");
    e.setChecks([zone()], 0);
    expect(feed(e, {}, 0, 5000)).toEqual([]);
  });

  it("publishes its state like a presence check", () => {
    const e = new Engine("i");
    e.setChecks([zone()], 0);
    feed(e, frame(at(0.7, 0.8), at(0.8, 0.8)), 0, 1000);
    expect(e.state().z1).toMatchObject({ present: true, count: 2 });
  });
});

describe("line_crossing", () => {
  /** A person walking along y=0.8 from x0 to x1 in steps of 0.08, one frame per 200 ms. */
  function walk(e: Engine, x0: number, x1: number, t0: number): { events: CamEvent[]; end: number } {
    const events: CamEvent[] = [];
    const n = Math.round(Math.abs(x1 - x0) / 0.08);
    let t = t0;
    for (let i = 0; i <= n; i++, t += 200) events.push(...e.observe(frame(at(x0 + ((x1 - x0) * i) / n, 0.8)), t));
    return { events, end: t };
  }

  it("emits in / out with the running number inside, one event per crossing", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck()], 0);
    // the line is top to bottom: the positive side is the left, so right-to-left is "in"
    const a = walk(e, 0.9, 0.1, 0);
    expect(a.events).toHaveLength(1);
    expect(a.events[0]).toMatchObject({ id: "i-1", check: "l1", type: "line_crossing", state: "in", count: 1 });
    expect(a.events[0]).not.toHaveProperty("conf"); // no confidence on a crossing
    const b = walk(e, 0.1, 0.9, a.end + 2000);
    expect(b.events).toHaveLength(1);
    expect(b.events[0]).toMatchObject({ state: "out", count: 0 });
    expect(e.state().l1).toEqual({ in: 1, out: 1, inside: 0 });
  });

  it("counts several people in, and out again", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck()], 0);
    let t = 0;
    const states: string[] = [];
    for (const [x0, x1] of [[0.9, 0.1], [0.9, 0.1], [0.9, 0.1], [0.1, 0.9]] as const) {
      const r = walk(e, x0, x1, t);
      t = r.end + 3000; // the previous track has gone before the next person arrives
      states.push(...r.events.map((ev) => `${ev.state}${ev.count}`));
    }
    expect(states).toEqual(["in1", "in2", "in3", "out2"]);
    expect(e.state().l1).toEqual({ in: 3, out: 1, inside: 2 });
  });

  it("never lets the number inside go below 0 (an out before any in)", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck()], 0);
    const first = walk(e, 0.1, 0.9, 0);
    expect(first.events[0]).toMatchObject({ state: "out", count: 0 });
    expect(e.state().l1).toEqual({ in: 0, out: 1, inside: 0 });
    const second = walk(e, 0.9, 0.1, first.end + 3000);
    expect(second.events[0]).toMatchObject({ state: "in", count: 1 }); // 1, not 0: the clamp is per event
  });

  it("invert swaps in and out", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck({ invert: true })], 0);
    expect(walk(e, 0.9, 0.1, 0).events[0]).toMatchObject({ state: "out" });
  });

  it("ignores other labels and detections below minConfidence", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck({ minConfidence: 0.6 })], 0);
    const events: CamEvent[] = [];
    for (let i = 0; i <= 10; i++) {
      const x = 0.9 - i * 0.08;
      events.push(...e.observe(frame(at(x, 0.8, 0.4), at(x, 0.8, 0.9, "dog")), i * 200));
    }
    expect(events).toEqual([]);
  });

  it("keeps its counts when the checks are re-applied unchanged", () => {
    const e = new Engine("i");
    e.setChecks([lineCheck()], 0);
    walk(e, 0.9, 0.1, 0);
    e.setChecks([lineCheck()], 9000); // the page re-sets identical checks
    expect(e.state().l1).toEqual({ in: 1, out: 0, inside: 1 });
    e.setChecks([lineCheck({ invert: true })], 9500); // a changed check starts over
    expect(e.state().l1).toEqual({ in: 0, out: 0, inside: 0 });
  });
});

describe("lights", () => {
  const level = (b: number): Observation => ({ brightness: b });

  it("emits a baseline on after stableMs of a bright frame, with the level", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    expect(feed(e, level(0.55), 0, 2800)).toEqual([]);
    const ev = feed(e, level(0.55), 3000, 3200);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ id: "i-1", check: "lt", type: "lights", state: "on", level: 0.55 });
    expect(ev[0]).not.toHaveProperty("count");
  });

  it("goes off when it stays dark for stableMs", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    feed(e, level(0.55), 0, 3200);
    expect(feed(e, level(0.08), 3400, 6200)).toEqual([]);
    const ev = feed(e, level(0.08), 6400, 6600);
    expect(ev.map((x) => [x.state, x.level])).toEqual([["off", 0.08]]);
  });

  it("ignores a flicker shorter than stableMs", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    feed(e, level(0.55), 0, 3200); // on
    expect(feed(e, level(0.08), 3400, 4600)).toEqual([]); // dark for 1.2 s
    expect(feed(e, level(0.55), 4800, 9000)).toEqual([]); // back on: nothing changed
    expect(e.state().lt).toMatchObject({ on: true });
  });

  it("hysteresis: a level between offBelow and onAbove changes nothing and restarts the hold", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    feed(e, level(0.55), 0, 3200); // on
    expect(feed(e, level(0.24), 3400, 20000)).toEqual([]); // in the dead band forever: still on
    // dark for 2 s, then a dead-band reading restarts the hold, then dark again: needs a full stableMs from there
    feed(e, level(0.1), 20200, 22000);
    feed(e, level(0.24), 22200, 22200);
    expect(feed(e, level(0.1), 22400, 25000)).toEqual([]);
    expect(feed(e, level(0.1), 25200, 25600).map((x) => x.state)).toEqual(["off"]);
  });

  it("starting in the dead band says nothing until it is clearly on or off", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    expect(feed(e, level(0.24), 0, 10000)).toEqual([]);
    expect(e.state().lt).toEqual({ level: 0.24, since: 0 }); // no `on` yet
  });

  it("uses its own thresholds", () => {
    const e = new Engine("i");
    e.setChecks([lights({ onAbove: 0.6, offBelow: 0.5, stableMs: 0 })], 0);
    expect(feed(e, level(0.55), 0, 1000)).toEqual([]);
    expect(feed(e, level(0.7), 1200, 1200).map((x) => x.state)).toEqual(["on"]);
  });

  it("stays silent when no brightness was measured", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    expect(feed(e, { objects: [] }, 0, 10000)).toEqual([]);
  });

  it("publishes live level and on/off", () => {
    const e = new Engine("i");
    e.setChecks([lights()], 0);
    feed(e, level(0.41234), 0, 3200);
    expect(e.state().lt).toMatchObject({ on: true, level: 0.412 });
  });
});

describe("existing checks keep working next to the new ones", () => {
  it("runs presence, a zone, a line and lights on the same frames", () => {
    const e = new Engine("i");
    const presence: Check = { id: "p", type: "person_presence", params: { ...CHECK_DEFAULTS.person_presence } };
    e.setChecks([presence, zone(), lineCheck(), lights()], 0);
    const kinds = new Set<string>();
    for (let i = 0; i <= 60; i++) {
      const x = Math.max(0.05, 0.95 - i * 0.03); // walks left, then stands at the left edge
      for (const ev of e.observe({ objects: [at(x, 0.8)], brightness: 0.5 }, i * 200)) kinds.add(`${ev.type}:${ev.state}`);
    }
    expect([...kinds].sort()).toEqual(["lights:on", "line_crossing:in", "person_presence:present", "zone:absent", "zone:present"].sort());
  });
});
