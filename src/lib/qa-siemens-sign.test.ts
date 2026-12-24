import { refreshParsedReport } from "./qa-parser-upgrade";
import { triage } from "./qa-triage";
import { expect, it } from "vitest";
import { parseSiemensPages } from "./qa-parser";

it.each(["Definition Flash", "Definition Edge", "Drive"])(
  "retains signed VB values and limits for %s",
  (model) => {
    const report = parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM " + model,
            "2026-01-05 02:15:00",
            "Quality Daily Homogeneity",
            "Test Results OK",
            "Test: Body",
            "Voltage 120 kV",
            "Water Value Results for System A",
            "Slice 1 −1.25 HU (−0.5) −3.0 ... 3.0 HU",
          ],
        },
      ],
      "synthetic.pdf",
      1,
    );
    expect(report.measurements).toMatchObject([
      { metric: "water", value: -1.25, baseline: -0.5, lower: -3, upper: 3 },
    ]);
    const prior = { ...report, measurements: [{ ...report.measurements[0]!, value: 1.25 }] };
    const refreshed = refreshParsedReport(prior, report);
    expect(refreshed.measurements).toHaveLength(2);
    expect(refreshed.extractionIncomplete).toBe(true);
    expect(triage(refreshed).needsReview).toBe(true);
  },
);

it("retains signed X.cite marker offsets and limits", () => {
  const report = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM X.cite",
          "Summary",
          "Lightmarker (IEC Constancy) 08/01/2025 6:17:02 AM OK",
          "3 Lightmarker (IEC Constancy)",
          "3.1.1 Body mode",
          "Voltage 120 kV",
          "Mode Description Result [mm] Status",
          "Tolerance: −2.00 … 2.00",
          "120kV; FFS2x2;",
          "Body;",
          "−1.00",
          "In Tol.",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(report.measurements).toMatchObject([
    { metric: "lightmarker", value: -1, lower: -2, upper: 2 },
  ]);
});
