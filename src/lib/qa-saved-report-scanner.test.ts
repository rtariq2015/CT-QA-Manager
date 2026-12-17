import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, expect, it, vi } from "vitest";
import { syntheticPdf } from "@/test/synthetic-pdf";
import type { Report } from "./qa-data";
import { newSource, newUnit } from "./qa-identity";
import { pauseImports, resumeImports } from "./qa-import-gate";
import { placeSavedReport } from "./qa-pdf";
import { sha256Hex } from "./qa-pdf-document";
import { DEFAULT, normalizeConfig, type UnitConfig } from "./qa-settings";
import { filedReport } from "./qa-store-reports";
import type { Filings } from "./qa-store-types";

vi.mock("./qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
afterEach(() => {
  pauseImports();
  localStorage.clear();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});

/** Two X.cite scanners with a folder each, and reports an older version saved without a scanner. */
function twoExcites() {
  const units = [newUnit("Excite (New)", "xcite"), newUnit("Excite (Old)", "xcite")],
    sources = [newSource(units[0]!, "/synthetic/new"), newSource(units[1]!, "/synthetic/old")];
  let config: UnitConfig = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units,
    sources,
    assignments: {},
    identifierMappings: [],
  });
  resumeImports(config);
  let reports: Report[] = [];
  const filings: Filings = {};
  const saveCopy = vi.fn(async (..._args: unknown[]) => ({ ok: true, existed: true }));
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = { saveCopy };
  const pdf = (serial: string, day: string, model = "SOMATOM X.cite") => {
    const bytes = syntheticPdf([
      `Product Name ${model}`,
      `Serial Number: ${serial}`,
      `Report Date 2026-11-${day} 07:05:14`,
      "Summary",
      `Noise (IEC Constancy) 11/${day}/2026 7:05:14 AM NOT OK`,
      `Homogeneity (IEC Constancy) 11/${day}/2026 7:06:19 AM OK`,
      "2 Noise (IEC Constancy)",
      "2.1.1 Body",
      "Voltage 100 kV",
      "Slice 1 Head 2.48 5.00 2.50 NOT OK",
    ]);
    const file = new File([bytes], `report-${day}.pdf`);
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
    return file;
  };
  const save = (file: File, extra: Partial<Report> = {}) => {
    const report = {
      id: `older-${file.name}`,
      scanner: "xcite",
      date: "2026-11-15",
      time: "07:05:14",
      fileName: file.name,
      sizeKb: 1,
      type: "Daily",
      suggested: "Daily",
      confidence: 1,
      needsReview: false,
      measurements: [],
      pages: 1,
      printedStatus: "NOT OK",
      source: "uploaded",
      ...extra,
    } as unknown as Report;
    reports = [...reports, report];
    return report;
  };
  const place = (file: File, folder: 0 | 1, id = `older-${file.name}`) =>
    placeSavedReport(
      file,
      id,
      {
        classifyReport: (report) => filedReport(report, filings),
        addReport: (report) => {
          reports = reports.map((old) => (old.id === report.id ? report : old));
          return report;
        },
        addFailedImport: () => {
          throw new Error("A saved report is never an import issue");
        },
        reports: () => reports.map((report) => filedReport(report, filings)),
        storedReport: (id) => reports.find((report) => report.id === id),
      },
      "a".repeat(64) + ":" + "b".repeat(64),
      {
        sourceId: sources[folder]!.id!,
        unitId: units[folder]!.id,
        bindingRevision: 1,
        relativePath: file.name,
      },
    );
  return {
    units,
    filings,
    pdf,
    save,
    place,
    saveCopy,
    find: (file: File) => reports.find((report) => report.fileName === file.name)!,
    use: (next: UnitConfig) => resumeImports((config = next)),
    config: () => config,
  };
}

it("gives each saved report the scanner of its own folder and changes nothing else", async () => {
  const f = twoExcites(),
    files = [f.pdf("EXAMPLE-NEW", "01"), f.pdf("EXAMPLE-OLD", "02"), f.pdf("EXAMPLE-NEW", "03")];
  const before = files.map((file) => f.save(file));
  for (const [i, folder] of ([0, 1, 0] as const).entries())
    expect(await f.place(files[i]!, folder)).toBe(true);
  for (const [i, folder] of [0, 1, 0].entries()) {
    const { identity, contentDigest, ...rest } = f.find(files[i]!);
    expect(rest).toEqual(before[i]);
    expect(contentDigest).toBe(await sha256Hex(await files[i]!.arrayBuffer()));
    expect(identity).toMatchObject({
      state: "assigned",
      basis: "source",
      unitId: f.units[folder]!.id,
      printed: [{ kind: "serial", value: folder ? "EXAMPLE-OLD" : "EXAMPLE-NEW" }],
    });
    // The record is stored under the same report, beside the copy already in the library.
    expect(f.saveCopy.mock.calls[i]![3]).toMatchObject({
      reportId: before[i]!.id,
      report: {
        id: before[i]!.id,
        printedStatus: "NOT OK",
        identity: { unitId: identity!.unitId },
      },
    });
  }
});

it("leaves a PDF from the other scanner unassigned instead of guessing", async () => {
  const f = twoExcites(),
    own = f.pdf("EXAMPLE-NEW", "01"),
    other = f.pdf("EXAMPLE-OLD", "02"),
    misplaced = f.pdf("EXAMPLE-OLD", "03"),
    unknown = f.pdf("EXAMPLE-THIRD", "04");
  for (const file of [own, other, misplaced, unknown]) f.save(file);
  expect(await f.place(own, 0)).toBe(true);
  expect(await f.place(other, 1)).toBe(true);
  expect(await f.place(misplaced, 0)).toBe(false);
  expect(await f.place(unknown, 0)).toBe(false);
  expect(f.find(misplaced).identity).toBeUndefined();
  expect(f.find(unknown).identity).toBeUndefined();
  expect(f.saveCopy).toHaveBeenCalledTimes(2);
});

it("never touches a report of another model, a decided report or different bytes", async () => {
  const f = twoExcites(),
    flash = f.pdf("EXAMPLE-NEW", "01", "SOMATOM Definition Flash"),
    decided = f.pdf("EXAMPLE-NEW", "02"),
    changed = f.pdf("EXAMPLE-NEW", "03");
  f.save(flash);
  const report = f.save(decided);
  f.save(changed, { contentDigest: "c".repeat(64) });
  f.use({
    ...f.config(),
    assignments: { [report.id]: { unitId: f.units[1]!.id, model: "xcite", basis: "operator" } },
  });
  for (const file of [flash, decided, changed]) expect(await f.place(file, 0)).toBe(false);
  expect(await f.place(changed, 0, "not-saved")).toBe(false);
  expect(f.saveCopy).not.toHaveBeenCalled();
});

it("keeps a filing decision out of the record, so undoing it brings NOT OK back to Review", async () => {
  const f = twoExcites(),
    file = f.pdf("EXAMPLE-NEW", "01"),
    before = f.save(file, { needsReview: true });
  f.filings[before.id] = "Monthly";
  expect(await f.place(file, 0)).toBe(true);
  expect(f.saveCopy.mock.calls[0]![3]).toMatchObject({
    report: { type: "Daily", needsReview: true, printedStatus: "NOT OK" },
  });
  delete f.filings[before.id];
  expect(filedReport(f.find(file), f.filings)).toMatchObject({ type: "Daily", needsReview: true });
});
