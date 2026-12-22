import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
import { TroubleshootingGuide } from "./settings/TroubleshootingGuide";
afterEach(cleanup);
it("resets guidance when the problem changes and offers escalation", () => {
  render(<TroubleshootingGuide />);
  fireEvent.click(screen.getByText("Next step"));
  expect(screen.getByText("Step 2 of 3")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Choose a problem"), { target: { value: "3" } });
  expect(screen.getByText("Step 1 of 3")).toBeVisible();
  fireEvent.click(screen.getByText("Next step"));
  fireEvent.click(screen.getByText("Next step"));
  expect(screen.getByText(/keep QA State and QA Library intact/)).toBeVisible();
  expect(screen.getByText(/Still stuck/)).toBeVisible();
});
