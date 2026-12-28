import { describe, expect, it } from "vitest";
import { va40ContrastHeader } from "./qa-va40-contrast";

const lines = [
  "Contrast Scale",
  "Slice Water [HU] CT Air [HU] Status",
  "[1/HUcm]",
  "Tolerance:",
  "Tolerance: Tolerance:",
  "0.0001900 … 0.000200",
  "-5.00 … 5.00 -1,005.00 … -995.00",
  "0",
  "1 -1.14 -999.70 0.0001930 In Tol.",
];

describe("VA40 split contrast scale", () => {
  it("maps the wrapped decimal to contrast after the HU bands", () => {
    expect(va40ContrastHeader(lines, 0)).toEqual({
      invalid: false,
      bands: [
        [-5, 5],
        [-1005, -995],
        [0.00019, 0.0002],
      ],
      last: 7,
    });
  });

  it("uses the actual final digit and respects a nonzero start index", () => {
    const page = ["Header", ...lines];
    page[8] = "3";
    expect(va40ContrastHeader(page, 1)).toEqual({
      invalid: false,
      bands: [
        [-5, 5],
        [-1005, -995],
        [0.00019, 0.0002003],
      ],
      last: 8,
    });
  });

  it.each([2, 12])("accepts a repeated header before slice %i", (slice) => {
    const page = [...lines];
    page[8] = `${slice} -0.78 -999.01 0.0001940 In Tol.`;
    expect(va40ContrastHeader(page, 0)).toEqual(va40ContrastHeader(lines, 0));
  });

  it("keeps a complete upper bound without consuming the first slice", () => {
    const page = lines.filter((_, i) => i !== 7);
    page[5] = "0.0001888 ... 0.0001999";
    expect(va40ContrastHeader(page, 0)).toEqual({
      invalid: false,
      bands: [
        [-5, 5],
        [-1005, -995],
        [0.0001888, 0.0001999],
      ],
      last: 6,
    });
  });

  it.each([
    [1, "Slice CT Air [HU] Water [HU] Status"],
    [2, "[HU]"],
    [3, ""],
    [4, "Tolerance:"],
    [5, "0.000190 … 0.000200"],
    [5, "0.0002100 … 0.000200"],
    [5, "0.0001900 … 0.0002000"],
    [6, "5.00 … -5.00 -1,005.00 … -995.00"],
    [6, "-5.00 … 5.00 -995.00 … -1,005.00"],
    [6, "-1,005.00 … -995.00 -5.00 … 5.00"],
    [6, "-5.00 … 5.00 -1,05.00 … -995.00"],
    [6, "-5.00 … 5.00 -1,005.00 … -995.00 0"],
    [7, "00"],
    [7, "O"],
    [8, "0 0.00 -999.00 0.0001930 In Tol."],
    [8, "-2 0.00 -999.00 0.0001930 In Tol."],
    [8, "2.5 0.00 -999.00 0.0001930 In Tol."],
  ] as const)("rejects ambiguous header line %i (%s)", (index, text) => {
    const page = [...lines];
    page[index] = text;
    expect(va40ContrastHeader(page, 0)).toEqual({ invalid: true });
  });

  it("never borrows a digit from a slice or assumes a missing zero", () => {
    expect(
      va40ContrastHeader(
        lines.filter((_, i) => i !== 7),
        0,
      ),
    ).toEqual({ invalid: true });
    expect(va40ContrastHeader(lines.slice(0, 8), 0)).toEqual({ invalid: true });
  });

  it("leaves other layouts and section titles alone", () => {
    expect(va40ContrastHeader(["Slice Water [HU] CT Air [HU] Contrast Scale"], 0)).toBeUndefined();
    expect(va40ContrastHeader(["Contrast Scale", "Summary"], 0)).toBeUndefined();
    expect(va40ContrastHeader(["Contrast Scale", "Slice System A [mm]"], 0)).toBeUndefined();
    expect(
      va40ContrastHeader(["Contrast Scale", "Slice Water [HU] CT Air [HU] Contrast Scale"], 0),
    ).toBeUndefined();
    expect(va40ContrastHeader(lines, 1)).toBeUndefined();
  });
});

describe("VA40 water and contrast on the same tolerance line", () => {
  const combined = [
    ...lines.slice(0, 4),
    "Tolerance:",
    "Tolerance: -5.00 … 5.00 0.0001900 … 0.000200",
    "-1,005.00 … -995.00",
    "0",
    "3 -0.78 -999.01 0.0001940 In Tol.",
  ];

  it("matches the original band order despite a wrapped last digit", () => {
    expect(va40ContrastHeader(combined, 0)).toEqual(va40ContrastHeader(lines, 0));
  });

  it("retains a full precision upper limit before the next line", () => {
    const page = combined.filter((_, index) => index !== 7);
    page[5] += "4";
    expect(va40ContrastHeader(page, 0)).toEqual({
      invalid: false,
      bands: [
        [-5, 5],
        [-1005, -995],
        [0.00019, 0.0002004],
      ],
      last: 6,
    });
  });

  it.each([
    [5, "Tolerance: 0.0001900 … 0.000200 -5.00 … 5.00"],
    [5, "Tolerance: 5.00 … -5.00 0.0001900 … 0.000200"],
    [5, "Tolerance: -5.00 … 5.00 0.0002100 … 0.000200"],
    [5, "-5.00 … 5.00 0.0001900 … 0.000200"],
    [6, "-995.00 … -1,005.00"],
    [6, "-1,005.00 … -995.00 0"],
    [7, "00"],
  ] as const)("rejects a damaged combined layout at %i (%s)", (index, text) => {
    const page = [...combined];
    page[index] = text;
    expect(va40ContrastHeader(page, 0)).toEqual({ invalid: true });
  });
});
