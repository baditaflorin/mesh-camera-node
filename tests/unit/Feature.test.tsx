import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Feature } from "../../src/Feature";
import { config } from "../../src/config";

function setCameraApi(present: boolean) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: present ? { getUserMedia: vi.fn() } : undefined,
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => setCameraApi(false));

describe("Feature", () => {
  it("waits for a tap before touching the camera and says it is not watching yet", () => {
    setCameraApi(true);
    render(<Feature room={null} config={config} />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(/^node-/);
    expect(screen.getByText("Not watching yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start camera" })).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("reports no_camera honestly when the browser has no camera API", () => {
    setCameraApi(false);
    render(<Feature room={null} config={config} />);
    expect(screen.getByText("No camera found")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start camera" })).toBeNull();
  });

  it("runs the simulated detector with ?sim=1, no camera needed", () => {
    setCameraApi(false);
    window.history.replaceState(null, "", "/?sim=1");
    render(<Feature room={null} config={config} />);
    expect(screen.getByText("Watching")).toBeInTheDocument();
    expect(screen.getByText(/Practice mode/)).toBeInTheDocument();
    expect(screen.getByText("Looks for: a person")).toBeInTheDocument();
  });

  it("while running, says honestly whether the screen is kept awake", async () => {
    setCameraApi(false);
    window.history.replaceState(null, "", "/?sim=1");
    // jsdom has no Wake Lock API: the page must tell the person to keep the screen on
    render(<Feature room={null} config={config} />);
    expect(await screen.findByText(/Keep the screen on/)).toBeInTheDocument();
  });

  it("says the screen is kept awake when the API grants the lock", async () => {
    setCameraApi(false);
    window.history.replaceState(null, "", "/?sim=1");
    const release = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request: vi.fn(async () => ({ release, addEventListener: () => undefined })) },
    });
    try {
      render(<Feature room={null} config={config} />);
      expect(await screen.findByText(/Keeping the screen awake/)).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "wakeLock", { configurable: true, value: undefined });
    }
  });

  it("shows no wake-lock line before the camera runs", () => {
    setCameraApi(true);
    render(<Feature room={null} config={config} />);
    expect(screen.queryByText(/screen/i)).toBeNull();
  });

  it("darkens the screen on request and comes back with a tap", () => {
    setCameraApi(false);
    window.history.replaceState(null, "", "/?sim=1");
    render(<Feature room={null} config={config} />);
    fireEvent.click(screen.getByRole("button", { name: "Darken the screen" }));
    fireEvent.click(screen.getByRole("button", { name: /Tap to light up the screen/ }));
    expect(screen.queryByText("Tap to light up the screen")).toBeNull();
  });
});
