import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Report } from "@/lib/qa-data";
import { DEFAULT, normalizeConfig } from "@/lib/qa-settings";
import { ReportPreview } from "./ReportPreview";

vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    config: normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [],
      sources: [],
      assignments: {},
    }),
    settingsReady: true,
    assignReport: vi.fn(),
  }),
}));
afterEach(cleanup);

const report = (over: Partial<Report>) =>
  ({
    id: "synthetic-1",
    fileName: "synthetic.pdf",
    date: "2026-12-10",
    time: "07:00:00",
    scanner: "flash",
    pages: 3,
    type: "Daily",
    suggested: "Daily",
    confidence: "likely",
    needsReview: false,
    printedStatus: "OK",
    measurements: [],
    ...over,
  }) as Report;

it("skips an empty first page when another page has results", () => {
  render(
    <ReportPreview
      report={report({ printedSections: [{ label: "Noise", status: "OK", page: 2 }] })}
    />,
  );
  expect(screen.queryByRole("region", { name: "Page 1" })).toBeNull();
  expect(screen.getByRole("region", { name: "Page 2" })).toHaveTextContent("Noise");
  expect(screen.queryByText(/No results could be read/)).toBeNull();
});

it("says so on page 1 when nothing at all was read", () => {
  render(<ReportPreview report={report({})} />);
  expect(screen.getByRole("region", { name: "Page 1" })).toHaveTextContent(
    "No results could be read from this report.",
  );
  expect(screen.queryByRole("region", { name: "Page 2" })).toBeNull();
});

it("keeps the scanner change tucked away for a matched report", () => {
  const { container } = render(
    <ReportPreview
      report={report({
        identity: { state: "assigned", unitId: "u1", printed: [] },
      } as Partial<Report>)}
    />,
  );
  expect(container.querySelector("details")).not.toHaveAttribute("open");
  expect(screen.getByText("Change scanner")).toBeInTheDocument();
  cleanup();
  render(<ReportPreview report={report({})} />);
  expect(screen.getByText("Not matched to a scanner yet")).toBeInTheDocument();
});
