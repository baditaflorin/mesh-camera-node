import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_URL, motionScore, resolveModelUrl, serverModelUrl, simObservation } from "../../src/detectors";

const frame = (r: number, n = 100) => new Uint8ClampedArray(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 3 ? 255 : r)));

describe("motionScore", () => {
  it("is 0 for identical frames and 1 when every pixel changed", () => {
    expect(motionScore(frame(10), frame(10))).toBe(0);
    expect(motionScore(frame(10), frame(200))).toBe(1);
  });

  it("is the fraction of changed pixels", () => {
    const a = frame(10);
    const b = frame(10);
    for (let px = 0; px < 25; px++) {
      b[px * 4] = 250;
      b[px * 4 + 1] = 250;
      b[px * 4 + 2] = 250;
    }
    expect(motionScore(a, b)).toBeCloseTo(0.25, 5);
  });

  it("ignores small brightness drift", () => {
    expect(motionScore(frame(100), frame(110))).toBe(0);
  });

  it("is 0 for empty frames", () => {
    expect(motionScore(new Uint8ClampedArray(0), new Uint8ClampedArray(0))).toBe(0);
  });
});

describe("resolveModelUrl", () => {
  const store = (v: string | null) => ({ getItem: () => v });

  it("defaults to the published MediaPipe model", () => {
    expect(resolveModelUrl("", store(null))).toBe(DEFAULT_MODEL_URL);
  });

  it("prefers the query over storage and accepts same-origin paths", () => {
    expect(resolveModelUrl("?model=/models/x.tflite", store("https://a.example/m.tflite"))).toBe("/models/x.tflite");
    expect(resolveModelUrl("", store("https://a.example/m.tflite"))).toBe("https://a.example/m.tflite");
  });

  it("rejects other schemes", () => {
    expect(resolveModelUrl("?model=javascript:alert(1)", store("data:text/plain,x"))).toBe(DEFAULT_MODEL_URL);
  });
});

describe("resolveModelUrl in server mode", () => {
  const store = (v: string | null) => ({ getItem: () => v });

  it("defaults to the model the page ships on its own origin, never a third party", () => {
    expect(resolveModelUrl("", store(null), true)).toBe(serverModelUrl());
    expect(serverModelUrl("/mesh-camera-node/")).toBe("/mesh-camera-node/models/efficientdet_lite0.tflite");
    expect(serverModelUrl()).not.toMatch(/^https?:/);
  });

  it("ignores any override that is not a same-origin path", () => {
    expect(resolveModelUrl("?model=https://evil.example/m.tflite", store("//evil.example/m.tflite"), true)).toBe(serverModelUrl());
    expect(resolveModelUrl("?model=/models/x.tflite", store(null), true)).toBe("/models/x.tflite");
  });
});

describe("simObservation", () => {
  const count = (t: number) => simObservation(t).objects!.filter((o) => o.label === "person").length;

  it("walks one person, two people, nobody over a 12 s cycle", () => {
    expect([count(0), count(1_999), count(2_000), count(3_999), count(4_000), count(11_999), count(12_000)]).toEqual([1, 1, 2, 2, 0, 0, 1]);
  });

  it("only shows motion and the cup while people are in view", () => {
    expect(simObservation(1_000).motion).toBeGreaterThan(0.02);
    expect(simObservation(5_000).motion).toBe(0);
    expect(simObservation(1_000).objects!.some((o) => o.label === "cup")).toBe(true);
    expect(simObservation(5_000).objects).toEqual([]);
  });
});
