import { EVENT_RING, type CamEvent, type Check, type CheckState } from "./protocol";
import { CentroidTracker, LineCounter, inRect, type Point } from "./tracking";

/** An axis-aligned box as fractions of the frame (origin top left). */
export type Box = { x: number; y: number; w: number; h: number };

/** One detected object. `x`,`y` are its reference point, the bottom centre of its box (frame fractions). */
export type Detection = { label: string; conf: number; x?: number; y?: number; box?: Box };

/**
 * What one video frame showed. A field is omitted when the corresponding
 * detector did not run, so a check that depends on it stays silent rather than
 * reporting "absent" for something nobody looked at.
 */
export type Observation = {
  /** Every detected object this frame: lower-case COCO label, confidence 0..1, and where it is. */
  objects?: Detection[];
  /** Fraction of pixels that changed since the previous frame, 0..1. */
  motion?: number;
  /** Mean brightness of the frame, 0 (black) to 1 (white). */
  brightness?: number;
};

type LineRuntime = { tracker: CentroidTracker; counter: LineCounter; in: number; out: number; inside: number };

type Tracker = {
  check: Check;
  sig: string;
  /** Last raw reading (before hold times); null before the first frame. */
  raw: boolean | null;
  rawSince: number;
  /** Debounced answer; null until a hold time has passed once. */
  stable: boolean | null;
  stableSince: number;
  /** person_count only. */
  candidate: number | null;
  candidateSince: number;
  stableCount: number | null;
  /** Live values, shown in state but never emitted as events. */
  count: number;
  conf: number;
  /** zone: when the current stay began (raw reading turned true), and whether `dwell` already fired for it. */
  episodeStart: number;
  dwellFired: boolean;
  /** line_crossing only. */
  line?: LineRuntime;
  /** lights only: the side of the hysteresis band the reading is on, and since when. */
  lightSide: "on" | "off" | null;
  lightSince: number;
  lightStable: boolean | null;
  level: number;
};

const round2 = (x: number) => Math.round(x * 100) / 100;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

const sigOf = (c: Check) => JSON.stringify([c.type, c.params]);

/** What detectors the given checks need running. */
export function requirements(checks: readonly Check[]): { objects: boolean; motion: boolean; lights: boolean; minScore: number } {
  let objects = false;
  let motion = false;
  let lights = false;
  let minScore = 1;
  for (const c of checks) {
    if (c.type === "motion") motion = true;
    else if (c.type === "lights") lights = true;
    else {
      objects = true;
      minScore = Math.min(minScore, c.params.minConfidence ?? 0.5);
    }
  }
  return { objects, motion, lights, minScore };
}

/**
 * Turns per-frame observations into edge-triggered protocol events.
 *
 * - presence / object / motion / zone: the raw reading must hold for `presentAfterMs`
 *   (resp. `absentAfterMs`) before the state flips, so a flicker never emits.
 *   The first stable answer is emitted too, as the baseline.
 * - zone with `dwellMs`: one `dwell` event once something has stayed that long.
 * - person_count: the number of people must hold for `stableMs` before a
 *   `count` event is emitted.
 * - line_crossing: one `in` / `out` event per crossing, with the running count inside.
 * - lights: brightness with hysteresis (`onAbove` / `offBelow`) that must hold `stableMs`.
 *
 * Pure and deterministic: time is passed in, nothing is read from the clock.
 */
export class Engine {
  private trackers = new Map<string, Tracker>();
  private ring: CamEvent[] = [];
  private seqNo = 0;

  constructor(private readonly instance: string) {}

  /** Replace the checks; trackers of unchanged checks keep their history. */
  setChecks(checks: readonly Check[], t: number): void {
    const next = new Map<string, Tracker>();
    for (const check of checks) {
      const prev = this.trackers.get(check.id);
      const sig = sigOf(check);
      if (prev && prev.sig === sig) {
        next.set(check.id, prev);
        continue;
      }
      const tr: Tracker = {
        check,
        sig,
        raw: null,
        rawSince: t,
        stable: null,
        stableSince: t,
        candidate: null,
        candidateSince: t,
        stableCount: null,
        count: 0,
        conf: 0,
        episodeStart: t,
        dwellFired: false,
        lightSide: null,
        lightSince: t,
        lightStable: null,
        level: 0,
      };
      if (check.type === "line_crossing") {
        const p = check.params;
        tr.line = {
          tracker: new CentroidTracker(),
          counter: new LineCounter({ x1: p.x1 ?? 0, y1: p.y1 ?? 0, x2: p.x2 ?? 1, y2: p.y2 ?? 1 }, p.invert === true),
          in: 0,
          out: 0,
          inside: 0,
        };
      }
      next.set(check.id, tr);
    }
    this.trackers = next;
  }

  /** Feed one frame. Returns the events it produced (also kept in the ring). */
  observe(obs: Observation, t: number): CamEvent[] {
    const out: CamEvent[] = [];
    for (const tr of this.trackers.values()) {
      const c = tr.check;
      if (c.type === "motion") {
        if (obs.motion === undefined) continue;
        const raw = obs.motion >= (c.params.threshold ?? 0.02);
        tr.count = 0;
        tr.conf = obs.motion;
        this.presence(tr, raw, t, out);
        continue;
      }
      if (c.type === "lights") {
        if (obs.brightness !== undefined) this.lights(tr, obs.brightness, t, out);
        continue;
      }
      if (obs.objects === undefined) continue;
      const label = c.type === "object" || c.type === "zone" || c.type === "line_crossing" ? (c.params.label ?? "person") : "person";
      const min = c.params.minConfidence ?? 0.5;
      let hits = obs.objects.filter((o) => o.label === label && o.conf >= min);
      if (c.type === "zone") {
        const p = c.params;
        const rect = { x: p.x ?? 0, y: p.y ?? 0, w: p.w ?? 0, h: p.h ?? 0 };
        hits = hits.filter((o) => o.x !== undefined && o.y !== undefined && inRect({ x: o.x, y: o.y }, rect));
      }
      if (c.type === "line_crossing") {
        this.crossing(tr, hits, t, out);
        continue;
      }
      tr.count = hits.length;
      tr.conf = hits.reduce((m, o) => Math.max(m, o.conf), 0);
      if (c.type === "person_count") this.counting(tr, hits.length, t, out);
      else {
        this.presence(tr, hits.length > 0, t, out);
        if (c.type === "zone") this.dwell(tr, t, out);
      }
    }
    return out;
  }

  private presence(tr: Tracker, raw: boolean, t: number, out: CamEvent[]): void {
    if (tr.raw === null || raw !== tr.raw) {
      tr.raw = raw;
      tr.rawSince = t;
    }
    const held = t - tr.rawSince;
    const c = tr.check;
    if (raw && tr.stable !== true && held >= (c.params.presentAfterMs ?? 0)) {
      tr.stable = true;
      tr.stableSince = t;
      tr.episodeStart = tr.rawSince;
      out.push(this.emit(c, "present", t, tr.count, tr.conf));
    } else if (!raw && tr.stable !== false && held >= (c.params.absentAfterMs ?? 0)) {
      tr.stable = false;
      tr.stableSince = t;
      tr.dwellFired = false; // the zone is empty: the next stay may dwell again
      out.push(this.emit(c, "absent", t, 0, 0));
    }
  }

  /** zone: one `dwell` event when something has stayed inside for `dwellMs`, measured from when it entered. */
  private dwell(tr: Tracker, t: number, out: CamEvent[]): void {
    const dwellMs = tr.check.params.dwellMs;
    if (!dwellMs || tr.stable !== true || tr.dwellFired) return;
    const elapsed = t - tr.episodeStart;
    if (elapsed < dwellMs) return;
    tr.dwellFired = true;
    const ev = this.emit(tr.check, "dwell", t, tr.count, tr.conf);
    ev.ms = Math.round(elapsed);
    out.push(ev);
  }

  private counting(tr: Tracker, n: number, t: number, out: CamEvent[]): void {
    if (tr.candidate !== n) {
      tr.candidate = n;
      tr.candidateSince = t;
    }
    if (tr.stableCount !== n && t - tr.candidateSince >= (tr.check.params.stableMs ?? 0)) {
      tr.stableCount = n;
      tr.stableSince = t;
      out.push(this.emit(tr.check, "count", t, n, tr.conf));
    }
  }

  private crossing(tr: Tracker, hits: Detection[], t: number, out: CamEvent[]): void {
    const line = tr.line;
    if (!line) return;
    const points: Point[] = [];
    for (const o of hits) if (o.x !== undefined && o.y !== undefined) points.push({ x: o.x, y: o.y });
    tr.count = points.length;
    tr.conf = hits.reduce((m, o) => Math.max(m, o.conf), 0);
    for (const dir of line.counter.update(line.tracker.update(points), t)) {
      if (dir === "in") {
        line.in += 1;
        line.inside += 1;
      } else {
        line.out += 1;
        line.inside = Math.max(0, line.inside - 1); // the running number inside never goes below 0
      }
      this.seqNo += 1;
      out.push(this.push({ id: `${this.instance}-${this.seqNo}`, t, check: tr.check.id, type: tr.check.type, state: dir, count: line.inside }));
    }
  }

  private lights(tr: Tracker, level: number, t: number, out: CamEvent[]): void {
    tr.level = level;
    const on = tr.check.params.onAbove ?? 0.3;
    const off = tr.check.params.offBelow ?? 0.18;
    const side = level >= on ? "on" : level <= off ? "off" : null; // between the two: no information
    if (side !== tr.lightSide) {
      tr.lightSide = side;
      tr.lightSince = t;
    }
    if (side === null) return;
    const wantOn = side === "on";
    if (tr.lightStable !== wantOn && t - tr.lightSince >= (tr.check.params.stableMs ?? 0)) {
      tr.lightStable = wantOn;
      tr.stableSince = t;
      this.seqNo += 1;
      out.push(this.push({ id: `${this.instance}-${this.seqNo}`, t, check: tr.check.id, type: "lights", state: side, level: round3(level) }));
    }
  }

  private push(ev: CamEvent): CamEvent {
    this.ring.push(ev);
    if (this.ring.length > EVENT_RING) this.ring.splice(0, this.ring.length - EVENT_RING);
    return ev;
  }

  private emit(check: Check, state: CamEvent["state"], t: number, count: number, conf: number): CamEvent {
    this.seqNo += 1;
    const ev: CamEvent = { id: `${this.instance}-${this.seqNo}`, t, check: check.id, type: check.type, state };
    if (check.type !== "motion") ev.count = count;
    ev.conf = round2(conf);
    return this.push(ev);
  }

  /** Total events emitted since this instance started. */
  get seq(): number {
    return this.seqNo;
  }

  /** The last EVENT_RING events, oldest first. */
  get events(): CamEvent[] {
    return [...this.ring];
  }

  /** Current answer of every check, as published in the awareness `state` field. */
  state(): Record<string, CheckState> {
    const s: Record<string, CheckState> = {};
    for (const [id, tr] of this.trackers) {
      if (tr.check.type === "person_count") {
        s[id] = { count: tr.stableCount ?? tr.count, conf: round2(tr.conf), since: tr.stableSince };
      } else if (tr.check.type === "line_crossing" && tr.line) {
        s[id] = { in: tr.line.in, out: tr.line.out, inside: tr.line.inside };
      } else if (tr.check.type === "lights") {
        s[id] = { ...(tr.lightStable === null ? {} : { on: tr.lightStable }), level: round3(tr.level), since: tr.stableSince };
      } else {
        s[id] = { ...(tr.stable === null ? {} : { present: tr.stable }), count: tr.count, conf: round2(tr.conf), since: tr.stableSince };
      }
    }
    return s;
  }
}
