import { trendDetails } from "./qa-trend-details";
import { describe, expect, it } from "vitest";
import {
  trendWarnings,
  trendCohorts,
  trendEvidence,
  trendRange,
  type Measurement,
  type Report,
} from "./qa-data";
import { parseSiemensPages } from "./qa-parser";
import { monthlyWaiting } from "./qa-monthly-status";

const m = (value: number): Measurement => ({
  metric: "noise",
  context: "120 kV",
  value,
  unit: "HU",
  lower: 0,
  upper: 10,
  baseline: 5,
  page: 1,
  tube: "A",
  mode: "Body",
  kv: 120,
  slice: 1,
  kernel: "Br40",
  referenceDate: "2026-01-01",
  referenceTest: false,
  limitSource: "printed",
});
const rep = (date: string, value: number, extra: Partial<Report> = {}): Report => ({
  id: date,
  scanner: "flash",
  date,
  time: "07:00",
  type: "Daily",
  suggested: "Daily",
  program: "daily",
  confidence: "certain",
  needsReview: true,
  pages: 1,
  fileName: "unchanged.pdf",
  sizeKb: 1,
  printedStatus: "NOT OK",
  originalUrl: "ctqa://app/saved-report/old.pdf",
  identity: { state: "assigned", unitId: "physical-a", archiveRoot: "Unit-original", printed: [] },
  measurements: [m(value)],
  ...extra,
});

describe("trendWarnings", () => {
  it("warns when a reading rises 3 reports in a row toward its limit", () => {
    const w = trendWarnings(
      [rep("2026-11-01", 5), rep("2026-11-02", 6), rep("2026-11-03", 7), rep("2026-11-04", 8)],
      "flash",
    );
    expect(w).toHaveLength(1);
    expect(w[0]?.direction).toBe("rising");
  });
  it("does not warn after only 2 rises", () => {
    expect(
      trendWarnings(
        [rep("2026-11-01", 7), rep("2026-11-02", 5), rep("2026-11-03", 6), rep("2026-11-04", 8)],
        "flash",
      ),
    ).toHaveLength(0);
  });
  it("does not warn when rising back toward the middle", () => {
    expect(
      trendWarnings(
        [rep("2026-11-01", 1), rep("2026-11-02", 2), rep("2026-11-03", 3), rep("2026-11-04", 4)],
        "flash",
      ),
    ).toHaveLength(0);
  });
});

describe("derived comparable evidence", () => {
  const four = () => [5, 6, 7, 8].map((value, i) => rep(`2026-11-0${i + 1}`, value));
  const cohorts = (reports: Report[]) => trendCohorts(reports, "physical-a", "flash");
  it.each(["Other", "Monthly"] as const)(
    "evaluates Daily candidates after earlier %s without changing raw cohorts or episodes",
    (type) => {
      const daily = four().map((r, i) => ({ ...r, date: `2026-11-0${i + 2}` }));
      const reports = [rep("2026-11-01", 4, { id: "earlier", type }), ...daily];
      const before = JSON.stringify(reports);
      const result = cohorts(reports);
      expect(result).toHaveLength(1);
      expect(result[0]?.points).toHaveLength(5);
      expect(trendWarnings(reports, "flash")).toHaveLength(1);
      expect(trendWarnings(reports, "flash")[0]).toMatchObject({
        direction: "rising",
        reportCount: 4,
        cohort: result[0]?.id,
        episode: result[0]?.episode,
      });
      const structure = (items: Report[]) =>
        cohorts(items).map((c) => ({
          id: c.id,
          episode: c.episode,
          points: c.points.map((p) => [p.r.id, p.ordinal, p.m]),
        }));
      expect(structure(reports.map((r) => ({ ...r, type: "Daily" })))).toEqual(structure(reports));
      expect(trendWarnings([reports[0]!, ...daily.slice(1)], "flash")).toEqual([]);
      expect(JSON.stringify(reports)).toBe(before);
      const aliased = reports.map((r, i) => (i < 2 ? { ...r, contentDigest: "b".repeat(64) } : r));
      expect(trendWarnings(aliased, "flash")).toEqual([]);
      const ambiguous = reports.map((r, i) =>
        i === 2 ? { ...r, measurements: [m(6), m(6.5)] } : r,
      );
      expect(trendWarnings(ambiguous, "flash")).toEqual([]);
    },
  );
  it("retains a nonDaily reference boundary before selecting Daily warning candidates", () => {
    const reports = [
      rep("2026-11-01", 5),
      rep("2026-11-02", 6),
      rep("2026-11-03", 6.5, {
        type: "Other",
        measurements: [{ ...m(6.5), referenceDate: "2026-02-01" }],
      }),
      rep("2026-11-04", 7),
      rep("2026-11-05", 8),
    ];
    const result = cohorts(reports);
    expect(result.map((c) => c.points.length).sort()).toEqual([1, 2, 2]);
    expect(result.flatMap((c) => c.points)).toHaveLength(5);
    expect(trendWarnings(reports, "flash")).toEqual([]);
    // Demonstrates why filtering Other before constructing the episodes would be unsafe.
    expect(
      trendWarnings(
        reports.filter((r) => r.type === "Daily"),
        "flash",
      ),
    ).toHaveLength(1);
  });
  it("counts report acquisitions, not routine/reference pairs, raw copies or content aliases", () => {
    const reports = four()
      .slice(0, 2)
      .map((r, i) => ({
        ...r,
        measurements: [m(5 + i * 2), { ...m(6 + i * 2), referenceTest: true }],
      }));
    expect(trendWarnings(reports, "flash")).toEqual([]);
    expect(cohorts(reports)).toHaveLength(2);
    expect(cohorts(reports).map((c) => trendEvidence(c).reportCount)).toEqual([2, 2]);
    const one = rep("2026-11-01", 5, { measurements: [5, 6, 7, 8].map(m) });
    expect(trendWarnings([one], "flash")).toEqual([]);
    expect(cohorts([one])[0]?.points).toHaveLength(4);
    expect(trendWarnings(Array(4).fill(one), "flash")).toEqual([]);
    expect(cohorts(Array(4).fill(one))[0]?.points).toHaveLength(16);
    expect(
      trendWarnings(
        four().map((r) => ({ ...r, contentDigest: "a".repeat(64) })),
        "flash",
      ),
    ).toEqual([]);
    const equal = four().map((r) => ({ ...r, measurements: [m(5)] }));
    expect(cohorts(equal)[0]?.points).toHaveLength(4);
    expect(trendEvidence(cohorts(equal)[0]!).sufficient).toBe(true);
    expect(trendWarnings(equal, "flash")).toEqual([]);
  });
  it("keeps the rising/falling rule and raw exceptions and metadata without any mutation", () => {
    const reports = four(),
      before = JSON.stringify(reports);
    const warning = trendWarnings(reports, "flash")[0]!;
    expect(warning).toMatchObject({ direction: "rising", reportCount: 4 });
    expect(
      cohorts(reports)
        .find((c) => c.id === warning.cohort && c.episode === warning.episode)
        ?.points.map((p) => p.r.id),
    ).toEqual(reports.map((r) => r.id));
    expect(
      trendWarnings(
        four().map((r, i) => ({ ...r, measurements: [m(5 - i)] })),
        "flash",
      )[0]?.direction,
    ).toBe("falling");
    expect(
      trendWarnings(
        four().map((r, i) => ({ ...r, measurements: [m([5, 7, 6, 8][i]!)] })),
        "flash",
      ),
    ).toEqual([]);
    expect(trendWarnings(reports.slice(1), "flash")).toEqual([]);
    expect(
      trendWarnings([...reports.slice(0, 3), { ...reports[3]!, measurements: [m(11)] }], "flash"),
    ).toEqual([]);
    expect(JSON.stringify(reports)).toBe(before);
    expect(cohorts(reports)[0]?.points[0]?.m).toBe(reports[0]?.measurements[0]);
  });
  it.each([
    { tube: "B" as const },
    { mode: "Head" },
    { slice: 2 },
    { kernel: "Hr60" },
    { kv: 100 },
    { context: "Position 2" },
    { unit: "mm" },
    { referenceTest: true },
    { referenceDate: "2026-02-01" },
    { baseline: 4 },
    { lower: 1 },
    { upper: 11 },
  ])("separates independently changed printed dimensions %j", (change) => {
    const first = rep("2026-11-01", 5),
      second = rep("2026-11-02", 6, { measurements: [{ ...m(6), ...change }] });
    expect(cohorts([first, second])).toHaveLength(2);
    expect(trendWarnings([first, second], "flash")).toEqual([]);
  });
  it("separates physical models/units and missing attribution without promoting legacy data", () => {
    const reports = four();
    const other = reports.map((r) => ({
      ...r,
      id: `other-${r.id}`,
      identity: { ...r.identity!, unitId: "physical-b" },
      measurements: [m(9)],
    }));
    expect(cohorts([...reports, ...other])[0]?.points).toHaveLength(4);
    expect(trendWarnings(other, "flash")).toEqual([]);
    expect(trendCohorts(reports, "", "flash")).toEqual([]);
    expect(trendCohorts(reports, "physical-a", "xcite")).toEqual([]);
    const missing: Report[] = [
      {
        ...reports[0]!,
        measurements: reports[0]!.measurements.map(({ referenceTest: _ignored, ...rest }) => rest),
      },
      { ...reports[1]!, measurements: [{ ...m(6), context: "" }] },
      {
        ...reports[2]!,
        measurements: reports[2]!.measurements.map(({ referenceDate: _ignored, ...rest }) => rest),
      },
      { ...reports[3]!, program: "unknown" },
    ];
    expect(cohorts(missing).flatMap((c) => c.points)).toHaveLength(4);
    expect(
      cohorts(missing).every(
        (c) =>
          !c.comparable && !trendEvidence(c).sufficient && trendEvidence(c).offset === undefined,
      ),
    ).toBe(true);
    expect(trendWarnings(missing, "flash")).toEqual([]);
  });
  it("never reconnects A to A after B; equal-time ties do not invent progression", () => {
    const reports = [1, 2, 3, 4, 5, 6].map((n, i) =>
      rep(`2026-11-0${n}`, 5 + i / 2, {
        measurements: [{ ...m(5 + i / 2), referenceDate: n === 3 ? "2026-02-01" : "2026-01-01" }],
      }),
    );
    const result = cohorts(reports);
    expect(result.map((c) => c.points.length).sort()).toEqual([1, 2, 3]);
    expect(result.filter((c) => c.current)).toHaveLength(1);
    expect(trendWarnings(reports, "flash")).toEqual([]);
    expect(
      cohorts([...reports].reverse()).map((c) => ({
        id: c.id,
        episode: c.episode,
        ids: c.points.map((p) => p.r.id),
      })),
    ).toEqual(
      result.map((c) => ({ id: c.id, episode: c.episode, ids: c.points.map((p) => p.r.id) })),
    );
    expect(
      trendWarnings(
        four().map((r) => ({ ...r, date: "2026-11-01" })),
        "flash",
      ),
    ).toEqual([]);
    const tied = [reports[0]!, { ...reports[2]!, date: reports[0]!.date }, ...reports.slice(3)];
    expect(
      cohorts(tied)
        .filter((c) => c.comparable)
        .at(-1)?.points,
    ).toHaveLength(3);
    expect(trendWarnings(tied, "flash")).toEqual([]);
  });
  it("keeps absent acquisition fields, impossible pages, reference dates and invalid timestamps report-local", () => {
    const reports = four();
    for (const field of [
      "mode",
      "kv",
      "slice",
      "kernel",
      "tube",
      "referenceDate",
      "limitSource",
    ] as const) {
      const incomplete = reports.map((r) => ({
        ...r,
        measurements: r.measurements.map((original) => {
          const copy = { ...original };
          delete copy[field];
          return copy;
        }),
      }));
      expect(cohorts(incomplete).flatMap((c) => c.points)).toHaveLength(4);
      expect(cohorts(incomplete).every((c) => !c.comparable)).toBe(true);
      expect(trendWarnings(incomplete, "flash")).toEqual([]);
    }
    for (const change of [{ referenceDate: "2026-02-30" }, { page: 2 }]) {
      const invalid = reports.map((r) => ({
        ...r,
        measurements: [{ ...r.measurements[0]!, ...change }],
      }));
      expect(cohorts(invalid).every((c) => !c.comparable)).toBe(true);
    }
    expect(
      trendWarnings(
        reports.map((r) => ({ ...r, time: "unknown" })),
        "flash",
      ),
    ).toEqual([]);
  });
  it("uses relevant episode dates for range and withholds an ambiguous reference offset", () => {
    const reports = four();
    const unrelated = {
      ...rep("2027-12-01", 5),
      measurements: [{ ...m(5), metric: "water" as const }],
    };
    const cohort = cohorts([unrelated, ...reports]).find((c) => c.metric === "noise")!;
    expect(trendRange(cohort, 90)).toHaveLength(4);
    expect(trendEvidence(cohort).contributors).toBe(4);
    expect(trendEvidence(cohort).offset).toBeCloseTo(0.3, 12);
    const ambiguous = cohorts(
      reports.map((r, i) => (i === 1 ? { ...r, measurements: [m(6), m(6.5)] } : r)),
    )[0]!;
    expect(ambiguous.points).toHaveLength(5);
    expect(trendEvidence(ambiguous)).toMatchObject({ sufficient: false, contributors: 0 });
    expect(trendEvidence(ambiguous).offset).toBeUndefined();
    expect(
      trendWarnings(
        ambiguous.points.map((p) => p.r),
        "flash",
      ),
    ).toEqual([]);
  });
  it.each(["vb", "va40"])(
    "keeps real %s mixed-page parser attribution, NOT OK and all original values",
    (layout) => {
      const vb = [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Software Version syngo CT VB30A_SP10",
            "2026-11-01 07:00:00",
          ],
        },
        {
          page: 2,
          lines: [
            "1. Quality IEC Constancy Reference MTF NOT OK........3",
            "2. Quality IEC Constancy MTF OK........3",
          ],
        },
        {
          page: 3,
          lines: [
            "1. Quality IEC Constancy Reference MTF",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 13 lp/cm 9 ... 12 lp/cm",
            "2. Quality IEC Constancy MTF",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 10 lp/cm 9 ... 12 lp/cm",
          ],
        },
      ];
      const rows = [
        "Slice 50% [lp/cm] 10% [lp/cm]",
        "Tolerance: 10 … 20 Tolerance: 20 … 30",
        "6 12.9 12.2 24.5 24.7 In Tol.",
      ];
      const va40 = [
        {
          page: 1,
          lines: [
            "SOMATOM X.cite",
            "Daily QA",
            "Example Imaging Center | SOMATOM X.cite | Serial Number: 123456 | Customer ID: 7890",
          ],
        },
        {
          page: 2,
          lines: [
            "Summary",
            "Reference MTF (IEC Constancy) 11/01/2026 6:16:19 AM Not OK",
            "MTF (IEC Constancy) 11/01/2026 6:17:02 AM OK",
          ],
        },
        {
          page: 3,
          lines: [
            "2 Reference MTF (IEC Constancy)",
            "2.1.1 Typical Body Mode",
            "Voltage 120 kV",
            ...rows,
            "3 MTF (IEC Constancy)",
            "3.1.1 Typical Body Mode",
            "Voltage 120 kV",
            ...rows,
          ],
        },
      ];
      const parsed = parseSiemensPages(layout === "vb" ? vb : va40, "synthetic.pdf", 1);
      const count = layout === "vb" ? 2 : 4;
      expect(parsed.measurements).toHaveLength(count);
      expect(new Set(parsed.measurements.map((x) => x.referenceTest))).toEqual(
        new Set([true, false]),
      );
      expect(parsed.printedStatus).toBe("NOT OK");
      const reports = [0, 1].map((i) => ({
        ...parsed,
        id: `raw-${i}`,
        date: `2026-11-0${i + 1}`,
        type: "Daily" as const,
        identity: {
          state: "assigned" as const,
          unitId: "physical-a",
          archiveRoot: "Unit-old",
          printed: [],
        },
      }));
      const before = JSON.stringify(reports),
        grouped = trendCohorts(reports, "physical-a", parsed.scanner);
      expect(grouped.flatMap((c) => c.points)).toHaveLength(count * 2);
      expect(trendWarnings(reports, parsed.scanner)).toEqual([]);
      expect(grouped.every((c) => !trendEvidence(c).sufficient)).toBe(true);
      expect(JSON.stringify(reports)).toBe(before);
    },
  );
});

describe("monthlyWaiting", () => {
  const slice = (extra: Partial<Report>) =>
    ({
      id: String(Math.random()),
      scanner: "flash",
      date: "2026-11-05",
      time: "08:00",
      measurements: [{ ...m(1), metric: "slice" }],
      ...extra,
    }) as unknown as Report;
  it("lists tests found only in Monthly reports still in Review", () => {
    expect(
      monthlyWaiting(
        [slice({ type: "Other", needsReview: true, suggested: "Monthly" })],
        "flash",
        "2026-11",
      ),
    ).toEqual(["Slice thickness"]);
  });
  it("ignores tests already filed", () => {
    expect(
      monthlyWaiting(
        [
          slice({ type: "Monthly" }),
          slice({ type: "Other", needsReview: true, suggested: "Monthly" }),
        ],
        "flash",
        "2026-11",
      ),
    ).toEqual([]);
  });
});

it("uses inclusive range boundaries and only flags sustained within-limit movement", async () => {
  const { driftWatch } = await import("./qa-data");
  const rows = [5, 6, 7, 8].map((v, i) => rep("2026-11-0" + (i + 1), v));
  const cohort = trendCohorts(rows, "physical-a", "flash", "noise")[0]!;
  expect(trendRange(cohort, 3)).toHaveLength(3);
  expect(trendRange(cohort, { start: "2026-11-02", end: "2026-11-03" })).toHaveLength(2);
  expect(driftWatch(cohort, cohort.points)).toMatchObject({
    direction: "rising",
    values: [5, 6, 7, 8],
  });
  expect(driftWatch(cohort, cohort.points.slice(1))).toBeUndefined();
  const outside = cohort.points.map((p, i) => (i === 3 ? { ...p, m: m(11) } : p));
  expect(driftWatch(cohort, outside)).toBeUndefined();
  expect(rows.every((r) => r.printedStatus === "NOT OK")).toBe(true);
});
it("counts distinct flagged reports per physical scanner and respects daily schedules", async () => {
  const { yearSummary } = await import("./qa-management");
  const section = { label: "Noise", status: "NOT OK" as const, page: 1 };
  const rows = [1, 2, 3].map((i) =>
    rep("2026-11-0" + i, 5, { printedSections: [section, section] }),
  );
  rows.push(
    rep("2026-11-04", 5, {
      identity: { ...rows[0]!.identity!, unitId: "other" },
      printedSections: [section],
    }),
  );
  const unit = {
    id: "physical-a",
    name: "Test",
    archiveRoot: "Unit-original",
    model: "flash" as const,
    dailyPlan: { mode: "every" as const, excluded: ["2026-11-02"] },
  };
  const result = yearSummary(rows, unit, "2026", "2026-11-04", "every");
  expect(result.months).toHaveLength(11);
  expect(result.months.at(-1)).toMatchObject({ received: 2, missing: ["2026-11-04"] });
  expect(result.issues).toEqual([
    { label: "Daily · Noise · NOT OK", count: 3, latest: "2026-11-03" },
  ]);
});

it.each([
  [-1, 4, 6, 8],
  [11, 6, 4, 2],
])("rejects a Daily drift alert when the first sample %i is outside limits", (...values) => {
  const rows = values.map((v, i) => rep("2026-11-0" + (i + 1), v));
  expect(trendWarnings(rows, "flash")).toEqual([]);
});

it("uses the four latest Daily readings after an old exception and skips later non-Daily results", () => {
  const rows = [-1, 5, 6, 7, 8, 14].map((v, i) =>
    rep("2026-11-0" + (i + 1), v, { type: i === 5 ? "Monthly" : "Daily" }),
  );
  expect(trendWarnings(rows, "flash")).toMatchObject([{ direction: "rising", reportCount: 4 }]);
});

it("distinguishes multiple values at the latest timestamp from identical copies", () => {
  for (const value of [4, 9]) {
    const rows = [
      rep("2026-11-01", 4),
      rep("2026-11-01", value, { id: "second", time: "07:00:00" }),
    ];
    const details = trendDetails(trendCohorts(rows, "physical-a", "flash")[0], 7);
    expect(details.conflictingLatest).toBe(value !== 4);
    expect(details.chartPoints.map((p) => p.value)).toEqual([4, value]);
    expect(details.printedLimits).toBe(true);
  }
});

it("does not describe historic readings of unknown provenance as printed limits", () => {
  const reading = m(15);
  delete reading.limitSource;
  const rows = [rep("2026-11-01", 15, { measurements: [reading] })];
  const details = trendDetails(trendCohorts(rows, "physical-a", "flash")[0], 7);
  expect(details.printedLimits).toBe(false);
  expect(details.out).toHaveLength(1);
  expect(details.watch).toBeUndefined();
});
