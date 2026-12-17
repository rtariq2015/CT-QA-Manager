import { expect, it } from "vitest";
import {
  assignment,
  folderSettlesScanner,
  identityReport,
  newSource,
  newUnit,
} from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { normalizeConfig, type UnitConfig } from "./qa-settings";

const a = newUnit("Room 1", "xcite"),
  b = newUnit("Room 2", "xcite"),
  config = (change: Partial<UnitConfig> = {}) =>
    normalizeConfig({
      schemaVersion: 3,
      units: [a, b],
      sources: [newSource(a, "/synthetic/a"), newSource(b, "/synthetic/b")],
      identifierMappings: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
      ...change,
    });
const base = config();
let n = 0;
/** A report read from one scanner's folder; without a scanner it was opened by hand. */
function from(unit: typeof a | undefined, serial: string, settings = base) {
  const source = settings.sources.find((s) => s.unitId === unit?.id);
  const parsed = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          `Example Imaging Center | SOMATOM X.cite | ${serial} | Customer ID: 7`,
          "Summary",
          "Noise (IEC Constancy) 07/01/2026 6:00:00 AM OK",
        ],
      },
    ],
    `${++n}.pdf`,
    1,
  );
  return identityReport(
    parsed,
    n.toString(16).padStart(64, "0"),
    settings,
    source ? { sourceId: source.id!, unitId: source.unitId!, bindingRevision: 1 } : {},
  );
}
const serial = (value: string) => `Serial Number: ${value}`;

it("lets the folder answer for a number nobody has seen", () => {
  expect(folderSettlesScanner(from(a, serial("1")), base, [])).toBe(true);
  expect(folderSettlesScanner(from(a, serial("1")), base, [from(a, serial("1"))])).toBe(true);
  expect(folderSettlesScanner(from(a, serial("1")), base, [from(b, serial("2"))])).toBe(true);
});
it("asks when the same folder already holds another machine's number", () => {
  expect(folderSettlesScanner(from(a, serial("1")), base, [from(a, serial("2"))])).toBe(false);
});
it("an answer for one report does not cover the next report with that number", () => {
  const first = from(a, serial("1")),
    answered = from(a, serial("2")),
    settings = normalizeConfig(assignment(base, answered, a.id));
  expect(folderSettlesScanner(from(a, serial("2")), settings, [first, answered])).toBe(false);
  // The folder's own number keeps reading, and a number that is the only one is no doubt either.
  expect(folderSettlesScanner(from(a, serial("1")), settings, [first, answered])).toBe(true);
  expect(folderSettlesScanner(from(a, serial("2")), settings, [answered])).toBe(true);
});
it("asks when the number is on another scanner's saved reports", () => {
  expect(folderSettlesScanner(from(a, serial("2")), base, [from(b, serial("2"))])).toBe(false);
});
it("ignores a removed scanner, so a scanner that was added again keeps reading", () => {
  const old = from(b, serial("1")),
    settings = config({
      units: [a, { ...b, retired: true }],
      sources: base.sources.filter((s) => s.unitId === a.id),
    });
  expect(folderSettlesScanner(from(a, serial("1"), settings), settings, [old])).toBe(true);
});
it("never answers for a PDF opened by hand or one that contradicts the saved number", () => {
  expect(folderSettlesScanner(from(undefined, serial("1")), base, [])).toBe(false);
  const opened = from(a, serial("1"));
  opened.identity = { ...opened.identity!, basis: "operator" };
  expect(folderSettlesScanner(opened, base, [])).toBe(false);
  const known = config({
    identifierMappings: [
      {
        id: `mapping-${crypto.randomUUID()}`,
        unitId: a.id,
        model: "xcite",
        kind: "serial",
        value: "1",
        status: "active",
        revision: 1,
        provenance: { kind: "legacy-configured" },
      },
    ],
  });
  expect(from(a, serial("2"), known).identity?.state).toBe("conflict");
  expect(folderSettlesScanner(from(a, serial("2"), known), known, [])).toBe(false);
  expect(folderSettlesScanner(from(b, serial("1"), known), known, [])).toBe(false);
  expect(folderSettlesScanner(from(a, serial("1"), known), known, [])).toBe(true);
});
it("keeps reading a number remembered by an earlier version together with the text beside it", () => {
  const unit = newUnit("Room 3", "drive"),
    remembered = normalizeConfig({
      ...base,
      units: [unit],
      sources: [newSource(unit, "/synthetic/c")],
      identifierMappings: [
        {
          id: `mapping-${crypto.randomUUID()}`,
          unitId: unit.id,
          model: "drive",
          kind: "serial",
          value: "EX-1   District",
          status: "active",
          revision: 1,
          provenance: { kind: "legacy-configured" },
        },
      ],
    }),
    source = remembered.sources[0]!,
    lines = [
      "Product Name   SOMATOM Drive",
      "Serial Number: EX-1   District",
      "Report Date 2026-07-01 07:05:14",
      "Quality Daily Noise",
      "Test Results OK",
    ],
    parsed = parseSiemensPages(
      [{ page: 1, lines, cells: lines.map((line) => line.split("   ")) }],
      "remembered.pdf",
      1,
    ),
    report = identityReport(parsed, "f".repeat(64), remembered, {
      sourceId: source.id!,
      unitId: unit.id,
      bindingRevision: 1,
    });
  expect(report.identity).toMatchObject({ state: "assigned", unitId: unit.id });
  expect(folderSettlesScanner(report, remembered, [])).toBe(true);
});
