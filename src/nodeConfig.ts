import { parseMeshLink } from "@baditaflorin/mesh-common";
import { parseNodeLink, type Check } from "./protocol";
import { validPassword } from "./secure";

type Store = Pick<Storage, "getItem" | "setItem">;

const NODE_KEY = "mesh-camera-node:node";
const SIM_KEY = "mesh-camera-node:sim";

/** What this device remembers between page loads: its name and the checks it was given. */
export type StoredNode = {
  v: 1;
  name: string;
  /** Null when nothing was ever configured; the node then runs DEFAULT_CHECKS. */
  checks: Check[] | null;
  unsupported: string[];
  /** Last hub `rev` applied, so a reload does not re-apply the same assignment. */
  hubRev: number | null;
};

const PW_KEY = "mesh-camera-node:pw";

/** The room password this device was given by a link, or null. */
export function readPassword(storage: Pick<Storage, "getItem">): string | null {
  try {
    const p = storage.getItem(PW_KEY);
    return validPassword(p) ? p : null;
  } catch {
    return null;
  }
}

function savePassword(storage: Store, password: string | null): void {
  try {
    storage.setItem(PW_KEY, password ?? "");
  } catch {
    /* storage blocked: the password then only lives until the page is reloaded without its link */
  }
}

function randomName(): string {
  const bytes = new Uint8Array(2);
  crypto.getRandomValues(bytes);
  return `node-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function read(storage: Store): StoredNode | null {
  try {
    const raw = storage.getItem(NODE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<StoredNode>;
    if (p.v !== 1 || typeof p.name !== "string") return null;
    return {
      v: 1,
      name: p.name,
      checks: Array.isArray(p.checks) ? p.checks : null,
      unsupported: Array.isArray(p.unsupported) ? p.unsupported.filter((s) => typeof s === "string") : [],
      hubRev: typeof p.hubRev === "number" ? p.hubRev : null,
    };
  } catch {
    return null;
  }
}

export function saveNode(storage: Store, node: StoredNode): void {
  try {
    storage.setItem(NODE_KEY, JSON.stringify(node));
  } catch {
    /* storage blocked: the node still works, it just forgets on reload */
  }
}

/** Stored configuration, creating (and persisting) a random name on first use. */
export function ensureNode(storage: Store): StoredNode {
  const stored = read(storage);
  if (stored) return stored;
  const fresh: StoredNode = { v: 1, name: randomName(), checks: null, unsupported: [], hubRev: null };
  saveNode(storage, fresh);
  return fresh;
}

/**
 * Reads a join link (`#r=<room>&x=<{"v":1,"name":...,"checks":[...]}>`) and
 * stores the name and checks. It must run BEFORE `createMeshConfig`, which
 * consumes the hash and throws `x` away unless a `p=` is present too. A link
 * that carries a name or checks wins over what was stored; a link without them
 * leaves the stored configuration alone.
 */
export function captureFromHash(hash: string, storage: Store): void {
  const link = parseMeshLink(hash);
  if (!link) return;
  const parsed = parseNodeLink(link.extra);
  // A link made by a hub says whether the room has a password; one without `pw` clears an old one.
  if (parsed.fromHub) savePassword(storage, parsed.password);
  if (parsed.name === null && parsed.checks.length === 0 && parsed.unsupported.length === 0) return;
  const cur = ensureNode(storage);
  const hasChecks = parsed.checks.length > 0 || parsed.unsupported.length > 0;
  saveNode(storage, {
    v: 1,
    name: parsed.name ?? cur.name,
    checks: hasChecks ? parsed.checks : cur.checks,
    unsupported: hasChecks ? parsed.unsupported : cur.unsupported,
    // A fresh link is newer than the last hub assignment; let the hub re-apply its own.
    hubRev: hasChecks ? null : cur.hubRev,
  });
}

/** `sim=1` in the hash is remembered for this tab because the hash is cleaned on load. */
export function noteSimFlag(hash: string, session: Store): void {
  try {
    if (/(^|[#&?])sim=1(&|$)/.test(hash)) session.setItem(SIM_KEY, "1");
  } catch {
    /* ignore */
  }
}

/** Whether to run the simulated detector: `?sim=1` in the query, or `sim=1` seen in the hash this tab. */
export function simRequested(search: string, session: Pick<Storage, "getItem">): boolean {
  if (new URLSearchParams(search).get("sim") === "1") return true;
  try {
    return session.getItem(SIM_KEY) === "1";
  } catch {
    return false;
  }
}
