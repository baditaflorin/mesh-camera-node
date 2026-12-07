/**
 * camera-mesh peer protocol v1 (see PROTOCOL.md at the repo root). Pure types and
 * validation, no React and no browser APIs, so it is unit-testable.
 */

export const PROTOCOL_VERSION = 1;
/** Awareness field every camera node and the hub write to. */
export const AWARENESS_FIELD = "cam";
/** How many recent events a node keeps in its awareness state. */
export const EVENT_RING = 16;

export const CHECK_TYPES = ["person_presence", "person_count", "motion", "object"] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

export type CheckParams = {
  minConfidence?: number;
  presentAfterMs?: number;
  absentAfterMs?: number;
  stableMs?: number;
  threshold?: number;
  label?: string;
};

export type Check = { id: string; type: CheckType; params: CheckParams };

/** Defaults per check type, as listed in PROTOCOL.md. */
export const CHECK_DEFAULTS: Record<CheckType, CheckParams> = {
  person_presence: { minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
  person_count: { minConfidence: 0.5, stableMs: 1000 },
  motion: { threshold: 0.02, presentAfterMs: 300, absentAfterMs: 5000 },
  object: { minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
};

export type NodeStatus = "idle" | "loading" | "running" | "no_camera" | "denied" | "error";

export type CamEvent = {
  id: string;
  t: number;
  check: string;
  type: CheckType;
  state: "present" | "absent" | "count";
  count?: number;
  conf?: number;
};

export type CheckState = { present?: boolean; count: number; conf: number; since: number };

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
      if (!/^[a-z][a-z0-9 _-]{0,31}$/.test(label)) {
        reject("invalid");
        continue;
      }
      params.label = label;
    }
    seen.add(raw.id);
    checks.push({ id: raw.id, type: raw.type, params });
  }
  return { checks, unsupported };
}

export type NodeLink = { name: string | null; checks: Check[]; unsupported: string[] };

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
  if (!isRecord(x)) return { name: null, checks: [], unsupported: [] };
  const name = typeof x.name === "string" && NAME_RE.test(x.name.trim()) ? x.name.trim() : null;
  const { checks, unsupported } = parseChecks(x.checks);
  return { name, checks, unsupported };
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
