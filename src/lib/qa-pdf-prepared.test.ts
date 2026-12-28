import { readingQuality } from "./qa-reading-quality";
import { describe, afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { syntheticPdf } from "@/test/synthetic-pdf";
import {
  canonicalDecisionConfig,
  recoverArchivedReport,
  prepareQaPdf,
  inspectPreparedPdf,
  commitPreparedPdf,
  discardPreparedPdf,
  preparedDecisionReport,
} from "./qa-pdf";
import { assignment, newSource, newUnit, rememberPrintedIdentifier } from "./qa-identity";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { pauseImports, resumeImports, waitForImports } from "./qa-import-gate";
import { needsParserRefresh, refreshParsedReport } from "./qa-parser-upgrade";
import { triage } from "./qa-triage";
vi.mock("./qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
afterEach(() => {
  pauseImports();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function pdf(serial = "001-A", time = "6:17:02") {
  const bytes = syntheticPdf([
    "Product Name SOMATOM X.cite",
    `Serial Number: ${serial}`,
    "Summary",
    `Noise (IEC Constancy) 08/01/2025 ${time} AM NOT OK`,
    "Homogeneity (IEC Constancy) 08/01/2025 6:16:19 AM OK",
    "2 Noise (IEC Constancy)",
    "2.1.1 Body",
    "Voltage 100 kV",
    "Kernel Br40d",
    "Result",
    "Slice Results for System A [HU] Status",
    "Tolerance: 6.83 ... 9.25",
    "6 10.21 Out Tol.",
  ]);
  const file = new File([bytes], "same.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
  return { file, bytes };
}
const actions = () => ({
  classifyReport: triage,
  addReport: vi.fn(triage),
  addFailedImport: vi.fn(),
});
it("real local PDF.js preparation releases lease, preserves exact bytes/digest and printed exception; report-only decisions do not learn", async () => {
  const unit = newUnit("Old Xcite", "xcite"),
    config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 3,
      units: [unit],
      sources: [],
      identifierMappings: [],
      assignments: {},
    }),
    a = actions(),
    f = pdf();
  resumeImports(config);
  const prepared = await prepareQaPdf(f.file, a);
  await waitForImports(100);
  expect(a.addReport).not.toHaveBeenCalled();
  expect(prepared.report.printedStatus).toBe("NOT OK");
  expect(prepared.digest).toBe(createHash("sha256").update(f.bytes).digest("hex"));
  expect(prepared.report.identity?.printed[0]).toMatchObject({
    value: "001-A",
    page: 1,
    model: "xcite",
  });
  expect((await inspectPreparedPdf(prepared)).requiresConfirmation).toBe(true);
  const decision = preparedDecisionReport(prepared, config, unit.id),
    next = assignment(config, decision, unit.id);
  expect(next.identifierMappings).toEqual([]);
  resumeImports(next);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:synthetic"),
    revokeObjectURL: vi.fn(),
  });
  const result = await commitPreparedPdf(prepared, a, unit.id);
  expect(result.report.id).toBe(decision.id);
  expect(result.report.printedStatus).toBe("NOT OK");
  expect(result.report.needsReview).toBe(true);
  expect(result.report.measurements.length).toBeGreaterThan(0);
  expect(result.report.measurements[0]).toMatchObject({
    value: 10.21,
    lower: 6.83,
    upper: 9.25,
    kv: 100,
  });
  const other = await prepareQaPdf(pdf("001-A", "6:18:02").file, a);
  expect((await inspectPreparedPdf(other)).requiresConfirmation).toBe(true);
  discardPreparedPdf(prepared);
  discardPreparedPdf(other);
});
it("strict explicit remember maps next PDF uniquely; mutable display evidence and stale source cannot authorize commit", async () => {
  const unit = newUnit("Same", "xcite"),
    otherUnit = newUnit("Same", "xcite"),
    source = newSource(unit, "/synthetic/a");
  const config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 3,
      units: [unit, otherUnit],
      sources: [source],
      identifierMappings: [],
      assignments: {},
    }),
    a = actions();
  resumeImports(config);
  const f = pdf("00-NEW"),
    prepared = await prepareQaPdf(f.file, a),
    report = preparedDecisionReport(prepared, config, unit.id);
  let next = rememberPrintedIdentifier(
    config,
    report,
    unit.id,
    report.identity!.printed[0]!,
    "2026-12-16T00:00:00.000Z",
    [],
  );
  next = assignment(next, report, unit.id);
  resumeImports(next);
  expect(next.identifierMappings[0]?.provenance).toMatchObject({
    kind: "printed-confirmed",
    contentDigest: prepared.digest,
    page: 1,
  });
  const second = await prepareQaPdf(pdf("00-NEW", "6:19:02").file, a);
  expect((await inspectPreparedPdf(second)).resolution.unitId).toBe(unit.id);
  expect((await inspectPreparedPdf(second)).requiresConfirmation).toBe(false);
  const binding = { unitId: unit.id, sourceId: source.id!, bindingRevision: 1 };
  const bound = await prepareQaPdf(f.file, a, undefined, binding);
  bound.report.scanner = "drive";
  bound.report.identity!.printed[0]!.value = "forged";
  expect(preparedDecisionReport(bound, next, unit.id).scanner).toBe("xcite");
  resumeImports({ ...next, sources: [{ ...source, bindingRevision: 2 }] });
  await expect(commitPreparedPdf(bound, a, unit.id)).rejects.toThrow(/binding changed/);
  expect(a.addReport).not.toHaveBeenCalled();
  discardPreparedPdf(bound);
  discardPreparedPdf(prepared);
  discardPreparedPdf(second);
});
it("reconciles unchanged unassigned native catalog before assignment, retaining ID, printed data and archive bytes", async () => {
  const fs = await import("node:fs"),
    path = await import("node:path"),
    os = await import("node:os");
  const { createCatalog } = createRequire(import.meta.url)("../../electron/catalog.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqaE2-catalog-"));
  const unit = newUnit("Xcite", "xcite");
  let config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [unit],
    sources: [],
    identifierMappings: [],
    assignments: {},
  });
  resumeImports(config);
  const input = pdf("CAT-00"),
    a = actions(),
    initial = await prepareQaPdf(input.file, a);
  const raw = { ...initial.report, id: "r42", contentDigest: initial.digest },
    archive = path.join(root, "old.pdf");
  fs.writeFileSync(archive, input.bytes);
  const catalog = createCatalog(() => root);
  catalog.save({ reportId: raw.id, report: raw, target: archive, bytes: input.bytes });
  const metadata = path.join(
      root,
      ".catalog",
      createHash("sha256").update("r42").digest("hex") + ".json",
    ),
    before = fs.readFileSync(metadata);
  const saveCopy = vi.fn();
  Object.assign(window, {
    ctqaDesktop: {
      listCatalog: async () => catalog.reports("ctqa://app/"),
      resolveImport: async (r: typeof raw, source?: string) =>
        catalog.importCandidate(r, config.assignments, "ctqa://app/", source),
      saveCopy,
    },
  });
  try {
    expect((await inspectPreparedPdf(initial)).requiresConfirmation).toBe(true);
    const decided = preparedDecisionReport(initial, config, unit.id);
    expect(decided.id).toBe("r42");
    config = assignment(config, decided, unit.id);
    resumeImports(config);
    localStorage.setItem("qa-filings", '{"r42":"Monthly"}');
    const result = await commitPreparedPdf(initial, a, unit.id);
    expect(result.report.id).toBe("r42");
    expect(result.report.printedStatus).toBe("NOT OK");
    expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Monthly"}');
    expect(saveCopy).not.toHaveBeenCalled();
    expect(fs.readFileSync(archive)).toEqual(Buffer.from(input.bytes));
    expect(fs.readFileSync(metadata)).toEqual(before);
  } finally {
    discardPreparedPdf(initial);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("uses the verified original assignment for a renamed report-only copy", async () => {
  const unit = newUnit("Xcite", "xcite");
  let config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [unit],
    sources: [],
    identifierMappings: [],
    assignments: {},
  });
  resumeImports(config);
  const input = pdf("CAT-01"),
    a = actions(),
    initial = await prepareQaPdf(input.file, a);
  const original = preparedDecisionReport(initial, config, unit.id);
  config = assignment(config, original, unit.id);
  resumeImports(config);
  const file = new File([input.bytes], "renamed.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => input.bytes.slice().buffer });
  const copy = await prepareQaPdf(file, a);
  const proposed = preparedDecisionReport(copy, config, unit.id);
  expect(proposed.id).not.toBe(original.id);
  Object.assign(window, {
    ctqaDesktop: {
      listCatalog: async () => [original],
      resolveImport: async () => ({ report: original }),
    },
  });
  const resolved = await canonicalDecisionConfig(
    copy,
    assignment(config, proposed, unit.id),
    unit.id,
  );
  config = resolved.config;
  resolved.retain?.();
  expect(Object.keys(config.assignments)).toEqual([original.id]);
  resumeImports(config);
  expect((await commitPreparedPdf(copy, a, unit.id)).report.id).toBe(original.id);
  discardPreparedPdf(initial);
  discardPreparedPdf(copy);
});

it("keeps failed native catalog saves out of the report list", async () => {
  const unit = newUnit("Xcite", "xcite");
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [unit],
    sources: [],
    identifierMappings: [],
    assignments: {},
  });
  resumeImports(config);
  const input = pdf("CAT-02"),
    a = actions(),
    prepared = await prepareQaPdf(input.file, a);
  const decision = preparedDecisionReport(prepared, config, unit.id);
  resumeImports(assignment(config, decision, unit.id));
  Object.assign(window, {
    ctqaDesktop: {
      listCatalog: async () => [],
      saveCopy: async () => ({ ok: true, catalogError: "catalog failed" }),
    },
  });
  await expect(commitPreparedPdf(prepared, a, unit.id)).rejects.toThrow("catalog failed");
  expect(a.addReport).not.toHaveBeenCalled();
  discardPreparedPdf(prepared);
});

it("suppresses only repeated empty bytes and reads a newly populated PDF at the same source", async () => {
  const u = newUnit("Synthetic", "xcite");
  const source = newSource(u, "/synthetic");
  const binding = { unitId: u.id, sourceId: source.id!, bindingRevision: 1 };
  resumeImports(
    normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [u],
      sources: [source],
      assignments: {},
    }),
  );
  Object.assign(window, { ctqaDesktop: { listCatalog: async () => [] } });
  const a = actions();
  const empty = new File([], "same.pdf");
  Object.defineProperty(empty, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
  await expect(prepareQaPdf(empty, a, "same", binding)).rejects.toThrow("The file is empty");
  await expect(prepareQaPdf(empty, a, "same", binding)).rejects.toThrow(
    "Previously reported empty PDF",
  );
  const changed = await prepareQaPdf(pdf().file, a, "same", binding);
  expect(changed.report.scanner).toBe("xcite");
  discardPreparedPdf(changed);
});

describe("X.cite layout variations through PDF.js", () => {
  async function read(lines: string[]) {
    resumeImports(normalizeConfig(DEFAULT));
    const bytes = syntheticPdf([
      "Product Name SOMATOM X.cite",
      "Serial Number: SYNTHETIC-01",
      "IEC Constancy",
      "Summary",
      "Calibration 02/01/2025 7:00:00 AM OK",
      ...lines,
    ]);
    const file = new File([bytes], "layout.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
    const prepared = await prepareQaPdf(file, actions());
    discardPreparedPdf(prepared);
    return prepared.report;
  }

  it("retains the failure when the IEC suffix wraps", async () => {
    const report = await read(["MTF (IEC", "Constancy) 02/01/2025 7:05:00 AM Not OK"]);
    expect(report.printedStatus).toBe("NOT OK");
    expect(report.printedSections).toContainEqual({ label: "MTF", page: 1, status: "NOT OK" });
  });

  it("keeps a directional marker distinct from the plain light marker", async () => {
    const report = await read([
      "Sagittal/Coronal",
      "Lightmarker (IEC Constancy) 02/01/2025 7:05:00 AM OK",
    ]);
    expect(report.printedSections?.at(-1)?.label).toBe("Sagittal/Coronal Lightmarker");
  });

  it("keeps a wrapped reference separate from routine results", async () => {
    const report = await read(["Reference", "MTF (IEC Constancy) 02/01/2025 7:05:00 AM OK"]);
    expect(report.printedSections?.at(-1)?.label).toBe("Reference MTF");
  });

  it.each(["Not OK", "Aborted", "OK"])(
    "flags an unreadable label followed by %s without inventing a test",
    async (status) => {
      const report = await read([`??? (IEC Constancy) 02/01/2025 7:05:00 AM ${status}`]);
      expect(report.extractionIncomplete).toBe(true);
      expect(triage(report).needsReview).toBe(true);
      if (status === "OK") expect(report.printedSections).toHaveLength(1);
      else expect(report.printedStatus).toBe(status === "Aborted" ? "Aborted" : "NOT OK");
    },
  );

  it("rechecks a saved layout once, retaining the original filing and earlier alerts", async () => {
    const fresh = await read([
      "Sagittal/Coronal",
      "Lightmarker (IEC Constancy) 02/01/2025 7:05:00 AM OK",
    ]);
    const saved = {
      ...fresh,
      type: "Monthly" as const,
      originalUrl: "ctqa://app/saved-report/layout.pdf",
      extractionNotes: ["Checked X.cite marker and positioning labels."],
      printedStatus: "NOT OK" as const,
      printedSections: [
        { label: "Lightmarker", page: 1, status: "OK" as const },
        { label: "Slice", page: 1, status: "NOT OK" as const },
      ],
    };
    expect(needsParserRefresh(saved, true)).toBe(true);
    const updated = refreshParsedReport(saved, fresh);
    expect(needsParserRefresh(updated, true)).toBe(false);
    expect(updated).toMatchObject({ type: "Monthly", printedStatus: "NOT OK" });
    expect(updated.printedSections?.map((s) => s.label)).toEqual([
      "Calibration",
      "Sagittal/Coronal Lightmarker",
      "Slice",
    ]);
  });

  it("preserves table movement values and limits printed with three dots", async () => {
    const report = await read([
      "Table Positioning (IEC Constancy) 02/01/2025 7:05:00 AM OK",
      "1 Table Positioning (IEC Constancy)",
      "Position Continuous Move [mm] Stepwise Move [mm]",
      "Position 1 -0.5 -1 ... 1 0.2 -2 ... 2",
    ]);
    expect(report.measurements.map((m) => [m.value, m.lower, m.upper])).toEqual([
      [-0.5, -1, 1],
      [0.2, -2, 2],
    ]);
  });
});

describe.each([
  ["Definition Flash", "flash"],
  ["Definition Edge", "edge"],
  ["Drive", "drive"],
] as const)("SOMATOM %s VB layouts through PDF.js", (product, scanner) => {
  async function read(lines: string[]) {
    resumeImports(normalizeConfig(DEFAULT));
    const bytes = syntheticPdf([
      "Product Name SOMATOM " + product,
      "Software Version syngo CT VB30A_SP10",
      "2026-07-02 01:00:00",
      "Table of Contents",
      ...lines,
    ]);
    const file = new File([bytes], "unrelated.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
    const prepared = await prepareQaPdf(file, actions());
    discardPreparedPdf(prepared);
    expect(prepared.report.scanner).toBe(scanner);
    return prepared.report;
  }

  it("recovers a split printed failure beside a passing test", async () => {
    const r = await read([
      "1. Quality IEC Constancy Noise OK......1",
      "2. Quality IEC",
      "Constancy Homogeneity NOT",
      "OK......1",
    ]);
    expect(r.printedStatus).toBe("NOT OK");
    expect(r.printedSections).toContainEqual({ label: "Homogeneity", page: 1, status: "NOT OK" });
    expect(triage(r).needsReview).toBe(true);
  });

  it("retains the monthly test and page when labels wrap", async () => {
    const r = await read([
      "1. Quality Monthly External",
      "Lightm. OK......1",
      "2. Quality Monthly Table",
      "Position NOT OK......1",
    ]);
    expect(r.printedSections).toEqual([
      { label: "External Lightm.", page: 1, status: "OK" },
      { label: "Table Position", page: 1, status: "NOT OK" },
    ]);
  });

  it("keeps a split detail failure even with an OK summary", async () => {
    const r = await read([
      "1. Quality Daily Noise OK......1",
      "Quality Daily Noise",
      "Test Results NOT",
      "OK",
    ]);
    expect(r.printedStatus).toBe("NOT OK");
    expect(triage(r).needsReview).toBe(true);
  });

  it("reads split system headings without losing tube identity", async () => {
    const dual = scanner !== "edge";
    const r = await read([
      "1. Quality Daily Noise OK......1",
      "Quality Daily Noise",
      "Test: Body",
      "Voltage 120 kV",
      "Kernel Br40",
      "Results for",
      "System A",
      ...(dual ? ["System B"] : []),
      dual ? "Slice 1 3 HU 5 HU 2 ... 4 HU 3 ... 6 HU" : "Slice 1 3 HU 2 ... 4 HU",
    ]);
    expect(r.measurements).toMatchObject([
      { metric: "noise", tube: "A", value: 3, lower: 2, upper: 4, kv: 120, kernel: "Br40" },
      ...(dual
        ? [{ metric: "noise", tube: "B", value: 5, lower: 3, upper: 6, kv: 120, kernel: "Br40" }]
        : []),
    ]);
    expect(readingQuality(r).state).toBe("verified");
    const saved = {
      ...r,
      originalUrl: "ctqa://app/saved-report/synthetic.pdf",
      extractionNotes: [],
      extractionIncomplete: true,
    };
    expect(needsParserRefresh(saved, true)).toBe(true);
    expect(needsParserRefresh(refreshParsedReport(saved, r), true)).toBe(false);
  });
});

it("checks the saved digest before refreshing even when model, date and time match", async () => {
  resumeImports(normalizeConfig(DEFAULT));
  const original = pdf();
  const prepared = await prepareQaPdf(original.file, actions());
  const saved = { ...prepared.report, originalUrl: "blob:test", contentDigest: prepared.digest };
  discardPreparedPdf(prepared);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  fetch.mockResolvedValueOnce({
    ok: true,
    arrayBuffer: async () => pdf("002-B").bytes.slice().buffer,
  });
  await expect(recoverArchivedReport(saved)).rejects.toThrow("does not match");
  fetch.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => original.bytes.slice().buffer });
  expect((await recoverArchivedReport(saved)).updated.printedStatus).toBe("NOT OK");
});
