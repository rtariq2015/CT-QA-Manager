import { expect, it } from "vitest";
import { type Measurement, type Report } from "./qa-data";
import { readingQuality } from "./qa-reading-quality";
import { distinctMeasurements } from "./qa-parser-validation";

function reading(metric: Measurement["metric"], over: Partial<Measurement> = {}): Measurement {
  return {
    metric,
    context: "120 kV · Body · Tube A · Slice 1",
    page: 2,
    value: 1,
    unit: "lp/cm",
    lower: 0,
    upper: 2,
    baseline: null,
    referenceTest: false,
    limitSource: "printed",
    tube: "A",
    slice: 1,
    ...over,
  };
}
function report(label: string, measurements: Measurement[]): Report {
  return {
    id: "synthetic",
    scanner: "flash",
    date: "2026-01-05",
    time: "12:30:00",
    fileName: "synthetic.pdf",
    sizeKb: 1,
    type: "Monthly",
    suggested: "Monthly",
    confidence: "likely",
    needsReview: false,
    pages: 4,
    printedStatus: "OK",
    printedSections: [{ label, page: 1, status: "OK" }],
    measurements,
  };
}

it.each([
  { tube: "B" as const },
  { mode: "Head" },
  { slice: 2 },
  { kv: 100 },
  { kernel: "Q40" },
  { page: 3 },
])("does not combine unrelated MTF columns %o", (change) => {
  const r = report("MTF", [reading("mtf50"), reading("mtf10", change)]);
  expect(readingQuality(r)).toMatchObject({ state: "partial", matched: 0 });
});
it("retains distinct acquisition fields even when saved display labels and values are identical", () => {
  const first = reading("noise");
  const distinct = [
    first,
    reading("noise", { tube: "B" }),
    reading("noise", { slice: 2 }),
    reading("noise", { kv: 80 }),
    reading("noise", { kernel: "Q40" }),
    reading("noise", { mode: "Head" }),
    reading("noise", { referenceTest: true }),
  ];
  expect(distinctMeasurements([...distinct, { ...first }])).toEqual(distinct);
});
it("matches a complete MTF row for each tube", () => {
  const r = report(
    "MTF",
    (["A", "B"] as const).flatMap((tube) => [
      reading("mtf50", { tube }),
      reading("mtf10", { tube }),
    ]),
  );
  expect(readingQuality(r)).toMatchObject({ state: "verified", matched: 1 });
});
it.each([
  ["Sag./Cor. Lightm.", "sagcor", "Sagittal", "Coronal"],
  [
    "Sagittal/Coronal Lightmarker",
    "sagcor",
    "120 kV · Body · Tube A · Sagittal · Aa",
    "120 kV · Body · Tube A · Coronal · Aa",
  ],
  ["Table Positioning", "table", "Position 1 · Continuous", "Position 1 · Stepwise"],
] as const)("requires both members of %s", (label, metric, a, b) => {
  const r = report(label, [reading(metric, { unit: "mm", context: a })]);
  expect(readingQuality(r).state).toBe("partial");
  r.measurements.push(reading(metric, { unit: "mm", context: b }));
  expect(readingQuality(r).state).toBe("verified");
});
it("does not verify just one of the four extracted homogeneity columns", () => {
  const r = report(
    "Homogeneity",
    [3, 6, 9, 12].map((position) =>
      reading("homogeneity", { unit: "HU", context: "Slice 1 · " + position + " o'clock · Q30" }),
    ),
  );
  expect(readingQuality(r).state).toBe("verified");
  r.measurements.pop();
  expect(readingQuality(r).state).toBe("partial");
});
it("keeps failures visible on unmatched and repeated rows", () => {
  const r = report("Noise", [reading("noise", { unit: "HU" })]);
  r.printedStatus = "NOT OK";
  r.printedSections!.push(
    { label: "Noise", page: 3, status: "NOT OK" },
    { label: "Unmatched summary row", page: 4, status: "Aborted" },
  );
  const check = readingQuality(r);
  expect(check.issues.join("\n")).toMatch(/Noise · p. 3 .*NOT OK/);
  expect(check.issues.join("\n")).toMatch(/Unmatched summary row · p. 4 .*Aborted/);
  expect(check.adverse).toBe(true);
});
it("does not count a row as in range if its only linked water reading is outside limits", () => {
  const r = report("Contrast", [
    reading("contrast", { unit: "1/HUcm" }),
    reading("water", { unit: "HU", value: 3 }),
  ]);
  expect(readingQuality(r)).toMatchObject({ state: "discrepancy", matched: 0 });
});
it("assigns water to the correct homogeneity and contrast rows by acquisition", () => {
  const r = report("Homogeneity / Water", [
    ...[3, 6, 9, 12].map((position) =>
      reading("homogeneity", { unit: "HU", context: "Slice 1 · " + position + " o'clock" }),
    ),
    reading("contrast", { page: 3, unit: "1/HUcm", context: "Slice 1" }),
    reading("water", { page: 3, unit: "HU", context: "Slice 1" }),
    reading("air", { page: 3, unit: "HU", context: "Slice 1" }),
  ]);
  r.printedSections!.push({ label: "Contrast", page: 1, status: "OK" });
  expect(readingQuality(r)).toMatchObject({ state: "partial", matched: 1 });
  r.measurements.push(reading("water", { unit: "HU", context: "Slice 1" }));
  expect(readingQuality(r)).toMatchObject({ state: "verified", matched: 2 });
  r.measurements.find((m) => m.metric === "air")!.tube = "B";
  expect(readingQuality(r)).toMatchObject({ state: "partial", matched: 1 });
});
it("avoids a numerical discrepancy verdict when the unit is unsupported", () => {
  const r = report("Noise", [reading("noise", { unit: "mm", value: 3 })]);
  expect(readingQuality(r)).toMatchObject({ state: "partial", matched: 0 });
});
it("cross-checks an identical repeated VB centre only when the original row is complete", () => {
  const context = "Slice 1";
  const fields = { unit: "HU", kv: 100, mode: "Body", kernel: "B30", baseline: 0.1 };
  const center = reading("water", { ...fields, context });
  const r = report("Homogeneity / Water", [
    { ...center, page: 4 },
    center,
    ...[3, 6, 9, 12].map((position) =>
      reading("homogeneity", { ...fields, context: context + " · " + position + " o'clock" }),
    ),
  ]);
  expect(readingQuality(r).state).toBe("verified");
  r.printedSections!.push({ label: "Contrast", page: 1, status: "OK" });
  r.measurements.push(
    ...(["water", "air", "contrast"] as const).map((metric) =>
      reading(metric, {
        unit: metric === "contrast" ? "1/HUcm" : "HU",
        page: 3,
        mode: "Head",
        context,
      }),
    ),
  );
  expect(readingQuality(r).state).toBe("verified");
  for (const change of [
    { lower: -1 },
    { baseline: 0.2 },
    { value: 0.7 },
    { mode: "Head" },
    { kernel: "B40" },
    { referenceTest: true },
    { tube: "B" as const },
  ]) {
    r.measurements[0] = { ...center, page: 4, ...change };
    expect(readingQuality(r).state).toBe("partial");
  }
  r.measurements[0] = { ...center, page: 4, value: 5 };
  expect(readingQuality(r).state).toBe("discrepancy");
  r.measurements.splice(1, 1);
  r.measurements[0] = { ...center, page: 4 };
  expect(readingQuality(r).state).toBe("partial");
});
