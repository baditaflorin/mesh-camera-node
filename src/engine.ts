import { EVENT_RING, type CamEvent, type Check, type CheckState } from "./protocol";

/**
 * What one video frame showed. A field is omitted when the corresponding
 * detector did not run, so a check that depends on it stays silent rather than
 * reporting "absent" for something nobody looked at.
 */
export type Observation = {
  /** Every detected object this frame: lower-case COCO label and confidence 0..1. */
  objects?: { label: string; conf: number }[];
  /** Fraction of pixels that changed since the previous frame, 0..1. */
  motion?: number;
};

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
};

const round2 = (x: number) => Math.round(x * 100) / 100;

const sigOf = (c: Check) => JSON.stringify([c.type, c.params]);

/** What detectors the given checks need running. */
export function requirements(checks: readonly Check[]): { objects: boolean; motion: boolean; minScore: number } {
  let objects = false;
  let motion = false;
  let minScore = 1;
  for (const c of checks) {
    if (c.type === "motion") motion = true;
    else {
      objects = true;
      minScore = Math.min(minScore, c.params.minConfidence ?? 0.5);
    }
  }
  return { objects, motion, minScore };
}

/**
 * Turns per-frame observations into edge-triggered protocol events.
 *
 * - presence / object / motion: the raw reading must hold for `presentAfterMs`
 *   (resp. `absentAfterMs`) before the state flips, so a flicker never emits.
 *   The first stable answer is emitted too, as the baseline.
 * - person_count: the number of people must hold for `stableMs` before a
 *   `count` event is emitted.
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
      next.set(check.id, {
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
      });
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
      if (obs.objects === undefined) continue;
      const label = c.type === "object" ? c.params.label : "person";
      const min = c.params.minConfidence ?? 0.5;
      const hits = obs.objects.filter((o) => o.label === label && o.conf >= min);
      tr.count = hits.length;
      tr.conf = hits.reduce((m, o) => Math.max(m, o.conf), 0);
      if (c.type === "person_count") this.counting(tr, hits.length, t, out);
      else this.presence(tr, hits.length > 0, t, out);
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
      out.push(this.emit(c, "present", t, tr.count, tr.conf));
    } else if (!raw && tr.stable !== false && held >= (c.params.absentAfterMs ?? 0)) {
      tr.stable = false;
      tr.stableSince = t;
      out.push(this.emit(c, "absent", t, 0, 0));
    }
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

  private emit(check: Check, state: CamEvent["state"], t: number, count: number, conf: number): CamEvent {
    this.seqNo += 1;
    const ev: CamEvent = { id: `${this.instance}-${this.seqNo}`, t, check: check.id, type: check.type, state };
    if (check.type !== "motion") ev.count = count;
    ev.conf = round2(conf);
    this.ring.push(ev);
    if (this.ring.length > EVENT_RING) this.ring.splice(0, this.ring.length - EVENT_RING);
    return ev;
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
      } else {
        s[id] = { ...(tr.stable === null ? {} : { present: tr.stable }), count: tr.count, conf: round2(tr.conf), since: tr.stableSince };
      }
    }
    return s;
  }
}
