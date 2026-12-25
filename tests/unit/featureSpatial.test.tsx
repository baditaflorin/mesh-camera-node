import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Feature } from "../../src/Feature";
import { config } from "../../src/config";
import { CHECK_DEFAULTS, type Check } from "../../src/protocol";

const KEY = "mesh-camera-node:node";

function seed(checks: Check[] | null) {
  localStorage.setItem(KEY, JSON.stringify({ v: 1, name: "door", checks, unsupported: [], hubRev: null }));
}
const stored = (): Check[] => JSON.parse(localStorage.getItem(KEY)!).checks;

const zone: Check = { id: "zone1", type: "zone", params: { ...CHECK_DEFAULTS.zone, name: "mat", x: 0.1, y: 0.5, w: 0.4, h: 0.4 } };
const line: Check = { id: "line1", type: "line_crossing", params: { ...CHECK_DEFAULTS.line_crossing, name: "door line", x1: 0.5, y1: 0, x2: 0.5, y2: 1 } };

function open() {
  window.history.replaceState(null, "", "/?sim=1");
  return render(<Feature room={null} config={config} />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
});

describe("preview toggle", () => {
  it("is off by default when only presence checks run, to save battery", () => {
    open();
    const btn = screen.getByRole("button", { name: "Show picture and setup" });
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Watch one area only" })).toBeNull();
    expect(document.querySelector(".cam-stage")).toHaveClass("cam-stage-off");
  });

  it("is on by default while a zone, line or lights check exists", () => {
    for (const c of [zone, line, { id: "lights", type: "lights", params: { ...CHECK_DEFAULTS.lights } } as Check]) {
      localStorage.clear();
      seed([c]);
      const { unmount } = open();
      expect(screen.getByRole("button", { name: "Hide picture and setup" })).toHaveAttribute("aria-pressed", "true");
      expect(document.querySelector(".cam-stage")).not.toHaveClass("cam-stage-off");
      unmount();
    }
  });

  it("can be turned on to draw, and off again", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show picture and setup" }));
    expect(screen.getByRole("button", { name: "Watch one area only" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Notice who crosses a line" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Notice the lights" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide picture and setup" }));
    expect(screen.queryByRole("button", { name: "Watch one area only" })).toBeNull();
  });

  it("asks what it is for, then says what to drag", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show picture and setup" }));
    fireEvent.click(screen.getByRole("button", { name: "Notice who crosses a line" }));
    expect(screen.getByText("Now drag a line on the picture across the Gate. The arrow shows which way counts as “in”.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Watch one area only" }));
    expect(screen.getByRole("button", { name: "People" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Cars" }));
    fireEvent.click(screen.getByRole("button", { name: "Door" }));
    expect(screen.getByText("Now drag a box on the picture around the Door.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "your own name for it" }), { target: { value: "shed" } });
    expect(screen.getByText("Now drag a box on the picture around the shed.")).toBeInTheDocument();
  });
});

describe("lights check", () => {
  it("is added once, saved, and shown in the list", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show picture and setup" }));
    const add = screen.getByRole("button", { name: "Notice the lights" });
    fireEvent.click(add);
    expect(screen.getByText("lights")).toBeInTheDocument();
    expect(add).toBeDisabled();
    const saved = stored();
    expect(saved.map((c) => c.type)).toEqual(["person_presence", "lights"]); // the default presence check is kept
    expect(saved[1]!.params).toMatchObject({ onAbove: 0.3, offBelow: 0.18, stableMs: 3000 });
  });

  it("can be deleted again", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show picture and setup" }));
    fireEvent.click(screen.getByRole("button", { name: "Notice the lights" }));
    fireEvent.click(screen.getByRole("button", { name: "delete lights" }));
    expect(stored().map((c) => c.type)).toEqual(["person_presence"]);
    expect(screen.getByRole("button", { name: "Notice the lights" })).toBeEnabled();
  });
});

describe("zones and lines in the list", () => {
  it("show their names and live state, in plain words", () => {
    seed([zone, line]);
    open();
    expect(screen.getByText("zone: mat")).toBeInTheDocument();
    expect(screen.getByText("line: door line")).toBeInTheDocument();
    expect(screen.getAllByText("waiting").length).toBeGreaterThan(0);
  });

  it("rename accepts a valid name and keeps it", () => {
    seed([zone]);
    open();
    const field = screen.getByLabelText("name");
    fireEvent.change(field, { target: { value: "Front door" } });
    fireEvent.blur(field);
    expect(screen.getByText("zone: Front door")).toBeInTheDocument();
    expect(stored()[0]!.params.name).toBe("Front door");
  });

  it("rename refuses an invalid name, says so, and keeps the old one", () => {
    seed([zone]);
    open();
    const field = screen.getByLabelText("name");
    fireEvent.change(field, { target: { value: "bad/name" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent(/Letters, digits/);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(stored()[0]!.params.name).toBe("mat");
    expect(screen.getByText("zone: mat")).toBeInTheDocument();
  });

  it("flip in/out toggles invert on a line only", () => {
    seed([zone, line]);
    open();
    expect(screen.getAllByRole("button", { name: "Flip in/out" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Flip in/out" }));
    expect(stored().find((c) => c.id === "line1")!.params.invert).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Flip in/out" }));
    expect(stored().find((c) => c.id === "line1")!.params.invert).toBe(false);
  });

  it("delete removes just that check", () => {
    seed([zone, line]);
    open();
    fireEvent.click(screen.getByRole("button", { name: "delete zone: mat" }));
    expect(stored().map((c) => c.id)).toEqual(["line1"]);
    expect(screen.queryByText("zone: mat")).toBeNull();
    const row = screen.getByText("line: door line").closest("li")!;
    expect(within(row).getByRole("button", { name: /delete/ })).toBeInTheDocument();
  });

  it("presence checks have no edit controls", () => {
    open();
    expect(screen.queryByRole("button", { name: /^delete/ })).toBeNull();
    expect(screen.getByText("Looks for: a person")).toBeInTheDocument();
  });
});
