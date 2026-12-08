import { describe, expect, it } from "vitest";
import { assignedChecks, classifyCameraError, parseChecks, parseNodeLink } from "../../src/protocol";

describe("parseChecks", () => {
  it("fills defaults and clamps params", () => {
    const { checks, unsupported } = parseChecks([
      { id: "c1", type: "person_presence" },
      { id: "c2", type: "person_presence", params: { minConfidence: 7, presentAfterMs: 250, absentAfterMs: -1 } },
    ]);
    expect(unsupported).toEqual([]);
    expect(checks[0]).toEqual({
      id: "c1",
      type: "person_presence",
      params: { minConfidence: 0.5, presentAfterMs: 600, absentAfterMs: 5000 },
    });
    expect(checks[1]!.params).toEqual({ minConfidence: 0.5, presentAfterMs: 250, absentAfterMs: 5000 });
  });

  it("reports unknown types and malformed entries instead of throwing", () => {
    const { checks, unsupported } = parseChecks([
      { id: "a", type: "thermal" },
      { id: "bad id!", type: "motion" },
      { type: "motion" },
      "nope",
      { id: "ok", type: "motion" },
      { id: "ok", type: "motion" }, // duplicate id
    ]);
    expect(checks.map((c) => c.id)).toEqual(["ok"]);
    expect(unsupported.sort()).toEqual(["invalid", "thermal"]);
  });

  it("requires a label for object checks and lower-cases it", () => {
    expect(parseChecks([{ id: "o", type: "object" }]).checks).toEqual([]);
    const { checks } = parseChecks([{ id: "o", type: "object", params: { label: " Cup " } }]);
    expect(checks[0]!.params.label).toBe("cup");
  });

  it("treats anything that is not a list as empty", () => {
    expect(parseChecks(undefined)).toEqual({ checks: [], unsupported: [] });
    expect(parseChecks({ id: "x" })).toEqual({ checks: [], unsupported: [] });
  });
});

describe("parseNodeLink", () => {
  it("reads name and checks from an object or a JSON string", () => {
    const x = { v: 1, name: "kitchen", checks: [{ id: "c1", type: "motion" }] };
    for (const input of [x, JSON.stringify(x)]) {
      const l = parseNodeLink(input);
      expect(l.name).toBe("kitchen");
      expect(l.checks.map((c) => c.id)).toEqual(["c1"]);
    }
  });

  it("rejects a bad name and survives garbage", () => {
    expect(parseNodeLink({ name: "<script>" }).name).toBeNull();
    expect(parseNodeLink("{not json")).toEqual({ name: null, checks: [], unsupported: [], password: null, fromHub: false });
    expect(parseNodeLink(null)).toEqual({ name: null, checks: [], unsupported: [], password: null, fromHub: false });
  });
});

describe("assignedChecks", () => {
  const hub = { role: "hub", rev: 3, assign: { kitchen: [{ id: "c1", type: "person_count" }], porch: [] } };

  it("returns this node's checks and the revision", () => {
    const a = assignedChecks(hub, "kitchen");
    expect(a?.rev).toBe(3);
    expect(a?.checks.map((c) => c.type)).toEqual(["person_count"]);
  });

  it("an empty list is an assignment, a missing name is not", () => {
    expect(assignedChecks(hub, "porch")).toMatchObject({ rev: 3, checks: [] });
    expect(assignedChecks(hub, "garage")).toBeNull();
  });

  it("ignores anything that is not a hub state", () => {
    expect(assignedChecks({ ...hub, role: "camera" }, "kitchen")).toBeNull();
    expect(assignedChecks({ ...hub, rev: "3" }, "kitchen")).toBeNull();
    expect(assignedChecks(undefined, "kitchen")).toBeNull();
  });
});

describe("classifyCameraError", () => {
  it.each([
    ["Permission denied", "denied"],
    ["The request is not allowed by the user agent or the platform in the current context", "denied"],
    ["Requested device not found", "no_camera"],
    ["mediaDevices unavailable", "no_camera"],
    ["Could not start video source", "error"],
  ])("%s -> %s", (message, status) => {
    expect(classifyCameraError(message).status).toBe(status);
  });
});
