import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { placedPdf } from "@/test/synthetic-pdf";
import { discardPreparedPdf, prepareQaPdf } from "./qa-pdf";
import { headerIdentityEvidence } from "./qa-identity";
import { triage } from "./qa-triage";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { pauseImports, resumeImports } from "./qa-import-gate";

vi.mock("@/lib/qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
beforeEach(() => resumeImports(normalizeConfig({ ...DEFAULT, sources: [] })));
afterEach(() => {
  pauseImports();
  localStorage.clear();
});

const at = (x: number, y: number, text: string) => ({ x, y, text });
async function read(pages: Parameters<typeof placedPdf>[0]) {
  const bytes = placedPdf(pages),
    file = new File([bytes], "synthetic.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
  const failed = vi.fn();
  const prepared = await prepareQaPdf(file, {
    classifyReport: (report) => report,
    addReport: (report) => report,
    addFailedImport: failed,
  });
  discardPreparedPdf(prepared);
  return prepared.report;
}

// syngo VA40: the scanner line is at the top of every page after the cover, and the table
// wraps "Product Name" and "SOMATOM X.cite" over two lines.
const band = (serial: string) =>
  at(
    150,
    750,
    `Example Imaging Center | SOMATOM X.cite | Serial Number: ${serial} | Customer ID: 7`,
  );
const footer = (page: number) => [
  at(60, 40, "© Siemens Healthcare GmbH, 2026 | 07/01/2026 6:00:00 AM"),
  at(480, 40, `Page ${page} of 3`),
];
const exciteReport = (serial: string, result: string) => [
  [at(60, 600, "Quality Report"), at(60, 570, "Daily QA"), at(400, 60, "Example Imaging Center")],
  [
    band(serial),
    at(60, 700, "Daily QA"),
    at(60, 660, "Demographical Data"),
    at(60, 640, "Customer"),
    at(220, 640, "System"),
    at(400, 640, "Service"),
    at(60, 620, "Customer"),
    at(140, 620, "Example"),
    at(220, 620, "Product"),
    at(300, 620, "SOMATOM"),
    at(60, 608, "Name"),
    at(140, 608, "Imaging Center"),
    at(220, 608, "Name"),
    at(300, 608, "X.cite"),
    at(220, 590, "Serial"),
    at(300, 590, serial),
    at(220, 578, "Number"),
    at(60, 400, "Summary"),
    at(60, 380, "Function"),
    at(250, 380, "Start Time"),
    at(420, 380, "Result"),
    at(60, 360, "Phantom Position Check"),
    at(250, 360, "07/01/2026 6:00:00 AM"),
    at(420, 360, result),
    ...footer(2),
  ],
  [
    band(serial),
    at(60, 700, "1 Phantom Position Check"),
    at(60, 680, "Result"),
    at(60, 660, "Mode"),
    at(60, 640, "Voltage"),
    at(60, 620, "Comment"),
    ...footer(3),
  ],
];
it("reads an X.cite report whose scanner line is at the top of the page", async () => {
  const report = await read(exciteReport("EXAMPLE-1", "Aborted"));
  expect(report).toMatchObject({ scanner: "xcite", date: "2026-07-01", printedStatus: "Aborted" });
  expect([...new Set(report.identity?.printed.map((e) => `${e.kind} ${e.value}`))]).toEqual([
    "serial EXAMPLE-1",
  ]);
  expect(report.identity?.evidenceIncomplete).toBeUndefined();
  expect(triage(report)).toMatchObject({ type: "Daily", needsReview: true });
});
it("keeps the serial number of a long X.cite report that repeats it on every page", async () => {
  const [cover, summary, detail] = exciteReport("EXAMPLE-1", "OK");
  const report = await read([cover!, summary!, ...Array.from({ length: 70 }, () => detail!)]);
  expect(report.identity?.printed).toHaveLength(64);
  expect(report.identity?.evidenceIncomplete).toBeUndefined();
});

// syngo VB: the customer table is beside the equipment table and can share its rows.
const equipment = (model: string, beside: [string, string?]) => [
  [
    at(60, 700, "Equipment"),
    at(60, 680, "Product Name"),
    at(170, 680, model),
    at(320, 680, beside[0]),
    ...(beside[1] ? [at(430, 680, beside[1])] : []),
    at(60, 664, "Software Version"),
    at(170, 664, "syngo CT VB30A"),
    at(320, 664, "City"),
    at(430, 664, "City"),
    at(60, 648, "Serial Number"),
    at(170, 648, "EXAMPLE-2"),
    at(320, 648, "District"),
    at(430, 648, "District"),
    at(60, 600, "Report Date 2026-07-01 07:05:14"),
    at(60, 560, "Quality Daily Noise"),
    at(60, 540, "Test Results NOT OK"),
  ],
];
it.each([
  ["SOMATOM Drive", "drive", ["Zip Code", "ZIP"]],
  ["SOMATOM Definition Edge", "edge", ["CENTER"]],
  ["SOMATOM Definition Flash", "flash", ["Street", "1 Example Street"]],
] as [string, string, [string, string?]][])(
  "reads %s when another table shares the Product Name row",
  async (model, scanner, beside) => {
    const report = await read(equipment(model, beside));
    expect(report).toMatchObject({ scanner, printedStatus: "NOT OK" });
    expect(report.identity?.modelEvidence).toMatchObject([{ model: scanner, value: model }]);
    expect(report.identity?.evidenceIncomplete).toBeUndefined();
  },
);
it("reads a scanner line only at the top or bottom of a page, not in its text", () => {
  const line = "Example Imaging Center | SOMATOM X.cite | Serial Number: EXAMPLE-1",
    text = (n: number) => Array.from({ length: n }, (_, i) => `Text ${i}`),
    found = (before: number, after: number) =>
      headerIdentityEvidence(
        [{ page: 1, lines: [...text(before), line, ...text(after)] }],
        "va40",
      ).printed.map((e) => e.ruleId);
  expect(found(3, 9)).toEqual(["va40.header.serial.v1"]);
  expect(found(4, 9)).toEqual([]);
  expect(found(9, 4)).toEqual([]);
  expect(found(9, 3)).toEqual(["va40.footer.serial.v1"]);
});
it("loses nothing when a long report prints the same serial number at the top and the bottom", () => {
  const line = (serial: string) =>
      `Example Imaging Center | SOMATOM X.cite | Serial Number: ${serial}`,
    text = Array.from({ length: 12 }, (_, i) => `Text ${i}`),
    pages = Array.from({ length: 65 }, (_, i) => ({ page: i + 1, lines: [line("1"), ...text] })),
    last = (serial: string) =>
      headerIdentityEvidence([...pages, { page: 66, lines: [...text, line(serial)] }], "va40");
  expect(last("1").evidenceIncomplete).toBeUndefined();
  expect(last("2").evidenceIncomplete).toBe(true);
});
it("still refuses a scanner model it does not know", async () => {
  await expect(read(equipment("SOMATOM Drive Unknown Variant", ["City", "City"]))).rejects.toThrow(
    /Scanner identity/,
  );
});

// syngo VB Constancy and Acceptance reports: "SOMATOM … | Quality IEC Constancy" at the top of every
// page, and the same title again above the equipment table on the cover.
const constancyCover = (title: string) => [
  [
    at(400, 790, "System Serial Number: EXAMPLE-1"),
    at(60, 775, "SOMATOM Definition Flash"),
    at(250, 775, "Quality IEC Constancy"),
    at(400, 760, "Customer ID: EXAMPLE-7"),
    at(200, 720, title),
    at(60, 690, "General Information"),
    at(60, 670, "Equipment"),
    at(60, 650, "Tester Name"),
    at(170, 650, "TEST"),
    at(320, 650, "Customer ID"),
    at(450, 650, "EXAMPLE-7"),
    at(60, 630, "Product Name"),
    at(170, 630, "SOMATOM Definition Flash"),
    at(60, 610, "Software Version"),
    at(170, 610, "syngo CT VB20A"),
    at(60, 590, "Serial Number"),
    at(170, 590, "EXAMPLE-1"),
    at(60, 40, "2026-08-15 06:59:21"),
    at(450, 40, "Page: 1 / 2"),
  ],
  [
    at(60, 775, "SOMATOM Definition Flash"),
    at(250, 775, "Quality IEC Constancy"),
    at(60, 700, "1. Quality IEC Constancy Noise"),
    at(60, 680, "Test: Typical body mode"),
    at(60, 660, "Test Results OK"),
    at(60, 40, "2026-08-15 06:59:21"),
    at(450, 40, "Page: 2 / 2"),
  ],
];
it("reads the scanner of a Constancy report that repeats its title above the equipment table", async () => {
  const report = await read(constancyCover("Quality IEC Constancy"));
  expect(report.scanner).toBe("flash");
  expect(report.date).toBe("2026-08-15");
  expect(report.identity?.modelEvidence).toEqual([
    expect.objectContaining({ model: "flash", ruleId: "vb.header.model.v1" }),
  ]);
});
it("still ends the scanner details at a section that is not the page title", async () => {
  await expect(read(constancyCover("Quality Daily Noise"))).rejects.toThrow(/Scanner identity/);
});
