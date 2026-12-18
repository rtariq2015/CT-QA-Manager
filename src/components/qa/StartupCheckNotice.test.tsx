import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { _resetStartupCheck, finishStartupCheck } from "@/lib/qa-startup-check";
import { StartupCheckNotice } from "./StartupCheckNotice";

const state = vi.hoisted(() => ({
  startupError: null as string | null,
  reloadRequired: false,
  filingError: null as string | null,
}));
vi.mock("@/lib/qa-store", () => ({ useQa: () => ({ ...state }) }));

beforeEach(() => {
  vi.useFakeTimers();
  _resetStartupCheck();
  state.startupError = null;
  state.reloadRequired = false;
  state.filingError = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the message only when the start-up check takes a while, and hides it when done", () => {
  render(<StartupCheckNotice />);
  expect(screen.queryByRole("status")).toBeNull();
  act(() => void vi.advanceTimersByTime(1000));
  expect(screen.getByRole("status")).toHaveTextContent("Checking your reports…");
  act(() => finishStartupCheck());
  expect(screen.queryByRole("status")).toBeNull();
});

it("never shows after a quick start", () => {
  render(<StartupCheckNotice />);
  act(() => finishStartupCheck());
  act(() => void vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([
  ["a start-up problem", () => void (state.startupError = "SYNTHETIC recovery problem")],
  ["a reload request", () => void (state.reloadRequired = true)],
  ["a filing save problem", () => void (state.filingError = "SYNTHETIC filing problem")],
])("leaves %s to its own alert instead of checking forever", (_, set) => {
  set();
  render(<StartupCheckNotice />);
  act(() => void vi.advanceTimersByTime(600_000));
  expect(screen.queryByRole("status")).toBeNull();
});
