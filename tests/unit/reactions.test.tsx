import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { capturePhoto, speak } from "../../src/reactions";
import { useReactions } from "../../src/useReactions";
import type { ServerLinkView } from "../../src/useServerLink";

const link = (act: ServerLinkView["act"], sendPhoto = vi.fn()) => ({ act, sendPhoto }) as unknown as ServerLinkView;
const canvas = () => {
  const ctx = { fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,QUJD");
  return ctx;
};

afterEach(() => vi.restoreAllMocks());

describe("reactions", () => {
  it("sends the photo camhub asked for, once, and says so", () => {
    canvas();
    const sendPhoto = vi.fn();
    const ref = { current: null };
    const { result, rerender } = renderHook(({ l }) => useReactions(l, ref, true), {
      initialProps: { l: link({ seq: 1, photo: "0123456789abcdef" }, sendPhoto) },
    });
    expect(sendPhoto).toHaveBeenCalledWith("0123456789abcdef", "QUJD");
    expect(result.current).toBe("Took a photo for your alert.");
    rerender({ l: link(null, sendPhoto) });
    expect(sendPhoto).toHaveBeenCalledTimes(1);
  });

  it("asks for a tap when the browser will not make a sound", () => {
    const { result } = renderHook(() => useReactions(link({ seq: 1, beep: true }), { current: null }, false));
    expect(result.current).toBe("Tap this screen once so it can make sounds.");
  });

  it("takes no picture when there is no camera picture", () => {
    expect(capturePhoto(null, false)).toBeNull();
  });

  it("cannot speak where the browser cannot", () => {
    expect(speak("hello")).toBe("speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined");
  });
});
