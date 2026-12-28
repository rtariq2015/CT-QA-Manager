import { expect, it, vi } from "vitest";
import { parseBackup } from "./qa-backup";
import { buildExportFiles, writeExportDirectory, type ExportDirectory } from "./qa-library";
import { newUnit } from "./qa-identity";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import type { Report } from "./qa-data";

it.each([
  '"filings":{"r1":"Monthly","r1":"Daily"}',
  '"filings":{"r1":"Monthly","r\\u0031":"Daily"}',
  '"filings":{"r1":"Monthly"},"filings":{}',
  '"filings":{},"settings":{"sources":[],"sources":[]},"settings":null',
])("refuses ambiguous backup fields before any restoration (%s)", (body) => {
  expect(() => parseBackup('{"kind":"ctqa-backup","version":2,' + body + "}")).toThrow(
    /duplicate/i,
  );
});
it("keeps literal punctuation and escaped quotes inside report IDs", () => {
  const filings = { 'a"}: { \\\\ "other": ': "Other" };
  expect(parseBackup(JSON.stringify({ kind: "ctqa-backup", version: 1, filings })).filings).toEqual(
    filings,
  );
});

it("uses the current operator assignment in the path, inventory, CSV and summary", async () => {
  const before = newUnit("First", "flash"),
    after = newUnit("Second", "flash");
  const report: Report = {
    id: "synthetic",
    fileName: "fixture.pdf",
    date: "2026-01-02",
    time: "01:23",
    type: "Daily",
    scanner: "flash",
    confidence: "certain",
    measurements: [],
    pages: 1,
    sizeKb: 1,
    suggested: "Daily",
    needsReview: false,
    identity: {
      state: "assigned",
      unitId: before.id,
      archiveRoot: before.archiveRoot,
      printed: [],
    },
  };
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    identifierMappings: [],
    units: [before, after],
    sources: [],
    assignments: { synthetic: { model: "flash", unitId: after.id, basis: "operator" } },
  });
  const result = await buildExportFiles([report], "Fixture", config);
  expect(result.inventory[0]?.unitId).toEqual(after.id);
  expect(result.inventory[0]?.path.startsWith(after.archiveRoot + "/")).toBe(true);
  for (const name of ["Report list.csv", "Report Summary.html"]) {
    const text = new TextDecoder().decode(result.files[name]);
    expect(text).toContain(after.id);
    expect(text).not.toContain(before.id);
  }
  expect(report.identity?.unitId).toBe(before.id);
});

it.each([[0], [1, 4]])(
  "detects a short or changed write before publishing the inventory (%j)",
  async (...actual) => {
    const file = vi.fn(async () => ({
      getFile: async () => ({
        size: actual.length,
        arrayBuffer: async () => new Uint8Array(actual).buffer,
      }),
      createWritable: async () => ({ write: async () => {}, close: async () => {} }),
    }));
    const directory: ExportDirectory = {
      async getDirectoryHandle(_name, options) {
        if (!options?.create) throw new DOMException("Missing", "NotFoundError");
        return directory;
      },
      getFileHandle: file,
    };
    await expect(
      writeExportDirectory(directory, {
        "Export inventory.json": new Uint8Array([3]),
        "example.pdf": new Uint8Array([1, 2]),
      }),
    ).rejects.toThrow(/partial/);
    expect(file).toHaveBeenCalledExactlyOnceWith("example.pdf", { create: true });
  },
);

it("counts a printed section failure even when the overall field says OK", async () => {
  const report: Report = {
    id: "mixed",
    fileName: "fixture.pdf",
    date: "2026-02-10",
    time: "09:25",
    type: "Monthly",
    suggested: "Monthly",
    scanner: "drive",
    confidence: "certain",
    needsReview: false,
    pages: 2,
    sizeKb: 1,
    measurements: [],
    printedStatus: "OK",
    printedSections: [{ label: "Table Positioning", page: 2, status: "NOT OK" }],
  };
  const { files } = await buildExportFiles([report], "Test");
  const html = new TextDecoder().decode(files["Report Summary.html"]);
  const csv = new TextDecoder().decode(files["Report list.csv"]);
  expect(html).toContain("1 with printed NOT OK");
  expect(html).toContain("<td>NOT OK</td><td>OK</td>");
  expect(csv.split("\r\n")[0]).toContain("StrongestPrintedStatus");
  expect(csv).toMatch(/"?NOT OK"?$/);
  expect(report.printedStatus).toBe("OK");
});
