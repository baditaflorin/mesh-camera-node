import { describe, expect, it } from "vitest";
import { makeMeshLinkFragment } from "@baditaflorin/mesh-common";
import { captureFromHash, ensureNode, noteSimFlag, saveNode, simRequested } from "../../src/nodeConfig";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

const link = (extra: unknown, extraOpts: { peerId?: string } = {}) =>
  `https://baditaflorin.github.io/mesh-camera-node/${makeMeshLinkFragment({ roomId: "room-1", extra, ...extraOpts })}`;

describe("captureFromHash", () => {
  it("stores name and checks from a join link, with no p= needed", () => {
    const s = memory();
    captureFromHash(link({ v: 1, name: "kitchen", checks: [{ id: "c1", type: "person_presence" }] }), s);
    const n = ensureNode(s);
    expect(n.name).toBe("kitchen");
    expect(n.checks?.map((c) => c.id)).toEqual(["c1"]);
  });

  it("works on a bare hash as window.location.hash gives it", () => {
    const s = memory();
    captureFromHash(makeMeshLinkFragment({ roomId: "r", extra: { name: "porch" } }), s);
    expect(ensureNode(s).name).toBe("porch");
  });

  it("a link with only a room leaves the stored node alone", () => {
    const s = memory();
    saveNode(s, { v: 1, name: "den", checks: [{ id: "x", type: "motion", params: {} }], unsupported: [], hubRev: 4 });
    captureFromHash(link(undefined), s);
    expect(ensureNode(s)).toMatchObject({ name: "den", hubRev: 4 });
  });

  it("a new set of checks wins over the last hub assignment", () => {
    const s = memory();
    saveNode(s, { v: 1, name: "den", checks: null, unsupported: [], hubRev: 4 });
    captureFromHash(link({ checks: [{ id: "c", type: "motion" }] }), s);
    expect(ensureNode(s)).toMatchObject({ name: "den", hubRev: null });
    expect(ensureNode(s).checks).toHaveLength(1);
  });

  it("keeps unsupported check types so the node can report them", () => {
    const s = memory();
    captureFromHash(link({ checks: [{ id: "t", type: "thermal" }] }), s);
    expect(ensureNode(s)).toMatchObject({ checks: [], unsupported: ["thermal"] });
  });

  it("ignores hashes that are not join links", () => {
    const s = memory();
    captureFromHash("#nothing", s);
    captureFromHash("", s);
    expect(s.getItem("mesh-camera-node:node")).toBeNull();
  });
});

describe("ensureNode", () => {
  it("creates a random name once and keeps it", () => {
    const s = memory();
    const a = ensureNode(s);
    expect(a.name).toMatch(/^node-[0-9a-f]{4}$/);
    expect(ensureNode(s).name).toBe(a.name);
  });

  it("recovers from corrupt storage", () => {
    const s = memory();
    s.setItem("mesh-camera-node:node", "{broken");
    expect(ensureNode(s).name).toMatch(/^node-/);
  });
});

describe("sim flag", () => {
  it("is read from the query, or remembered from the hash", () => {
    const session = memory();
    expect(simRequested("", session)).toBe(false);
    expect(simRequested("?sim=1", session)).toBe(true);
    noteSimFlag("#r=room&sim=1", session);
    expect(simRequested("", session)).toBe(true);
  });
});
