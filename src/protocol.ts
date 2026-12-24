/**
 * camera-mesh peer protocol v1 (see PROTOCOL.md at the repo root). Pure types and
 * validation, no React and no browser APIs, so it is unit-testable.
 */

import { validPassword } from "./secure";

export const PROTOCOL_VERSION = 1;
/** Awareness field every camera node and the hub write to. */
export const AWARENESS_FIELD = "cam";
/** How many recent events a node keeps in its awareness state. */
export const EVENT_RING = 16;

export const CHECK_TYPES = ["person_presence", "person_count", "motion", "object", "zone", "line_crossing", "lights"] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

export type CheckParams = {
  minConfidence?: number;
  presentAfterMs?: number;
  absentAfterMs?: number;
  stableMs?: number;
  threshold?: number;
  label?: string;
  /** zone and line_crossing: how the area or line is called in lists and events. */
  name?: string;
  /** zone: a rectangle, as fractions of the (unmirrored) camera frame, origin top left. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** zone: emit one `dwell` event after something has stayed inside this long. */
  dwellMs?: number;
  /** line_crossing: a directed line from (x1,y1) to (x2,y2), as fractions of the frame. */
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  /** line_crossing: swap which direction counts as "in". */
  invert?: boolean;
  /** lights: mean frame brightness (0..1) at or above which the room is lit / at or below which it is dark. */
  onAbove?: number;
  offBelow?: number;
};

export type Check = { id: string; type: CheckType; params: CheckParams };

/** Defaults per check type, as listed in PROTOCOL.md. */
export const CHECK_DEFAULTS: Record<CheckType, CheckParams> = {
  person_presence: { minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
  person_count: { minConfidence: 0.5, stableMs: 1000 },
  motion: { threshold: 0.02, presentAfterMs: 300, absentAfterMs: 5000 },
  object: { minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
  zone: { label: "person", minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
  line_crossing: { label: "person", minConfidence: 0.5, invert: false },
  lights: { onAbove: 0.3, offBelow: 0.18, stableMs: 3000 },
};

/** Checks that need a picture of where things are (zone, line) or how bright it is (lights). */
export const SPATIAL_TYPES: readonly CheckType[] = ["zone", "line_crossing", "lights"];
export const isSpatial = (c: Check): boolean => SPATIAL_TYPES.includes(c.type);

export type NodeStatus = "idle" | "loading" | "running" | "no_camera" | "denied" | "error";

export type CamEvent = {
  id: string;
  t: number;
  check: string;
  type: CheckType;
  /** present/absent (presence, motion, object, zone), count (person_count), in/out (line_crossing), on/off (lights), dwell (zone). */
  state: "present" | "absent" | "count" | "in" | "out" | "on" | "off" | "dwell";
  count?: number;
  conf?: number;
  /** lights: mean frame brightness 0..1. */
  level?: number;
  /** dwell: how long something has stayed inside the zone, in ms. */
  ms?: number;
};

/** Live answer of presence-like checks (person_presence, person_count, motion, object, zone). */
export type PresenceState = { present?: boolean; count: number; conf: number; since: number };
/** Live answer of a line_crossing check. */
export type LineState = { in: number; out: number; inside: number };
/** Live answer of a lights check. */
export type LightsState = { on?: boolean; level: number; since: number };
export type CheckState = PresenceState | LineState | LightsState;

export const isLineState = (s: CheckState | undefined): s is LineState => !!s && "inside" in s;
export const isLightsState = (s: CheckState | undefined): s is LightsState => !!s && "level" in s && !("count" in s);

export type CamState = {
  v: 1;
  role: "camera";
  name: string;
  status: NodeStatus;
  /** Human readable reason for `error`; additive, not in PROTOCOL.md v1. */
  detail?: string;
  caps: readonly CheckType[];
  checks: Check[];
  unsupported: string[];
  state: Record<string, CheckState>;
  seq: number;
  events: CamEvent[];
  /** Server mode only: a heartbeat and the battery. */
  health?: { beat: number; battery?: number; charging?: boolean };
};

export type HubState = {
  v: 1;
  role: "hub";
  name?: string;
  rev: number;
  assign: Record<string, unknown>;
};

const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const NAME_RE = /^[A-Za-z0-9_\- .]{1,32}$/;
/** Zone and line names (PROTOCOL.md): letters, digits, space, '_' and '-'. */
const ZONE_NAME_RE = /^[A-Za-z0-9 _-]{1,32}$/;
const LABEL_RE = /^[a-z][a-z0-9 _-]{0,31}$/;

export const isValidZoneName = (name: string): boolean => ZONE_NAME_RE.test(name.trim());

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown, min: number, max: number): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
}

function isCheckType(t: unknown): t is CheckType {
  return typeof t === "string" && (CHECK_TYPES as readonly string[]).includes(t);
}

/**
 * Validates a list of checks coming from a link or from the hub. Unknown types
 * and malformed entries never throw: their type (or "invalid") goes to
 * `unsupported` so the node can report what it ignored. Params are clamped and
 * merged over the per-type defaults.
 */
export function parseChecks(input: unknown): { checks: Check[]; unsupported: string[] } {
  const checks: Check[] = [];
  const unsupported: string[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(input) ? input : [];
  const reject = (what: string) => {
    if (!unsupported.includes(what)) unsupported.push(what);
  };
  for (const raw of list.slice(0, 32)) {
    if (!isRecord(raw)) {
      reject("invalid");
      continue;
    }
    if (typeof raw.id !== "string" || !ID_RE.test(raw.id) || seen.has(raw.id)) {
      reject("invalid");
      continue;
    }
    if (!isCheckType(raw.type)) {
      reject(typeof raw.type === "string" && raw.type.length <= 32 ? raw.type : "invalid");
      continue;
    }
    const p = isRecord(raw.params) ? raw.params : {};
    const d = CHECK_DEFAULTS[raw.type];
    const params: CheckParams = { ...d };
    const minConfidence = num(p.minConfidence, 0, 1);
    if (d.minConfidence !== undefined && minConfidence !== undefined) params.minConfidence = minConfidence;
    const presentAfterMs = num(p.presentAfterMs, 0, 600_000);
    if (d.presentAfterMs !== undefined && presentAfterMs !== undefined) params.presentAfterMs = presentAfterMs;
    const absentAfterMs = num(p.absentAfterMs, 0, 3_600_000);
    if (d.absentAfterMs !== undefined && absentAfterMs !== undefined) params.absentAfterMs = absentAfterMs;
    const stableMs = num(p.stableMs, 0, 600_000);
    if (d.stableMs !== undefined && stableMs !== undefined) params.stableMs = stableMs;
    const threshold = num(p.threshold, 0.0001, 1);
    if (d.threshold !== undefined && threshold !== undefined) params.threshold = threshold;
    if (raw.type === "object") {
      const label = typeof p.label === "string" ? p.label.trim().toLowerCase() : "";
      if (!LABEL_RE.test(label)) {
        reject("invalid");
        continue;
      }
      params.label = label;
    }
    if (raw.type === "zone" || raw.type === "line_crossing") {
      const label = typeof p.label === "string" ? p.label.trim().toLowerCase() : (d.label ?? "person");
      const name = typeof p.name === "string" ? p.name.trim() : "";
      if (!LABEL_RE.test(label) || !ZONE_NAME_RE.test(name)) {
        reject("invalid");
        continue;
      }
      params.label = label;
      params.name = name;
    }
    if (raw.type === "zone") {
      const x = num(p.x, 0, 1);
      const y = num(p.y, 0, 1);
      const w = num(p.w, 0, 1);
      const h = num(p.h, 0, 1);
      if (x === undefined || y === undefined || w === undefined || h === undefined || w <= 0 || h <= 0 || x + w > 1 + 1e-9 || y + h > 1 + 1e-9) {
        reject("invalid");
        continue;
      }
      Object.assign(params, { x, y, w, h });
      const dwellMs = num(p.dwellMs, 1, 3_600_000);
      if (dwellMs !== undefined) params.dwellMs = dwellMs;
    }
    if (raw.type === "line_crossing") {
      const x1 = num(p.x1, 0, 1);
      const y1 = num(p.y1, 0, 1);
      const x2 = num(p.x2, 0, 1);
      const y2 = num(p.y2, 0, 1);
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || Math.hypot(x2 - x1, y2 - y1) < 0.01) {
        reject("invalid");
        continue;
      }
      Object.assign(params, { x1, y1, x2, y2, invert: p.invert === true });
    }
    if (raw.type === "lights") {
      const onAbove = num(p.onAbove, 0, 1) ?? d.onAbove!;
      const offBelow = num(p.offBelow, 0, 1) ?? d.offBelow!;
      if (offBelow >= onAbove) {
        reject("invalid");
        continue;
      }
      Object.assign(params, { onAbove, offBelow });
    }
    seen.add(raw.id);
    checks.push({ id: raw.id, type: raw.type, params });
  }
  return { checks, unsupported };
}

export type NodeLink = {
  name: string | null;
  checks: Check[];
  unsupported: string[];
  /** The room password from `pw`, or null. */
  password: string | null;
  /** True when the link has an `x` payload made by a hub (`v: 1`): it then also says "no password" by leaving `pw` out. */
  fromHub: boolean;
};

/**
 * Reads the `x` payload of a join link: `{"v":1,"name":"kitchen","checks":[...]}`.
 * Accepts the already-parsed object or the raw string; anything else yields an
 * empty link (the node then falls back to its stored or default configuration).
 */
export function parseNodeLink(extra: unknown): NodeLink {
  let x: unknown = extra;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      x = null;
    }
  }
  if (!isRecord(x)) return { name: null, checks: [], unsupported: [], password: null, fromHub: false };
  const name = typeof x.name === "string" && NAME_RE.test(x.name.trim()) ? x.name.trim() : null;
  const { checks, unsupported } = parseChecks(x.checks);
  const password = validPassword(x.pw) ? x.pw : null;
  return { name, checks, unsupported, password, fromHub: x.v === PROTOCOL_VERSION };
}

/** What a node runs when it was opened without any checks in its link. */
export const DEFAULT_CHECKS: Check[] = [
  { id: "presence", type: "person_presence", params: { ...CHECK_DEFAULTS.person_presence } },
];

/** Picks this node's checks out of a hub `assign` map; null when the hub says nothing about it. */
export function assignedChecks(hub: unknown, name: string): { rev: number; checks: Check[]; unsupported: string[] } | null {
  if (!isRecord(hub) || hub.role !== "hub" || typeof hub.rev !== "number" || !isRecord(hub.assign)) return null;
  if (!Object.prototype.hasOwnProperty.call(hub.assign, name)) return null;
  const { checks, unsupported } = parseChecks(hub.assign[name]);
  return { rev: hub.rev, checks, unsupported };
}

/** Maps a getUserMedia error message (useCamera only exposes the message) to a protocol status. */
export function classifyCameraError(message: string): { status: "denied" | "no_camera" | "error"; detail: string } {
  if (/permission|denied|not allowed|notallowed/i.test(message)) return { status: "denied", detail: message };
  if (/not found|notfound|no .*(device|camera)|mediadevices|unavailable|overconstrained/i.test(message)) {
    return { status: "no_camera", detail: message };
  }
  return { status: "error", detail: message };
}
