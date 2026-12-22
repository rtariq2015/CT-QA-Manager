import { afterEach, expect, it, vi } from "vitest";
import { applyDisplaySize, displaySizes, readDisplaySize } from "./qa-display";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem("qa-display-percent");
});

it("restores supported sizes without touching portable settings", () => {
  const setDisplaySize = vi.fn();
  vi.stubGlobal("ctqaDesktop", { setDisplaySize });
  const original = localStorage.getItem("qa-settings");
  localStorage.setItem("qa-display-percent", "999");
  expect(readDisplaySize()).toBe(100);
  expect(applyDisplaySize(999)).toBe(false);
  expect(setDisplaySize).not.toHaveBeenCalled();
  for (const size of displaySizes) {
    expect(applyDisplaySize(size)).toBe(true);
    expect(readDisplaySize()).toBe(size);
    expect(setDisplaySize).toHaveBeenLastCalledWith(size);
  }
  expect(localStorage.getItem("qa-settings")).toBe(original);
});

it("keeps scaling available for the session if saving fails", () => {
  const setDisplaySize = vi.fn();
  vi.stubGlobal("ctqaDesktop", { setDisplaySize });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Unavailable");
  });
  expect(applyDisplaySize(125)).toBe(false);
  expect(setDisplaySize).toHaveBeenCalledWith(125);
});
