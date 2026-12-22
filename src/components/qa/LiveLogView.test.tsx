import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { LiveLogView } from "./LiveLog";
import { log, clearLog, getLog } from "@/lib/qa-logger";
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({ reports: [], pending: [], failedImports: [] }),
}));
afterEach(() => {
  cleanup();
  clearLog();
});
it("separates no matches from an empty log and confirms before removing hidden history", () => {
  clearLog();
  log("error", "app", "Synthetic fault");
  log("success", "folder", "Synthetic success");
  render(<LiveLogView />);
  fireEvent.click(screen.getByRole("button", { name: "Problems only" }));
  expect(screen.getByText("1 of 2 entries")).toBeVisible();
  expect(screen.getByRole("button", { name: "Download filtered log" })).toBeEnabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Search log" }), {
    target: { value: "folder" },
  });
  fireEvent.click(screen.getByText("Show all entries"));
  expect(screen.getByText("2 of 2 entries")).toBeVisible();
  fireEvent.click(screen.getByText("Clear"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(getLog()).toHaveLength(2);
  fireEvent.click(screen.getByText("Clear"));
  fireEvent.click(screen.getByText("Clear all history"));
  expect(getLog()).toHaveLength(0);
});
