import { expect, it } from "vitest";
import { parseSiemensPages } from "./qa-parser";
import { triage } from "./qa-triage";
const identity = { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-11 07:05:14"] };
it.each(["NOT OK", "Aborted"])("retains damaged and split %s summary evidence", (status) => {
  for (const rows of [
    [`2. Quality Daily Homogeneity ${status}`],
    ["2. Quality Daily Homogeneity", status],
  ]) {
    const r = parseSiemensPages(
      [
        identity,
        { page: 2, lines: ["Table of Contents", "1. Quality Daily Noise OK....3", ...rows] },
      ],
      "synthetic.pdf",
      1,
    );
    expect(r.printedStatus).toBe(status);
    expect(r.printedSections).toContainEqual({ label: "Homogeneity", status, page: 2 });
    expect(r.extractionIncomplete).toBe(true);
    expect(triage(r).needsReview).toBe(true);
  }
});
it("does not default VB voltage or mode", () => {
  const r = parseSiemensPages(
    [
      identity,
      {
        page: 2,
        lines: [
          "Quality Daily Noise",
          "Test Results OK",
          "Results for System A",
          "Slice 1 3 HU 2 ... 4 HU",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(r.measurements).toHaveLength(1);
  expect(r.measurements[0]!.kv).toBeUndefined();
  expect(r.measurements[0]!.mode).toBeUndefined();
  expect(r.extractionIncomplete).toBe(true);
});
it("retains VA40 readings with unknown voltage", () => {
  const r = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM X.cite",
          "08/01/2025 6:16:19 AM",
          "2 Noise (IEC Constancy)",
          "Slice Results for System A [HU] Status",
          "Tolerance: 2 … 4",
          "1 3 In Tol.",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(r.measurements).toHaveLength(1);
  expect(r.measurements[0]!.kv).toBeUndefined();
  expect(r.extractionIncomplete).toBe(true);
});

it("flags unreadable VA40 marker rows and retains detail exceptions", () => {
  const r = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM X.cite",
          "08/01/2025 6:16:19 AM",
          "2 Lightmarker (IEC Constancy)",
          "Mode Description Result [mm]",
          "Tolerance: -1 … 1",
          "Body — Not OK",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(r.printedStatus).toBe("NOT OK");
  expect(r.extractionIncomplete).toBe(true);
  expect(r.measurements).toHaveLength(0);
});
it("auto-files clean routine evidence with printed context", () => {
  const r = parseSiemensPages(
    [
      identity,
      {
        page: 2,
        lines: ["1. Quality Daily Noise OK....3", "2. Quality Daily Homogeneity OK....4"],
      },
      {
        page: 3,
        lines: [
          "Quality Daily Noise",
          "Test: Body mode",
          "Voltage 100 kV",
          "Results for System A",
          "Slice 1 3 HU 2 ... 4 HU",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(triage(r)).toMatchObject({ needsReview: false, autoFiled: true, printedStatus: "OK" });
});

it("retains conflicting detail NOT OK beside an OK summary", () => {
  const r = parseSiemensPages(
    [
      identity,
      { page: 2, lines: ["1. Quality Daily Noise OK....3"] },
      { page: 3, lines: ["Quality Daily Noise", "Test Results NOT OK"] },
    ],
    "synthetic.pdf",
    1,
  );
  expect(r.printedStatus).toBe("NOT OK");
  expect(r.printedSections?.some((s) => s.status === "OK")).toBe(true);
  expect(r.extractionIncomplete).toBe(true);
});
it("flags an unreadable VB marker without inventing limits", () => {
  const r = parseSiemensPages(
    [
      identity,
      {
        page: 2,
        lines: [
          "Quality IEC Constancy Lightmarker",
          "Test Results OK",
          "Result [mm]",
          "—",
          "Tolerance",
          "—",
        ],
      },
    ],
    "synthetic.pdf",
    1,
  );
  expect(r.extractionIncomplete).toBe(true);
  expect(r.measurements).toHaveLength(0);
});

const vbNoise = [
  "Quality Daily Noise",
  "Test Results OK",
  "Test: Body mode",
  "Voltage 100 kV",
  "Results for System A",
  "Slice 1 3 HU 2 ... 4 HU",
];
const vbSummary = ["1. Quality Daily Noise OK....3", "2. Quality Daily Homogeneity OK....4"];
const vbRead = (summary: string[], extra: string[] = []) =>
  parseSiemensPages(
    [identity, { page: 2, lines: summary }, { page: 3, lines: vbNoise }, { page: 4, lines: extra }],
    "controlled.pdf",
    1,
  );
const vaSummary = {
  page: 2,
  lines: [
    "Summary",
    "Noise (IEC Constancy) 08/01/2025 6:16:19 AM OK",
    "Homogeneity (IEC Constancy) 08/01/2025 6:16:20 AM OK",
  ],
};
const vaNoise = [
  "2 Noise (IEC Constancy)",
  "2.1.1 Body mode",
  "Voltage 80 kV",
  "Kernel Br40d",
  "Slice Results for System A [HU] Status",
  "Tolerance: 2 … 4",
  "1 3 In Tol.",
];
const vaRead = (lines: string[]) =>
  parseSiemensPages(
    [{ page: 1, lines: ["Product Name SOMATOM X.cite"] }, vaSummary, { page: 3, lines }],
    "controlled.pdf",
    1,
  );
it("holds an unfinished cross-page summary without asserting NOT OK", () => {
  const r = parseSiemensPages(
    [
      identity,
      { page: 2, lines: [vbSummary[0]!, "2. Quality Daily Homogeneity NOT"] },
      { page: 3, lines: ["OK"] },
      { page: 4, lines: vbNoise },
    ],
    "split.pdf",
    1,
  );
  expect(r.measurements).toHaveLength(1);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(true);
  expect(triage(r).needsReview).toBe(true);
});
it("keeps numbered VB detail results distinct from summary rows", () => {
  const r = parseSiemensPages(
    [
      identity,
      { page: 2, lines: vbSummary },
      { page: 3, lines: ["1. Quality Daily Noise", ...vbNoise.slice(1)] },
    ],
    "numbered.pdf",
    1,
  );
  expect(r.printedSections?.map((s) => s.label)).toEqual(["Noise", "Homogeneity"]);
  expect(r.measurements).toHaveLength(1);
  expect(r.extractionIncomplete).toBe(false);
  expect(triage(r).needsReview).toBe(false);
});
it.each(["VB", "VA40"])("does not turn %s legends into printed exceptions", (layout) => {
  const legend = "Legend: OK = passed; NOT OK = failed; Aborted = stopped";
  const r = layout === "VB" ? vbRead(vbSummary, [legend]) : vaRead([...vaNoise, legend]);
  expect(r.measurements).toHaveLength(1);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(false);
  expect(triage(r).needsReview).toBe(false);
});
it.each(["2.1.2 Head mode", "3 Noise (IEC Constancy)"])(
  "clears VA40 acquisition context at %s",
  (boundary) => {
    const r = vaRead([
      ...vaNoise,
      boundary,
      ...(boundary.startsWith("3 ") ? ["3.1.1 Head mode"] : []),
      "Slice Results for System A [HU] Status",
      "Tolerance: 2 … 4",
      "1 3.1 In Tol.",
    ]);
    expect(r.measurements).toHaveLength(2);
    expect(r.measurements[0]).toMatchObject({ value: 3, kv: 80, kernel: "Br40d" });
    expect(r.measurements[1]).toMatchObject({ value: 3.1, mode: "Head mode", kernel: "" });
    expect(r.measurements[1]).not.toHaveProperty("kv");
    expect(r.extractionIncomplete).toBe(true);
  },
);
it("keeps an unfinished VA40 marker incomplete after a later complete test", () => {
  const marker = (n: number, name: string, value: string) => [
    `${n} ${name} (IEC Constancy)`,
    `${n}.1.1 Body mode`,
    "Voltage 100 kV",
    "Mode Description Result [mm]",
    "Tolerance: -1 … 1",
    value,
  ];
  const complete = vaRead([
    ...vaNoise,
    ...marker(3, "Lightmarker", "Body 0 In Tol."),
    ...marker(4, "Topogram Positioning", "Body 0 In Tol."),
  ]);
  expect(complete.measurements).toHaveLength(3);
  expect(complete.extractionIncomplete).toBe(false);
  const damaged = vaRead([
    ...vaNoise,
    ...marker(3, "Lightmarker", "Body —"),
    ...marker(4, "Topogram Positioning", "Body 0 In Tol."),
  ]);
  expect(damaged.measurements.map((m) => m.value)).toEqual([3, 0]);
  expect(damaged.printedStatus).toBe("OK");
  expect(damaged.extractionIncomplete).toBe(true);
});
it("flags a supported VB slice without a column mapping", () => {
  const r = vbRead(vbSummary, [
    "Quality Daily Homogeneity",
    "Test: Body mode",
    "Voltage 100 kV",
    "Slice 1 — HU -4 ... 4 HU",
  ]);
  expect(r.measurements.map((m) => m.value)).toEqual([3]);
  expect(r.extractionIncomplete).toBe(true);
});
it.each([false, true])("VA40 position complete/damaged control %s", (damaged) => {
  const r = vaRead([
    ...vaNoise,
    "3 Table Position (IEC Constancy)",
    "3.1.1 Body mode",
    "Voltage 100 kV",
    "Position Continuous Move Stepwise Move",
    `Position 1 ${damaged ? "—" : "0"} -1 … 1 0 -1 … 1`,
  ]);
  expect(r.measurements.map((m) => m.value)).toEqual(damaged ? [3] : [3, 0, 0]);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(damaged);
});
it.each([false, true])("VB marker complete/damaged control %s", (damaged) => {
  const r = vbRead(vbSummary, [
    "Quality Daily Lightmarker",
    "Test Results OK",
    "Result [mm]",
    damaged ? "—" : "0",
    "Tolerance",
    "-1 ... 1",
  ]);
  expect(r.measurements.map((m) => m.value)).toEqual(damaged ? [3] : [3, 0]);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(damaged);
});
it.each([false, true])("VA40 marker complete/damaged control %s", (damaged) => {
  const r = vaRead([
    ...vaNoise,
    "3 Lightmarker (IEC Constancy)",
    "3.1.1 Body mode",
    "Voltage 100 kV",
    "Mode Description Result [mm]",
    "Tolerance: -1 … 1",
    damaged ? "Body — In Tol." : "Body 0 In Tol.",
  ]);
  expect(r.measurements.map((m) => m.value)).toEqual(damaged ? [3] : [3, 0]);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(damaged);
});
it.each(["2.1.2 Head mode", "3 Noise (IEC Constancy)"])(
  "retains separately printed VA40 parameters after %s",
  (boundary) => {
    const r = vaRead([
      ...vaNoise,
      boundary,
      ...(boundary.startsWith("3 ") ? ["3.1.1 Head mode"] : []),
      "Voltage 120 kV",
      "Kernel Hr40d",
      "Slice Results for System A [HU] Status",
      "Tolerance: 2 … 4",
      "1 3.1 In Tol.",
    ]);
    expect(r.measurements).toHaveLength(2);
    expect(r.measurements[1]).toMatchObject({
      kv: 120,
      kernel: "Hr40d",
      mode: "Head mode",
      value: 3.1,
    });
    expect(r.extractionIncomplete).toBe(false);
  },
);
it("rejects an unrecognized scanner", () => {
  expect(() =>
    parseSiemensPages(
      [{ page: 1, lines: ["Product Name SOMATOM Unknown", "2026-11-11 07:05:14"] }],
      "unknown.pdf",
      1,
    ),
  ).toThrow(/Scanner identity/);
});
it.each(["NOT OK", "Aborted"])(
  "preserves bounded VA40 detail result %s beside OK summaries",
  (status) => {
    const r = vaRead([...vaNoise, `Test Results ${status}`]);
    expect(r.printedStatus).toBe(status);
    expect(r.extractionIncomplete).toBe(true);
    expect(r.printedSections).toContainEqual({ label: "Noise", status, page: 3 });
  },
);
it.each(["mode", "table"])("persists VA40 unfinished marker across a %s boundary", (boundary) => {
  const start = [
    ...vaNoise,
    "3 Lightmarker (IEC Constancy)",
    "3.1.1 Body mode",
    "Voltage 100 kV",
    "Mode Description Result [mm]",
    "Tolerance: -1 … 1",
    "Body —",
  ];
  const next = boundary === "mode" ? ["3.1.2 Head mode", "Voltage 120 kV"] : [];
  const r = vaRead([
    ...start,
    ...next,
    "Mode Description Result [mm]",
    "Tolerance: -1 … 1",
    "Head 0 In Tol.",
  ]);
  expect(r.measurements.map((m) => m.value)).toEqual([3, 0]);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(true);
});

it.each(["Homogeneity........", "Homogeneity NOT", "Homogeneity"])(
  "holds unfinished VB summary %s without inventing failure",
  (row) => {
    const clean = vbRead(vbSummary);
    expect(clean.extractionIncomplete).toBe(false);
    const r = parseSiemensPages(
      [
        identity,
        { page: 2, lines: [vbSummary[0]!, `2. Quality Daily ${row}`] },
        { page: 3, lines: ["NOT OK 5"] },
        { page: 4, lines: vbNoise },
      ],
      "unfinished.pdf",
      1,
    );
    expect(r.measurements.map((m) => m.value)).toEqual([3]);
    expect(r.printedStatus).toBe("OK");
    expect(r.extractionIncomplete).toBe(true);
    expect(triage(r).needsReview).toBe(true);
  },
);
it.each(["NOT", "", "…"])("holds unfinished VA40 summary status %s", (suffix) => {
  const clean = vaRead(vaNoise);
  expect(clean.extractionIncomplete).toBe(false);
  const r = parseSiemensPages(
    [
      { page: 1, lines: ["Product Name SOMATOM X.cite"] },
      {
        ...vaSummary,
        lines: [...vaSummary.lines, `Lightmarker (IEC Constancy) 08/01/2025 6:17:42 AM ${suffix}`],
      },
      { page: 3, lines: ["OK"] },
      { page: 4, lines: vaNoise },
    ],
    "unfinished.pdf",
    1,
  );
  expect(r.measurements.map((m) => m.value)).toEqual([3]);
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(true);
  expect(triage(r).needsReview).toBe(true);
});
it.each(["NOT OK", "Aborted", "OK"])(
  "retains cross-page VB detail %s with exact label",
  (status) => {
    const r = parseSiemensPages(
      [
        identity,
        { page: 2, lines: vbSummary },
        { page: 3, lines: [...vbNoise, "Quality Daily Homogeneity"] },
        { page: 4, lines: [`Test Results ${status}`] },
      ],
      "detail.pdf",
      1,
    );
    expect(r.measurements.map((m) => m.value)).toEqual([3]);
    expect(r.printedStatus).toBe(status === "OK" ? "OK" : status);
    if (status !== "OK")
      expect(r.printedSections).toContainEqual({ label: "Homogeneity", status, page: 4 });
    expect(r.extractionIncomplete).toBe(status !== "OK");
    expect(triage(r).needsReview).toBe(status !== "OK");
  },
);
it.each([false, true])(
  "active VA40 marker excludes legend, retains damaged failure %s",
  (damaged) => {
    const r = vaRead([
      ...vaNoise,
      "3 Lightmarker (IEC Constancy)",
      "3.1.1 Body mode",
      "Voltage 100 kV",
      "Mode Description Result [mm]",
      "Tolerance: -1 … 1",
      "Legend: In Tol. = OK; Out Tol. = NOT OK",
      damaged ? "Body — Not OK" : "Body 0 In Tol.",
    ]);
    expect(r.measurements.map((m) => m.value)).toEqual(damaged ? [3] : [3, 0]);
    expect(r.printedStatus).toBe(damaged ? "NOT OK" : "OK");
    expect(r.extractionIncomplete).toBe(damaged);
    expect(triage(r).needsReview).toBe(damaged);
  },
);
it("flags an explicit unassociated VB result without assigning a summary label", () => {
  const r = parseSiemensPages(
    [
      identity,
      { page: 2, lines: vbSummary },
      { page: 3, lines: ["Test Results NOT OK"] },
      { page: 4, lines: vbNoise },
    ],
    "unassociated.pdf",
    1,
  );
  expect(r.printedStatus).toBe("OK");
  expect(r.extractionIncomplete).toBe(true);
  expect(triage(r).needsReview).toBe(true);
  expect(r.printedSections?.map((s) => s.label)).toEqual(["Noise", "Homogeneity"]);
});
it("holds a single-ellipsis VB summary with detached result", () => {
 const complete=vbRead([vbSummary[0]!,"2. Quality Daily Homogeneity OK…5"]); expect(complete.extractionIncomplete).toBe(false);
 const r=parseSiemensPages([identity,{page:2,lines:[vbSummary[0]!,"2. Quality Daily Homogeneity…"]},{page:3,lines:["NOT OK 5"]},{page:4,lines:vbNoise}],"ellipsis.pdf",1);
 expect(r.measurements.map(m=>m.value)).toEqual([3]); expect(r.printedStatus).toBe("OK"); expect(r.extractionIncomplete).toBe(true); expect(triage(r).needsReview).toBe(true);
});
it.each([false,true])("validates logical split VA40 summary rows, damaged %s", damaged => {
 const r=parseSiemensPages([{page:1,lines:["Product Name SOMATOM X.cite"]},{...vaSummary,lines:[...vaSummary.lines,"Lightmarker (IEC Constancy)",`08/01/2025 6:17:42 AM ${damaged?"NOT":"OK"}`]},{page:3,lines:["OK"]},{page:4,lines:vaNoise}],"split-label.pdf",1);
 expect(r.measurements.map(m=>m.value)).toEqual([3]); expect(r.printedStatus).toBe("OK"); expect(r.extractionIncomplete).toBe(damaged); expect(triage(r).needsReview).toBe(damaged);
});
