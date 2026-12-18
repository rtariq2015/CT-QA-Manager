import { describe, expect, it } from "vitest";
import type { Report } from "./qa-data";
import { laterPassingRepeat } from "./qa-repeat";

const report = (
  id: string,
  date: string,
  time: string,
  sections: [string, "OK" | "NOT OK" | "Aborted"][],
  extra: Partial<Report> = {},
) =>
  ({
    id,
    scanner: "flash",
    date,
    time,
    fileName: `${id}.pdf`,
    sizeKb: 1,
    type: "Monthly",
    suggested: "Monthly",
    confidence: "likely",
    needsReview: true,
    pages: 1,
    measurements: [],
    printedStatus: sections.some(([, s]) => s === "NOT OK") ? "NOT OK" : "OK",
    printedSections: sections.map(([label, status]) => ({ label, status, page: 1 })),
    identity: { state: "assigned", unitId: "u1", printed: [] },
    ...extra,
  }) as Report;

describe("a later repeat that passed", () => {
  const failed = report("a", "2026-08-03", "07:40:54", [
    ["Noise", "OK"],
    ["MTF", "NOT OK"],
  ]);
  it("finds the first later report within three days where every failed test passed", () => {
    const later = report("b", "2026-08-04", "08:00:00", [["MTF", "OK"]]);
    const latest = report("c", "2026-08-05", "08:00:00", [["MTF", "OK"]]);
    expect(laterPassingRepeat(failed, [latest, failed, later])?.id).toBe("b");
  });
  it("ignores earlier, too late, failed again, other scanner, other unit and unrelated reports", () => {
    const others = [
      report("earlier", "2026-08-02", "08:00:00", [["MTF", "OK"]]),
      report("late", "2026-08-06", "08:00:00", [["MTF", "OK"]]),
      report("again", "2026-08-03", "09:00:00", [["MTF", "NOT OK"]]),
      report("both", "2026-08-03", "10:00:00", [
        ["MTF", "OK"],
        ["MTF", "Aborted"],
      ]),
      report("edge", "2026-08-03", "11:00:00", [["MTF", "OK"]], { scanner: "edge" }),
      report("unit", "2026-08-03", "12:00:00", [["MTF", "OK"]], {
        identity: { state: "assigned", unitId: "u2", printed: [] },
      } as unknown as Partial<Report>),
      report("noise", "2026-08-03", "13:00:00", [["Noise", "OK"]]),
    ];
    expect(laterPassingRepeat(failed, others)).toBeUndefined();
  });
  it("needs every failed test to pass and only applies to a printed NOT OK", () => {
    const two = report("d", "2026-08-03", "07:00:00", [
      ["MTF", "NOT OK"],
      ["Slice", "NOT OK"],
    ]);
    expect(
      laterPassingRepeat(two, [report("e", "2026-08-03", "08:00:00", [["MTF", "OK"]])]),
    ).toBeUndefined();
    expect(
      laterPassingRepeat(two, [
        report("f", "2026-08-03", "08:00:00", [
          ["MTF", "OK"],
          ["Slice", "OK"],
        ]),
      ])?.id,
    ).toBe("f");
    const ok = report("g", "2026-08-03", "07:00:00", [["MTF", "OK"]]);
    expect(
      laterPassingRepeat(ok, [report("h", "2026-08-03", "08:00:00", [["MTF", "OK"]])]),
    ).toBeUndefined();
  });
  it("needs both reports assigned to the same scanner, not Legacy or in conflict", () => {
    const later = report("b", "2026-08-03", "08:00:00", [["MTF", "OK"]]);
    const legacy = { identity: { state: "unassigned", printed: [] } } as Partial<Report>;
    const conflict = {
      identity: { state: "conflict", unitId: "u1", printed: [] },
    } as Partial<Report>;
    const unassigned = (r: Report) => ({ ...r, ...legacy }) as Report;
    // Two Legacy reports of the same model may come from two different X.cite scanners.
    expect(laterPassingRepeat(unassigned(failed), [unassigned(later)])).toBeUndefined();
    expect(laterPassingRepeat(failed, [unassigned(later)])).toBeUndefined();
    expect(laterPassingRepeat(unassigned(failed), [later])).toBeUndefined();
    expect(laterPassingRepeat({ ...failed, ...conflict } as Report, [later])).toBeUndefined();
    expect(laterPassingRepeat(failed, [{ ...later, ...conflict } as Report])).toBeUndefined();
    expect(laterPassingRepeat(failed, [later])?.id).toBe("b");
  });
});
