import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSiemensPages } from "./qa-parser";
import {
  identityReport,
  assignment,
  rememberPrintedIdentifier,
  effectiveIdentity,
  newUnit,
  newSource,
  identitySetupCandidate,
  type PrintedUnitEvidence,
} from "./qa-identity";
import {
  normalizeConfig,
  parseSettingsJson,
  buildSettingsJson,
  SETTINGS_KEY,
  type UnitConfig,
} from "./qa-settings";
import { fromSettingsJson } from "../../electron/unit-schema.mjs";
import { parseBackup, makeBackup } from "./qa-backup";
import { REPORT_PARSER_REVISION } from "./qa-parser-upgrade";
import { QaProvider, useQa } from "./qa-store";
import { pauseImports } from "./qa-import-gate";
const require = createRequire(import.meta.url);
const { createCatalog } = require("../../electron/catalog.cjs");
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
const time = "2026-12-15T12:00:00.000Z";
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function evidence(report: ReturnType<typeof parseSiemensPages>): PrintedUnitEvidence {
  const value = report.identity?.printed[0];
  if (!value) throw Error("Synthetic report has no bounded header observation");
  return value;
}
function config(model: "drive" | "xcite"): UnitConfig {
  const units = [
    newUnit("Same name", model, "", { location: "Same location" }),
    newUnit("Same name", model, "", { location: "Same location" }),
  ];
  return parseSettingsJson(
    buildSettingsJson(
      normalizeConfig({
        schemaVersion: 3,
        units,
        sources: [newSource(units[0]!, "/synthetic/old"), newSource(units[1]!, "/synthetic/new")],
        assignments: {},
        identifierMappings: [],
        dueDay: 10,
        days: "every",
        sync: "launch",
      }),
    ),
  );
}
function table(serial: string) {
  return parseSiemensPages(
    [
      {
        page: 1,
        lines: ["Product Name SOMATOM Drive", `Serial Number: ${serial}`, "2026-12-15 07:05:14"],
      },
      {
        page: 2,
        lines: [
          "Quality IEC Constancy Table Position",
          "Test Results NOT OK",
          "Continuous Move Stepwise Move",
          "Position 1 -10.0 mm -8.0 mm",
          "Tolerance -11.0 ... -9.0 mm -10.5 ... -9.5 mm",
        ],
      },
    ],
    "same-name.pdf",
    1,
  );
}
it("retains bounded evidence/provenance and historical IDs/filings/PDF bytes through native recreation, backup and provider remount", async () => {
  const root = mkdtempSync(join(tmpdir(), "ctqa03c-native-"));
  try {
    const c = config("drive"),
      bytes = Buffer.from("%PDF-synthetic-retained-only"),
      second = Buffer.from("%PDF-synthetic-new-document-only");
    const digest = createHash("sha256").update(bytes).digest("hex"),
      digest2 = createHash("sha256").update(second).digest("hex");
    const parsed = table("00-Drive.A");
    expect(parsed.printedStatus).toBe("NOT OK");
    expect(parsed.measurements).toHaveLength(2);
    expect(parsed.measurements.map((m) => [m.value, m.lower, m.upper])).toEqual([
      [-10, -11, -9],
      [-8, -10.5, -9.5],
    ]);
    const originalParse = JSON.stringify(parsed),
      report = {
        ...identityReport(parsed, digest, c),
        id: "r42",
        parserRevision: REPORT_PARSER_REVISION,
      };
    const reportBefore = JSON.stringify(report),
      assigned = assignment(c, report, c.units[0]!.id);
    const remembered = rememberPrintedIdentifier(
      assigned,
      report,
      c.units[0]!.id,
      evidence(report),
      time,
      [],
    );
    const future = {
      ...identityReport(parsed, digest2, remembered),
      parserRevision: REPORT_PARSER_REVISION,
    };
    expect(future.identity?.mappingRefs).toMatchObject([
      {
        id: remembered.identifierMappings[0]!.id,
        revision: 1,
        provenance: remembered.identifierMappings[0]!.provenance,
      },
    ]);
    expect(JSON.stringify(parsed)).toBe(originalParse);
    expect(JSON.stringify(report)).toBe(reportBefore);
    const path = join(root, "old-archive.pdf"),
      path2 = join(root, "future-archive.pdf");
    writeFileSync(path, bytes, { flag: "wx" });
    writeFileSync(path2, second, { flag: "wx" });
    const catalog = createCatalog(() => root);
    catalog.save({ reportId: report.id, report, target: path, bytes });
    catalog.save({ reportId: future.id, report: future, target: path2, bytes: second });
    const recreated = () => createCatalog(() => root).reports("ctqa://app/");
    const loaded = recreated();
    expect(loaded).toHaveLength(2);
    expect(loaded.find((r: { id: string }) => r.id === report.id).identity).toEqual(
      report.identity,
    );
    expect(loaded.find((r: { id: string }) => r.id === future.id).identity).toEqual(
      future.identity,
    );
    const file = join(root, "Settings.json"),
      native = buildSettingsJson(remembered);
    const store = createSettingsStore(
      () => file,
      async (text: string) => fromSettingsJson(text),
    );
    await store.write(native, null);
    const filings = '{"r42":"Monthly","__proto__":"Other"}';
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(remembered));
    localStorage.setItem("qa-filings", filings);
    const nativeWrites: unknown[] = [];
    Object.assign(window, {
      ctqaDesktop: {
        readSettings: async () => store.read(),
        compareSettings: async (expected: string | null, next: string | null) => {
          nativeWrites.push({ expected, next });
          await store.write(next, expected);
        },
        listCatalog: async () => recreated(),
        listFailedImports: async () => [],
      },
    });
    const hook = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
    const historical = hook.result.current.reports.find((r) => r.id === "r42");
    expect(historical).toMatchObject({
      id: "r42",
      printedStatus: "NOT OK",
      type: "Monthly",
      fileName: "same-name.pdf",
      measurements: report.measurements,
    });
    expect(historical && effectiveIdentity(historical, hook.result.current.config).unitId).toBe(
      c.units[0]!.id,
    );
    expect(hook.result.current.config.identifierMappings).toEqual(remembered.identifierMappings);
    expect(readFileSync(path)).toEqual(bytes);
    const backup = makeBackup(JSON.parse(filings), hook.result.current.config);
    const malformed = JSON.parse(JSON.stringify(backup));
    malformed.settings.identifierMappings[0].provenance.contentDigest = "invalid";
    const beforeNative = readFileSync(file, "utf8"),
      beforeLocal = localStorage.getItem(SETTINGS_KEY),
      writeCount = nativeWrites.length;
    await act(async () => {
      await expect(
        (async () => {
          const restored = parseBackup(JSON.stringify(malformed));
          if (!restored.settings) throw Error("Synthetic backup missing settings");
          await hook.result.current.saveConfig(restored.settings, restored.filings);
        })(),
      ).rejects.toThrow();
    });
    expect(nativeWrites).toHaveLength(writeCount);
    expect(readFileSync(file, "utf8")).toBe(beforeNative);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(beforeLocal);
    hook.unmount();
    const mounted = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(mounted.result.current.catalogReadyForScan).toBe(true));
    expect(mounted.result.current.reports.map((r) => r.id).sort()).toEqual(
      [report.id, future.id].sort(),
    );
    expect(mounted.result.current.reports.find((r) => r.id === "r42")).toMatchObject({
      printedStatus: "NOT OK",
      type: "Monthly",
      measurements: parsed.measurements,
    });
    expect(mounted.result.current.config.assignments).toEqual(assigned.assignments);
    expect(mounted.result.current.config.identifierMappings).toEqual(remembered.identifierMappings);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    expect(readFileSync(path)).toEqual(bytes);
    expect(readFileSync(path2)).toEqual(second);
    expect(parseBackup(JSON.stringify(backup))).toMatchObject({
      settings: remembered,
      filings: JSON.parse(filings),
    });
    expect(native).not.toContain("same-name.pdf");
    expect(JSON.stringify(backup)).not.toContain("Test Results NOT OK");
  } finally {
    cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});
it("keeps two same-model Xcite units distinct with same names/timestamps/files and remembers only explicit exact identifiers", () => {
  let c = config("xcite");
  const read = (serial: string) =>
    parseSiemensPages(
      [
        {
          page: 1,
          lines: ["Product Name SOMATOM X.cite", ...(serial ? [`Serial Number: ${serial}`] : [])],
        },
        { page: 2, lines: ["Summary", "Noise (IEC Constancy) 12/15/2026 7:05:14 AM Aborted"] },
      ],
      "same.pdf",
      1,
    );
  const a = identityReport(read("001-X"), "a".repeat(64), c),
    b = identityReport(read("002-X"), "b".repeat(64), c);
  const beforeA = JSON.stringify(a),
    beforeB = JSON.stringify(b);
  c = rememberPrintedIdentifier(c, a, c.units[0]!.id, evidence(a), time, []);
  c = rememberPrintedIdentifier(c, b, c.units[1]!.id, evidence(b), time, []);
  expect(identitySetupCandidate(read("001-X"), c).resolution.unitId).toBe(c.units[0]!.id);
  expect(identitySetupCandidate(read("002-X"), c).resolution.unitId).toBe(c.units[1]!.id);
  const first = identityReport(read("001-X"), "a".repeat(64), c),
    second = identityReport(read("002-X"), "b".repeat(64), c);
  expect(first.id).not.toBe(second.id);
  expect(first.identity?.archiveRoot).not.toBe(second.identity?.archiveRoot);
  expect(first.printedStatus).toBe("Aborted");
  expect(second.printedStatus).toBe("Aborted");
  expect(JSON.stringify(a)).toBe(beforeA);
  expect(JSON.stringify(b)).toBe(beforeB);
  const common = read(""),
    sourceA = c.sources[0]!,
    sourceB = c.sources[1]!;
  const boundA = identityReport(common, "c".repeat(64), c, {
    unitId: sourceA.unitId!,
    sourceId: sourceA.id!,
    bindingRevision: sourceA.bindingRevision!,
  });
  const boundB = identityReport(common, "c".repeat(64), c, {
    unitId: sourceB.unitId!,
    sourceId: sourceB.id!,
    bindingRevision: sourceB.bindingRevision!,
  });
  expect(boundA.id).not.toBe(boundB.id);
  expect(boundA.identity).toMatchObject({
    state: "assigned",
    basis: "source",
    unitId: c.units[0]!.id,
    printed: [],
  });
  expect(boundB.identity).toMatchObject({
    state: "assigned",
    basis: "source",
    unitId: c.units[1]!.id,
    printed: [],
  });
});
it("refuses remembered mappings that would contradict prior report assignments and preserves incomplete readings", () => {
  const c = config("drive"),
    current = identityReport(table("NEW-X"), "e".repeat(64), c);
  const prior = { ...current, id: "prior-report" },
    decided = assignment(c, prior, c.units[1]!.id),
    before = JSON.stringify(decided);
  expect(() =>
    rememberPrintedIdentifier(decided, current, c.units[0]!.id, evidence(current), time, []),
  ).toThrow(/Saved report evidence/);
  expect(() =>
    rememberPrintedIdentifier(decided, current, c.units[0]!.id, evidence(current), time, [prior]),
  ).toThrow(/different configured scanner/);
  expect(JSON.stringify(decided)).toBe(before);
  const partial = parseSiemensPages(
    [
      {
        page: 1,
        lines: ["Product Name SOMATOM Drive", "Serial Number: UNKNOWN", "2026-12-15 07:05:14"],
      },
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
    "partial.pdf",
    1,
  );
  expect(partial.extractionIncomplete).toBe(true);
  expect(partial.measurements).toHaveLength(1);
  expect(partial.measurements[0]).toMatchObject({ value: 3, lower: 2, upper: 4 });
  const snapshot = JSON.stringify(partial),
    assigned = assignment(c, partial, c.units[0]!.id);
  expect(effectiveIdentity(partial, assigned).state).toBe("assigned");
  expect(partial.measurements[0]!.kv).toBeUndefined();
  expect(partial.measurements[0]!.mode).toBeUndefined();
  expect(JSON.stringify(partial)).toBe(snapshot);
});
