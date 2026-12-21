import { expect, it } from "vitest";
import {
  normalizeConfig,
  configuredScanners,
  parseSettingsJson,
  buildSettingsJson,
  type Source,
} from "./qa-settings";
const legacy = {
  sources: [
    { name: "Old X.cite", scanner: "xcite", path: "/fabricated/a/same", kind: "local" },
    { name: "New X.cite", scanner: "xcite", path: "/fabricated/b/same", kind: "local" },
  ],
  dueDay: 10,
  days: "every",
  sync: "launch",
};
it("migrates same-model source rows to distinct stable provisional units", () => {
  const a = normalizeConfig(legacy) as unknown as {
    schemaVersion: number;
    units: { id: string }[];
    sources: { id: string; unitId: string }[];
  };
  expect(a.schemaVersion).toBe(3);
  expect(a.units).toHaveLength(2);
  expect(a.units[0]!.id).not.toBe(a.units[1]!.id);
  expect(normalizeConfig(legacy)).toEqual(a);
  expect(parseSettingsJson(buildSettingsJson(normalizeConfig(legacy)))).toEqual(a);
});
it("does not collapse physical source rows by model", () => {
  expect(configuredScanners(normalizeConfig(legacy).sources as Source[])).toHaveLength(2);
});
it("rejects malformed settings rather than silently discarding source rows", () => {
  expect(() => normalizeConfig({ ...legacy, sources: [...legacy.sources, null] })).toThrow();
  expect(() => normalizeConfig({ ...legacy, schemaVersion: 99 })).toThrow();
});

import { sha256 } from "../../electron/unit-schema.mjs";
import {
  newUnit,
  newSource,
  identityReport,
  headerUnitEvidence,
  resolveIdentity,
  assignment,
} from "./qa-identity";
import {
  parseFilings,
  persistSettings,
  recoverSettings,
  SETTINGS_JOURNAL,
  type SettingsIO,
} from "./qa-settings-transaction";
import { parseSiemensPages } from "./qa-parser";
import { makeBackup, parseBackup } from "./qa-backup";
it("uses standard SHA256 for deterministic migration IDs", () => {
  expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});
const registry = () => {
  const a = newUnit("Same name", "xcite", "001-A"),
    b = newUnit("Same name", "xcite", "002-B");
  return normalizeConfig({
    ...legacy,
    units: [a, b],
    sources: [newSource(a, "/synthetic/a/same"), newSource(b, "/synthetic/b/same")],
    assignments: {},
    schemaVersion: 2,
  });
};
it("retains IDs/roots through rename/reorder and preserves r-number filings in v1 backup", () => {
  const c = registry(),
    oldIds = c.units.map((u) => u.id),
    oldRoots = c.units.map((u) => u.archiveRoot);
  const renamed = normalizeConfig({
    ...c,
    units: c.units.map((u) => ({ ...u, name: "Renamed" })),
    sources: [...c.sources].reverse(),
  });
  expect(renamed.units.map((u) => u.id)).toEqual(oldIds);
  expect(renamed.units.map((u) => u.archiveRoot)).toEqual(oldRoots);
  const back = parseBackup(
    JSON.stringify({ ...makeBackup({ r1: "Monthly", "old-report": "Daily" }, c), version: 1 }),
  );
  expect(back.filings).toEqual({ r1: "Monthly", "old-report": "Daily" });
  expect(back.settings).toEqual(c);
});
it("rejects duplicate IDs, unsafe roots, dangling assignments, cross-model binding and folder ownership atomically", () => {
  const c = registry();
  for (const bad of [
    { ...c, units: [c.units[0], c.units[0]] },
    { ...c, units: c.units.map((u) => ({ ...u, archiveRoot: "../escape" })) },
    { ...c, assignments: { r1: { unitId: "unit-invalid", model: "xcite", basis: "operator" } } },
    { ...c, sources: c.sources.map((s) => ({ ...s, scanner: "drive" })) },
    { ...c, sources: c.sources.map((s) => ({ ...s, path: "/same/folder" })) },
  ])
    expect(() => normalizeConfig(bad)).toThrow();
});
it("preserves explicit exact printed identifiers and does not confuse System A with unit identity", () => {
  const c = registry();
  const evidence = headerUnitEvidence([
    {
      page: 2,
      lines: [
        "Product Name SOMATOM X.cite",
        "Serial Number: 001-A | Customer ID: 8",
        "System ID: 00.1-X",
        "Results for System A",
      ],
    },
  ]);
  expect(evidence).toEqual([
    { kind: "serial", value: "001-A", page: 2, model: "xcite", ruleId: "va40.header.serial.v1" },
    {
      kind: "systemId",
      value: "00.1-X",
      page: 2,
      model: "xcite",
      ruleId: "va40.header.system-id.v1",
    },
  ]);
  expect(resolveIdentity("xcite", evidence, c, {}, {}, 2)).toMatchObject({
    state: "assigned",
    unitId: c.units[0]!.id,
  });
  expect(resolveIdentity("xcite", [], c)).toMatchObject({ state: "unassigned" });
  expect(
    resolveIdentity("xcite", [{ kind: "serial", value: "002-B", page: 1 }], c, {
      unitId: c.units[0]!.id,
    }),
  ).toMatchObject({ state: "conflict" });
  const { identifierMappings: _mappings, ...legacyRegistry } = c;
  const duplicate = normalizeConfig({
    ...legacyRegistry,
    schemaVersion: 2,
    units: c.units.map((u) => ({ ...u, serial: "001-A" })),
  });
  expect(
    resolveIdentity("xcite", [{ kind: "serial", value: "001-A", page: 1 }], duplicate),
  ).toMatchObject({ state: "conflict" });
});
it("separates new identities by unit and bytes while assignment retains legacy report fields", () => {
  const c = registry();
  const parsed = parseSiemensPages(
    [
      {
        page: 1,
        lines: ["Product Name SOMATOM X.cite"],
      },
      {
        page: 2,
        lines: [
          "Summary",
          "Noise (IEC Constancy) 11/11/2026 7:05:14 AM Not OK",
          "Homogeneity (IEC Constancy) 11/11/2026 7:05:15 AM OK",
        ],
      },
    ],
    "same.pdf",
    1,
  );
  const x = { ...parsed },
    a = identityReport(x, "a".repeat(64), c, { unitId: c.units[0]!.id }),
    b = identityReport(x, "a".repeat(64), c, { unitId: c.units[1]!.id });
  expect(a.id).not.toBe(b.id);
  expect(identityReport(x, "b".repeat(64), c, { unitId: c.units[0]!.id }).id).not.toBe(a.id);
  expect(x.id).toBe(parsed.id);
  expect(x.identity).toEqual(parsed.identity);
  const decisions = assignment(c, x, c.units[0]!.id);
  expect(decisions.assignments[x.id]).toMatchObject({ unitId: c.units[0]!.id });
  expect(x).toEqual(parsed);
});
it("restores exact settings/filing preimages on a partial persistence failure", async () => {
  const config = registry(),
    data = new Map<string, string>([
      ["qa-settings", JSON.stringify(config)],
      ["qa-filings", JSON.stringify({ r1: "Monthly" })],
    ]);
  let native: string | null = buildSettingsJson(config);
  let fail = true;
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      if (k === "qa-filings" && fail) {
        fail = false;
        throw Error("disk full");
      }
      data.set(k, v);
    },
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => native,
    writeNative: async (t) => {
      native = t;
    },
  };
  const before = [...data],
    oldNative = native;
  await expect(persistSettings(io, { ...config, dueDay: 17 }, { r1: "Daily" })).rejects.toThrow(
    /preimage restored/,
  );
  expect([...data]).toEqual(before);
  expect(native).toBe(oldNative);
  expect(data.has(SETTINGS_JOURNAL)).toBe(false);
  expect(parseFilings(data.get("qa-filings")!)).toEqual({ r1: "Monthly" });
  await persistSettings(io, { ...config, dueDay: 17 }, { r1: "Monthly" });
  expect(JSON.parse(data.get("qa-settings")!).dueDay).toBe(17);
  await recoverSettings(io);
});
it("rejects secret/unknown payload fields rather than embedding them in metadata backups", () => {
  const c = registry();
  expect(() =>
    normalizeConfig({
      ...c,
      sources: c.sources.map((s) => ({ ...s, password: "synthetic-secret" })),
    }),
  ).toThrow();
  expect(() =>
    normalizeConfig({ ...c, units: c.units.map((u) => ({ ...u, pdf: "synthetic-data" })) }),
  ).toThrow();
});
it("keeps provisional source associations unassigned and rejects stale source revisions", () => {
  const c = normalizeConfig(legacy),
    s = c.sources[0]!;
  expect(
    resolveIdentity("xcite", [], c, {
      sourceId: s.id!,
      unitId: s.unitId!,
      bindingRevision: s.bindingRevision!,
    }),
  ).toMatchObject({ state: "unassigned" });
  expect(
    resolveIdentity("xcite", [], c, { sourceId: s.id!, unitId: s.unitId!, bindingRevision: 2 }),
  ).toMatchObject({ state: "conflict" });
});

import { modelFilter, reportsForUnit, scannerSearch, unitFilter } from "./qa-unit-views";
import { buildCsv, savedPaths } from "./qa-library";
import { reviewMatchKey } from "./qa-review-matching";
it("keeps unit-specific views and export paths disjoint despite identical names", () => {
  const c = registry();
  const base = parseSiemensPages(
    [
      {
        page: 1,
        lines: ["Product Name SOMATOM X.cite"],
      },
      {
        page: 2,
        lines: [
          "Summary",
          "Noise (IEC Constancy) 11/11/2026 7:05:14 AM Not OK",
          "Homogeneity (IEC Constancy) 11/11/2026 7:05:15 AM OK",
        ],
      },
    ],
    "same.pdf",
    1,
  );
  const a = identityReport(base, "a".repeat(64), c, {
      unitId: c.units[0]!.id,
    }),
    b = identityReport(base, "a".repeat(64), c, {
      unitId: c.units[1]!.id,
    });
  expect(reportsForUnit([a, b, base], c, c.units[0]!.id)).toEqual([a]);
  expect(reportsForUnit([a, b, base], c, "legacy")).toEqual([base]);
  expect(reportsForUnit([a, b], c, unitFilter("unknown"))).toEqual([]);
  expect(reportsForUnit([a, b], c, undefined, true)).toEqual([]);
  const paths = savedPaths([a, b]);
  expect(paths.get(a.id)).not.toBe(paths.get(b.id));
  const csv = buildCsv([a, b], c);
  expect(csv).toContain(c.units[0]!.id);
  expect(csv).toContain(c.units[1]!.id);
  expect(csv).toContain("same.pdf");
  expect(reviewMatchKey(base)).toBeNull();
});
it("filters by model only for reports with no scanner, because two scanners can share one", () => {
  expect(modelFilter(undefined, "xcite")).toBeUndefined();
  expect(modelFilter("legacy", "flash")).toBe("flash");
  expect(modelFilter("unit-any", "flash")).toBeUndefined();
});
it("reuses a scanner's report list only while the reports and settings are unchanged", () => {
  const config = registry(),
    unit = config.units[0]!;
  const saved = {
    ...parseSiemensPages(
      [{ page: 1, lines: ["Product Name SOMATOM X.cite", "11/15/2026 7:05:14 AM"] }],
      "synthetic.pdf",
      1,
    ),
    id: "scoped",
  };
  const reports = [saved];
  expect(reportsForUnit(reports, config, unit.id)).toEqual([]);
  expect(reportsForUnit(reports, config, unit.id)).toBe(reportsForUnit(reports, config, unit.id));
  expect(reportsForUnit(reports, config, "legacy")).toEqual([saved]);
  // The same reports under new settings, and new reports under the same settings, start again.
  const assigned = normalizeConfig({
    ...config,
    assignments: { scoped: { unitId: unit.id, model: "xcite", basis: "operator" } },
  });
  expect(reportsForUnit(reports, assigned, unit.id)).toEqual([saved]);
  expect(reportsForUnit(reports, assigned, "legacy")).toEqual([]);
  expect(reportsForUnit([], assigned, unit.id)).toEqual([]);
  expect(reportsForUnit(reports, config, unit.id)).toEqual([]);
});
it("retains a missing native settings preimage and reverses a failed first write", async () => {
  const c = registry(),
    data = new Map<string, string>();
  let native: string | null = null;
  let fail = true;
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      if (k === "qa-settings" && fail) {
        fail = false;
        throw Error("quota");
      }
      data.set(k, v);
    },
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => native,
    writeNative: async (next, expected) => {
      expect(native).toBe(expected);
      native = next;
    },
  };
  await expect(persistSettings(io, c)).rejects.toThrow(/preimage restored/);
  expect(native).toBeNull();
  expect([...data]).toEqual([]);
});

import { captureImport, pauseImports, resumeImports } from "./qa-import-gate";
it("discards delayed work after settings pause or rebinding", () => {
  const c = registry(),
    s = c.sources[0]!;
  resumeImports(c);
  const guard = captureImport({
    unitId: s.unitId!,
    sourceId: s.id!,
    bindingRevision: s.bindingRevision!,
  });
  pauseImports();
  expect(() => guard.check()).toThrow(/discarded/);
  guard.release();
  resumeImports({
    ...c,
    sources: c.sources.map((x) =>
      x.id === s.id ? { ...x, bindingRevision: 2, unitId: c.units[1]!.id } : x,
    ),
  });
  expect(() => captureImport({ unitId: s.unitId!, sourceId: s.id!, bindingRevision: 1 })).toThrow(
    /discarded/,
  );
  pauseImports();
});
it("detects contradictory identifiers even when one unique field matches a unit", () => {
  const c = registry();
  const { identifierMappings: _mappings, ...legacyRegistry } = c;
  const withSystem = normalizeConfig({
    ...legacyRegistry,
    schemaVersion: 2,
    units: c.units.map((u, i) => (i === 0 ? { ...u, systemId: "SYS-01" } : u)),
  });
  expect(
    resolveIdentity(
      "xcite",
      [
        { kind: "systemId", value: "SYS-01", page: 1 },
        { kind: "serial", value: "OTHER", page: 1 },
      ],
      withSystem,
    ),
  ).toMatchObject({ state: "conflict" });
});
it("preserves every filing key safely, including r-number and prototype-shaped legacy IDs", () => {
  const text = '{"r42":"Monthly","constructor":"Daily","__proto__":"Other","":"Daily"}';
  const parsed = parseFilings(text);
  expect(Object.keys(parsed).sort()).toEqual(["", "__proto__", "constructor", "r42"]);
  expect(
    JSON.parse(JSON.stringify(parseBackup(JSON.stringify(makeBackup(parsed, null))).filings)),
  ).toEqual(JSON.parse(text));
  expect(() => parseFilings('{"r42":["Daily"]}')).toThrow();
});
it("retains the transaction journal and refuses to overwrite an unexpected concurrent native change", async () => {
  const c = registry(),
    data = new Map<string, string>([
      ["qa-settings", JSON.stringify(c)],
      ["qa-filings", "{}"],
    ]);
  let native = buildSettingsJson(c);
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      if (k === "qa-filings") {
        native = buildSettingsJson({ ...c, dueDay: 22 });
        throw Error("quota");
      }
      data.set(k, v);
    },
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => native,
    writeNative: async (next, expected) => {
      expect(native).toBe(expected);
      native = next!;
    },
  };
  await expect(persistSettings(io, { ...c, dueDay: 17 }, { r42: "Monthly" })).rejects.toThrow(
    /rollback failed/,
  );
  expect(JSON.parse(native).MonthlyDueDay).toBe(22);
  expect(data.has(SETTINGS_JOURNAL)).toBe(true);
  await expect(recoverSettings(io)).rejects.toThrow(/changed during recovery/);
  expect(data.has(SETTINGS_JOURNAL)).toBe(true);
});
it("rejects explicit assignments that contradict a known printed identifier", () => {
  const c = registry();
  const parsed = parseSiemensPages(
    [{ page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-11 07:05:14"] }],
    "same.pdf",
    1,
  );
  const x = {
    ...parsed,
    scanner: "xcite" as const,
    identity: {
      state: "conflict" as const,
      printed: [{ kind: "serial" as const, value: "002-B", page: 1 }],
    },
  };
  expect(() => assignment(c, x, c.units[0]!.id)).toThrow(/contradicts|different/);
  expect(assignment(c, x, c.units[1]!.id).assignments[x.id]?.unitId).toBe(c.units[1]!.id);
});

it("keeps the physical scanner across records without leaking page filters into another workflow", () => {
  const selection = {
    unit: "unit-second",
    scanner: "drive",
    month: "2026-02",
    lane: "failed",
    result: "OK",
  };
  for (const to of ["/monthly", "/reports", "/review", "/exports", "/folders", "/trends"]) {
    expect(scannerSearch(to, selection)).toEqual({ unit: "unit-second" });
    expect(scannerSearch(to, { unit: "legacy" })).toEqual({ unit: "legacy" });
    expect(scannerSearch(to, { unit: "" })).toEqual({ unit: "__invalid__" });
    expect(scannerSearch(to, {})).toEqual({ unit: undefined });
  }
  for (const to of ["/", "/settings", "/help"]) expect(scannerSearch(to, selection)).toEqual({});
});
