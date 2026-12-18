import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { _resetStartupCheck, finishStartupCheck } from "@/lib/qa-startup-check";
import { StartupCheckNotice } from "./StartupCheckNotice";

const state = vi.hoisted(() => ({ startupError: null as string | null }));
vi.mock("@/lib/qa-store", () => ({ useQa: () => ({ startupError: state.startupError }) }));

beforeEach(() => {
  vi.useFakeTimers();
  _resetStartupCheck();
  state.startupError = null;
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

it("leaves a start-up problem to its own alert", () => {
  state.startupError = "SYNTHETIC recovery problem";
  render(<StartupCheckNotice />);
  act(() => void vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("status")).toBeNull();
});
