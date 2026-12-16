import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../../electron/unit-schema.mjs";
import { normalizeConfig, buildSettingsJson, parseSettingsJson } from "./qa-settings";
import { newUnit, newSource, reconcileConfig, resolveIdentity } from "./qa-identity";
import { createSetupDraft, editSetupIdentifier, addSetupScanner } from "./qa-setup";
import { makeBackup, parseBackup } from "./qa-backup";
const seed = () => {
  const unit = newUnit("Old X.cite", "xcite", "001-A");
  return {
    schemaVersion: 2,
    units: [unit],
    sources: [{ ...newSource(unit, "/synthetic/old"), credentialTarget: "" }],
    assignments: { r42: { unitId: unit.id, model: "xcite", basis: "operator" } },
    dueDay: 10,
    days: "every",
    sync: "launch",
  };
};
it.each([
  ["_CT", "Bay Ridge"],
  ["__CT", "_Bay Ridge"],
  ["_" + "C".repeat(199), "L".repeat(200)],
])(
  "roundtrips leading-underscore creation %s with bounded location and distinct full-key roots",
  (name, location) => {
    const a = newUnit(name, "xcite", "", { location }),
      b = newUnit(name, "xcite", "", { location });
    expect(a.archiveRoot.startsWith("Scanner-_")).toBe(true);
    expect(a.archiveRoot.length).toBeLessThanOrEqual(121);
    expect(a.archiveRoot.endsWith(a.id.slice(5))).toBe(true);
    expect(a.archiveRoot.toLowerCase()).not.toBe(b.archiveRoot.toLowerCase());
    const c = normalizeConfig({
      schemaVersion: 3,
      units: [a, b],
      identifierMappings: [],
      sources: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
    expect(parseSettingsJson(buildSettingsJson(c))).toEqual(c);
    const draft = addSetupScanner(
      createSetupDraft(normalizeConfig({ sources: [], dueDay: 10, days: "every", sync: "launch" })),
      name,
      "xcite",
      "/synthetic/underscore",
      "local",
    );
    const saved = parseSettingsJson(buildSettingsJson(draft.value));
    expect(saved.units).toEqual(draft.value.units);
    expect(saved.units[0]!.archiveRoot.startsWith("Scanner-_")).toBe(true);
    expect(saved.units[0]!.archiveRoot.endsWith(saved.units[0]!.id.slice(5))).toBe(true);
    expect(saved.sources).toMatchObject(draft.value.sources);
  },
);
it("keeps already-valid named roots byte-identical and retains the full64character key", () => {
  const id = "unit-" + "a".repeat(64),
    naming = {
      version: 1 as const,
      nameAtCreation: "CT-Xcite-NEW",
      locationAtCreation: "Bay-Ridge",
    };
  expect(schema.archiveRootFor(id, naming)).toBe("CT-Xcite-NEW--Bay-Ridge--" + id.slice(5));
  const long = schema.archiveRootFor(id, { ...naming, nameAtCreation: "_" + "C".repeat(199) });
  expect(long.length).toBeLessThanOrEqual(121);
  expect(long.endsWith(id.slice(5))).toBe(true);
});
it("preserves the exact previously valid CT/_Bay root and immutable snapshot through schema roundtrip", () => {
  const id = "unit-" + "b".repeat(64),
    naming = { version: 1 as const, nameAtCreation: "CT", locationAtCreation: "_Bay" };
  const previousRoot = "CT--_Bay--" + id.slice(5);
  expect(schema.archiveRootFor(id, naming)).toBe(previousRoot);
  const c = normalizeConfig({
    schemaVersion: 3,
    units: [
      {
        id,
        model: "xcite",
        name: "Renamed display",
        location: "Different display location",
        archiveNaming: naming,
        archiveRoot: previousRoot,
      },
    ],
    sources: [],
    identifierMappings: [],
    assignments: {},
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
  const native = buildSettingsJson(c);
  expect(JSON.parse(native).ScannerUnits[0].archiveRoot).toBe(previousRoot);
  expect(parseSettingsJson(native)).toEqual(c);
  expect(parseSettingsJson(native).units[0]!.archiveNaming).toEqual(naming);
});
it("migrates v2 identity and exact configured serial to v3 provenance without changing roots", () => {
  const old = seed(),
    c = normalizeConfig(old);
  expect(c).toMatchObject({
    schemaVersion: 3,
    units: old.units,
    sources: old.sources,
    assignments: old.assignments,
    identifierMappings: [
      {
        value: "001-A",
        kind: "serial",
        unitId: old.units[0]!.id,
        model: "xcite",
        revision: 1,
        status: "active",
        provenance: { kind: "legacy-configured" },
      },
    ],
  });
  expect(normalizeConfig(old)).toEqual(c);
  expect(parseSettingsJson(buildSettingsJson(c))).toEqual(c);
  expect(
    parseBackup(JSON.stringify(makeBackup(JSON.parse('{"r42":"Monthly","__proto__":"Other"}'), c))),
  ).toMatchObject({
    settings: c,
    filings: JSON.parse('{"r42":"Monthly","__proto__":"Other"}'),
  });
});
it("uses one bounded readable creation snapshot with full identity and never recomputes on rename", () => {
  const a = newUnit("CT Xcite (NEW)", "xcite", "", { location: "Bay Ridge" });
  const b = newUnit("CT Xcite (NEW)", "xcite", "", { location: "Bay Ridge" });
  expect(a.archiveRoot).toContain("CT-Xcite-NEW--Bay-Ridge--");
  expect(a.archiveRoot.endsWith(a.id.slice(5))).toBe(true);
  expect(a.archiveRoot).not.toBe(b.archiveRoot);
  expect(
    schema.archiveRootFor(a.id, {
      version: 1,
      nameAtCreation: "CON",
      locationAtCreation: "A".repeat(200),
    }).length,
  ).toBeLessThanOrEqual(121);
  const c = normalizeConfig({
    ...seed(),
    schemaVersion: 3,
    units: [a, b],
    sources: [],
    assignments: {},
    identifierMappings: [],
  });
  const renamed = reconcileConfig(
    c,
    { ...c, units: c.units.map((u) => ({ ...u, name: "Now renamed", location: "New location" })) },
    [],
  );
  expect(renamed.units.map((u) => u.archiveRoot)).toEqual([a.archiveRoot, b.archiveRoot]);
  expect(parseSettingsJson(buildSettingsJson(renamed))).toEqual(renamed);
  for (const root of [
    "../escape",
    "CON",
    "unsafe. ",
    a.archiveRoot.toUpperCase(),
    "other--" + a.id.slice(5),
  ])
    expect(() => normalizeConfig({ ...c, units: [{ ...a, archiveRoot: root }] })).toThrow();
  expect(() =>
    normalizeConfig({
      ...c,
      units: [{ ...a, archiveNaming: { ...a.archiveNaming, nameAtCreation: "Another" } }],
    }),
  ).toThrow();
});
it("stages Add with a readable root and stable operator mapping without fake PDF confirmation", () => {
  let draft = addSetupScanner(
    createSetupDraft(normalizeConfig({ sources: [], dueDay: 10, days: "every", sync: "launch" })),
    "New Xcite",
    "xcite",
    "/synthetic/new",
    "local",
    "001-A",
  );
  const unit = draft.value.units[0]!;
  expect(unit.archiveRoot).toBe(schema.archiveRootFor(unit.id, unit.archiveNaming!));
  const original = draft.value.identifierMappings[0]!;
  expect(original.provenance.kind).toBe("operator-entered");
  draft = editSetupIdentifier(draft, unit.id, "serial", "001-B");
  expect(draft.value.identifierMappings).toHaveLength(1);
  expect(draft.value.identifierMappings[0]).toMatchObject({
    id: original.id,
    revision: original.revision,
    provenance: original.provenance,
    value: "001-B",
  });
  const committed = normalizeConfig(draft.value);
  const next = editSetupIdentifier(createSetupDraft(committed), unit.id, "serial", "001-C");
  const reconciled = reconcileConfig(committed, next.value, []);
  expect(reconciled.identifierMappings).toHaveLength(2);
  expect(reconciled.identifierMappings[0]).toMatchObject({
    ...committed.identifierMappings[0],
    status: "retired",
  });
  expect(reconciled.identifierMappings[1]).toMatchObject({
    revision: original.revision + 1,
    value: "001-C",
    status: "active",
  });
  expect(reconciled.units[0]!.serial).toBe("001-C");
  const raw = JSON.parse(buildSettingsJson(reconciled));
  expect(raw.ScannerUnits[0]).not.toHaveProperty("serial");
  expect(raw.IdentifierMappings).toEqual(reconciled.identifierMappings);
});
it("uses exact authoritative mappings, preserves duplicate conflicts and rejects alias-driven learning", () => {
  const c = normalizeConfig(seed()),
    unit = c.units[0]!;
  expect(resolveIdentity("xcite", [{ kind: "serial", value: "001-A", page: 2 }], c)).toMatchObject({
    state: "assigned",
    unitId: unit.id,
    mappingRefs: [{ id: c.identifierMappings[0]!.id, revision: 1 }],
  });
  expect(resolveIdentity("xcite", [{ kind: "serial", value: "001-a", page: 2 }], c).state).toBe(
    "unassigned",
  );
  const b = newUnit("Other Xcite", "xcite");
  const duplicate = normalizeConfig({
    ...c,
    units: [...c.units, b],
    identifierMappings: [
      ...c.identifierMappings,
      { ...c.identifierMappings[0], id: `mapping-${crypto.randomUUID()}`, unitId: b.id },
    ],
  });
  expect(
    resolveIdentity("xcite", [{ kind: "serial", value: "001-A", page: 1 }], duplicate).state,
  ).toBe("conflict");
  for (const serial of ["new", "", null])
    expect(() => normalizeConfig({ ...c, units: [{ ...unit, serial }] })).toThrow();
  const conflict = normalizeConfig({
    ...c,
    units: c.units.map(({ serial: _serial, ...u }) => u),
    identifierMappings: [
      ...c.identifierMappings,
      {
        ...c.identifierMappings[0],
        id: `mapping-${crypto.randomUUID()}`,
        revision: 2,
        value: "001-B",
      },
    ],
  });
  expect(conflict.units[0]).not.toHaveProperty("serial");
  expect(resolveIdentity("xcite", [], conflict, { unitId: unit.id }).state).toBe("conflict");
});
it("validates whole mapping provenance and keeps printed/retired history immutable", () => {
  const c = normalizeConfig(seed()),
    unit = c.units[0]!,
    mapping = c.identifierMappings[0]!;
  const printed = {
    ...mapping,
    provenance: {
      kind: "printed-confirmed" as const,
      confirmedAt: "2026-12-15T12:00:00.000Z",
      contentDigest: "a".repeat(64),
      page: 2,
      ruleId: "vb.header.serial.v1",
    },
  };
  const accepted = normalizeConfig({ ...c, identifierMappings: [printed] });
  expect(parseSettingsJson(buildSettingsJson(accepted))).toEqual(accepted);
  for (const change of [
    { id: "mapping-bad" },
    { revision: 0 },
    { unitId: "unit-missing" },
    { model: "drive" },
    { kind: "tube" },
    { status: "unknown" },
    { value: "\nPDF text" },
    { provenance: { ...printed.provenance, page: 0 } },
    { provenance: { ...printed.provenance, contentDigest: "not-digest" } },
    { provenance: { ...printed.provenance, confirmedAt: "2026-02-30T12:00:00.000Z" } },
    { provenance: { ...printed.provenance, ruleId: "x".repeat(81) } },
  ])
    expect(() =>
      normalizeConfig({ ...c, identifierMappings: [{ ...printed, ...change }] }),
    ).toThrow();
  expect(() =>
    reconcileConfig(
      accepted,
      {
        ...accepted,
        identifierMappings: [{ ...printed, provenance: { ...printed.provenance, page: 3 } }],
      },
      [],
    ),
  ).toThrow(/immutable/);
  const { serial: _serial, ...withoutAlias } = unit;
  const absent = reconcileConfig(
    accepted,
    { ...accepted, units: [withoutAlias], identifierMappings: [] },
    [],
  );
  expect(absent.identifierMappings[0]).toMatchObject({ ...printed, status: "retired" });
  expect(() => normalizeConfig({ ...c, schemaVersion: undefined })).toThrow();
  expect(() => normalizeConfig({ ...c, schemaVersion: 2 })).toThrow();
});
it("accepts location metadata and preserves it without relocating an old archive root", () => {
  const c = normalizeConfig(seed());
  const located = normalizeConfig({
    ...c,
    units: c.units.map((u) => ({ ...u, location: "Bay Ridge" })),
  });
  expect(parseSettingsJson(buildSettingsJson(located))).toEqual(located);
  expect(located.units[0]!.archiveRoot).toBe(c.units[0]!.archiveRoot);
});
it("rejects root/model replacement at the actual native CAS boundary before overwriting bytes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ctqa03b-native-")),
    file = join(dir, "Settings.json");
  const { createSettingsStore } = createRequire(import.meta.url)(
    "../../electron/settings-store.cjs",
  );
  try {
    const store = createSettingsStore(
      () => file,
      async (text: string) => schema.fromSettingsJson(text),
    );
    const c = normalizeConfig(seed()),
      original = buildSettingsJson(c);
    await store.write(original, null);
    const changed = {
      ...c,
      units: c.units.map((u) => ({ ...u, model: "drive" })),
      sources: c.sources.map((s) => ({ ...s, scanner: "drive" })),
      assignments: {},
    };
    // No serial model contradiction confounds this native immutability control.
    const raw = JSON.parse(original);
    raw.ScannerUnits = changed.units;
    raw.Sources = raw.Sources.map((s: object) => ({ ...s, Scanner: "drive" }));
    raw.ReportAssignments = {};
    if (raw.IdentifierMappings)
      raw.IdentifierMappings = raw.IdentifierMappings.map((m: object) => ({
        ...m,
        model: "drive",
      }));
    await expect(store.write(JSON.stringify(raw), original)).rejects.toThrow(/immutable/i);
    expect(readFileSync(file, "utf8")).toBe(original);
    const moved = JSON.parse(original),
      naming = {
        version: 1 as const,
        nameAtCreation: "Replaced root",
        locationAtCreation: "Bay Ridge",
      };
    moved.ScannerUnits[0].archiveNaming = naming;
    moved.ScannerUnits[0].archiveRoot = schema.archiveRootFor(c.units[0]!.id, naming);
    await expect(store.write(JSON.stringify(moved), original)).rejects.toThrow(/immutable/i);
    expect(readFileSync(file, "utf8")).toBe(original);
    const mutation = JSON.parse(original);
    mutation.IdentifierMappings[0].value = "different";
    await expect(store.write(JSON.stringify(mutation), original)).rejects.toThrow(/immutable/i);
    expect(readFileSync(file, "utf8")).toBe(original);
    mutation.IdentifierMappings[0].provenance = {
      kind: "operator-entered",
      confirmedAt: "2026-12-15T12:00:00.000Z",
    };
    mutation.IdentifierMappings[0].value = "001-A";
    await expect(store.write(JSON.stringify(mutation), original)).rejects.toThrow(/immutable/i);
    expect(readFileSync(file, "utf8")).toBe(original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
