import { describe, expect, it } from "vitest";
import { Engine, requirements, type Observation } from "../../src/engine";
import { simObservation } from "../../src/detectors";
import { CHECK_DEFAULTS, EVENT_RING, type Check } from "../../src/protocol";

const presence = (over: Partial<Check["params"]> = {}): Check => ({
  id: "p",
  type: "person_presence",
  params: { ...CHECK_DEFAULTS.person_presence, ...over },
});
const counter = (over: Partial<Check["params"]> = {}): Check => ({
  id: "n",
  type: "person_count",
  params: { ...CHECK_DEFAULTS.person_count, ...over },
});

const person = (conf = 0.9): Observation => ({ objects: [{ label: "person", conf }] });
const nobody: Observation = { objects: [] };

/** Feed `obs` every 100 ms from `from` to `to` (inclusive) and collect the events. */
function feed(e: Engine, obs: Observation, from: number, to: number, step = 100) {
  const out = [];
  for (let t = from; t <= to; t += step) out.push(...e.observe(obs, t));
  return out;
}

describe("presence", () => {
  it("needs the person to hold before it emits present, and emits once", () => {
    const e = new Engine("i");
    e.setChecks([presence()], 0);
    expect(feed(e, person(), 0, 500)).toEqual([]);
    const ev = feed(e, person(), 600, 3000);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ id: "i-1", check: "p", type: "person_presence", state: "present", count: 1, conf: 0.9, t: 600 });
  });

  it("ignores a flicker shorter than absentAfterMs, then emits absent after the hold", () => {
    const e = new Engine("i");
    e.setChecks([presence()], 0);
    feed(e, person(), 0, 1000);
    expect(feed(e, nobody, 1100, 4000)).toEqual([]);
    expect(feed(e, person(), 4100, 6000)).toEqual([]);
    const ev = feed(e, nobody, 6100, 12000);
    expect(ev.map((x) => x.state)).toEqual(["absent"]);
    expect(ev[0]!.t).toBe(11100);
    expect(ev[0]).toMatchObject({ count: 0, conf: 0 });
  });

  it("emits a baseline absent when nobody is ever seen", () => {
    const e = new Engine("i");
    e.setChecks([presence()], 0);
    const ev = feed(e, nobody, 0, 6000);
    expect(ev.map((x) => [x.state, x.t])).toEqual([["absent", 5000]]);
  });

  it("honours minConfidence", () => {
    const e = new Engine("i");
    e.setChecks([presence({ minConfidence: 0.6 })], 0);
    expect(feed(e, person(0.5), 0, 3000)).toEqual([]);
    expect(feed(e, person(0.7), 3100, 4000).map((x) => x.state)).toEqual(["present"]);
  });

  it("stays silent when no object detector ran, instead of reporting absent", () => {
    const e = new Engine("i");
    e.setChecks([presence()], 0);
    expect(feed(e, {}, 0, 10000)).toEqual([]);
    expect(e.state().p).toMatchObject({ count: 0 });
    expect("present" in e.state().p!).toBe(false);
  });
});

describe("person_count", () => {
  it("emits only after the count has been stable", () => {
    const e = new Engine("i");
    e.setChecks([counter()], 0);
    const two: Observation = { objects: [{ label: "person", conf: 0.9 }, { label: "person", conf: 0.8 }] };
    expect(feed(e, person(), 0, 900)).toEqual([]);
    expect(feed(e, person(), 1000, 1000).map((x) => [x.state, x.count])).toEqual([["count", 1]]);
    expect(feed(e, two, 1100, 1400)).toEqual([]); // transient
    expect(feed(e, person(), 1500, 2400)).toEqual([]); // back to one, nothing changed
    expect(feed(e, two, 2500, 3600).map((x) => [x.state, x.count])).toEqual([["count", 2]]);
  });
});

describe("object and motion checks", () => {
  it("matches the object label", () => {
    const e = new Engine("i");
    e.setChecks([{ id: "c", type: "object", params: { ...CHECK_DEFAULTS.object, label: "cup" } }], 0);
    expect(feed(e, person(), 0, 2000)).toEqual([]);
    const ev = feed(e, { objects: [{ label: "cup", conf: 0.8 }] }, 2100, 3000);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "object", state: "present", count: 1 });
  });

  it("motion uses the threshold and carries no count", () => {
    const e = new Engine("i");
    e.setChecks([{ id: "m", type: "motion", params: { ...CHECK_DEFAULTS.motion } }], 0);
    expect(feed(e, { motion: 0.01 }, 0, 1000)).toEqual([]);
    const ev = feed(e, { motion: 0.08 }, 1100, 1500);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "motion", state: "present", conf: 0.08 });
    expect("count" in ev[0]!).toBe(false);
  });
});

describe("ring, ids and check changes", () => {
  it("keeps the last 16 events, oldest first, with rising ids", () => {
    const e = new Engine("k3");
    e.setChecks([presence({ presentAfterMs: 0, absentAfterMs: 0 })], 0);
    let t = 0;
    for (let i = 0; i < 20; i++) {
      e.observe(i % 2 === 0 ? person() : nobody, (t += 100));
    }
    expect(e.seq).toBe(20);
    expect(e.events).toHaveLength(EVENT_RING);
    expect(e.events[0]!.id).toBe("k3-5");
    expect(e.events.at(-1)!.id).toBe("k3-20");
  });

  it("keeps history for unchanged checks and resets changed ones", () => {
    const e = new Engine("i");
    e.setChecks([presence()], 0);
    feed(e, person(), 0, 1000);
    expect(e.state().p).toMatchObject({ present: true });
    e.setChecks([presence()], 1100);
    expect(feed(e, person(), 1100, 3000)).toEqual([]); // no second "present"
    e.setChecks([presence({ presentAfterMs: 100 })], 3100);
    expect("present" in e.state().p!).toBe(false);
    expect(feed(e, person(), 3100, 3500).map((x) => x.state)).toEqual(["present"]);
  });

  it("drops the state of removed checks", () => {
    const e = new Engine("i");
    e.setChecks([presence(), counter()], 0);
    e.setChecks([counter()], 10);
    expect(Object.keys(e.state())).toEqual(["n"]);
  });
});

describe("requirements", () => {
  it("lists what detectors the checks need", () => {
    expect(requirements([])).toEqual({ objects: false, motion: false, lights: false, minScore: 1 });
    expect(requirements([{ id: "m", type: "motion", params: {} }])).toEqual({ objects: false, motion: true, lights: false, minScore: 1 });
    expect(requirements([presence({ minConfidence: 0.4 }), counter({ minConfidence: 0.7 })])).toEqual({
      objects: true,
      motion: false,
      lights: false,
      minScore: 0.4,
    });
  });

  it("lights needs no model; zones and lines need the object model", () => {
    const lights: Check = { id: "l", type: "lights", params: { ...CHECK_DEFAULTS.lights } };
    expect(requirements([lights])).toEqual({ objects: false, motion: false, lights: true, minScore: 1 });
    const zone: Check = { id: "z", type: "zone", params: { ...CHECK_DEFAULTS.zone, name: "z", x: 0, y: 0, w: 1, h: 1, minConfidence: 0.35 } };
    const line: Check = { id: "n", type: "line_crossing", params: { ...CHECK_DEFAULTS.line_crossing, name: "n", x1: 0.5, y1: 0, x2: 0.5, y2: 1 } };
    expect(requirements([zone, line])).toEqual({ objects: true, motion: false, lights: false, minScore: 0.35 });
  });
});

describe("simulated cycle", () => {
  it("produces every event type with the default hold times", () => {
    const e = new Engine("sim");
    e.setChecks(
      [
        presence(),
        counter(),
        { id: "m", type: "motion", params: { ...CHECK_DEFAULTS.motion } },
        { id: "o", type: "object", params: { ...CHECK_DEFAULTS.object, label: "cup" } },
      ],
      0,
    );
    const seen: string[] = [];
    for (let t = 0; t <= 14_000; t += 200) {
      for (const ev of e.observe(simObservation(t), t)) seen.push(`${ev.check}:${ev.state}${ev.state === "count" ? ev.count : ""}`);
    }
    expect(seen).toContain("p:present");
    expect(seen).toContain("n:count1");
    expect(seen).toContain("n:count2");
    expect(seen).toContain("n:count0");
    expect(seen).toContain("p:absent");
    expect(seen).toContain("m:present");
    expect(seen).toContain("o:present");
    // the second cycle (12 s) starts a new presence after the absent at 9 s
    expect(seen.filter((s) => s === "p:present")).toHaveLength(2);
  });
});
