import { expect, it } from "vitest";
import { parseSiemensPages } from "./qa-parser";
import {
  headerIdentityEvidence,
  identityReport,
  identitySetupCandidate,
  rememberPrintedIdentifier,
  assignment,
  effectiveIdentity,
  newUnit,
  newSource,
  resolveIdentity,
  type PrintedUnitEvidence,
} from "./qa-identity";
import { normalizeConfig, parseSettingsJson, buildSettingsJson } from "./qa-settings";
import {
  validateAssignmentEvidence,
  validatePrintedIdentity,
} from "../../electron/unit-schema.mjs";
import { parseBackup, makeBackup } from "./qa-backup";
const vb = (header: string[], body: string[] = []) =>
  parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM Drive",
          ...header,
          "2026-12-15 07:05:14",
          "Quality Daily Noise",
          "Test Results NOT OK",
          ...body,
        ],
      },
    ],
    "filename-is-not-location.pdf",
    1,
  );
it("reads only bounded VB scanner headers, not arbitrary body identifier labels", () => {
  const report = vb(
    ["Serial Number: 001-Ab.2"],
    [
      "Serial Number: BODY-NOT-SCANNER",
      "System ID: BODY-X",
      "System A",
      "Hospital Address: Bay Ridge",
    ],
  );
  expect(report.identity?.printed).toEqual([
    { kind: "serial", value: "001-Ab.2", page: 1, model: "drive", ruleId: "vb.header.serial.v1" },
  ]);
  expect(report.printedStatus).toBe("NOT OK");
});
it("keeps VA40 scanner footer evidence distinct from body identifiers", () => {
  const footer = "Synthetic Customer | SOMATOM X.cite | Serial Number: 000-X.cite | Customer ID: 7";
  const report = parseSiemensPages(
    [
      { page: 1, lines: ["SOMATOM X.cite", footer] },
      {
        page: 2,
        lines: [
          "Summary",
          "Noise (IEC Constancy) 12/15/2026 7:05:14 AM OK",
          "Test Results",
          "Serial Number: BODY-NOT-SCANNER",
          "unrelated body",
          "another row",
          "more rows",
          footer,
        ],
      },
    ],
    "Bay-Ridge.pdf",
    1,
  );
  expect(report.identity?.printed?.every((e) => e.value === "000-X.cite")).toBe(true);
  expect(report.identity?.printed).toHaveLength(2);
  expect(report.identity?.printed?.[0]).toMatchObject({
    ruleId: "va40.footer.serial.v1",
    model: "xcite",
  });
});
it("rejects a product-name substring that is not an exact supported scanner model", () => {
  expect(() =>
    parseSiemensPages(
      [{ page: 1, lines: ["Product Name SOMATOM Drive Unknown Variant", "2026-12-15 07:05:14"] }],
      "Drive.pdf",
      1,
    ),
  ).toThrow(/Scanner identity/);
});
it("preserves recognized header whitespace formatting while keeping identifier values exact", () => {
  for (const separator of ["\u00a0", "\t", "  "]) {
    const modelValue = `SOMATOM${separator}Drive`,
      idValue = "00\u00a0Ab.2";
    const report = parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            `Product${separator}Name:${separator}${modelValue}`,
            `Serial${separator}Number: ${idValue}`,
            "2026-12-15 07:05:14",
            "Quality Daily Noise",
            "Test Results NOT OK",
          ],
        },
      ],
      "format.pdf",
      1,
    );
    expect(report.scanner).toBe("drive");
    expect(report.identity?.modelEvidence).toMatchObject([
      { value: modelValue, model: "drive", ruleId: "vb.header.model.v1" },
    ]);
    expect(report.identity?.printed).toMatchObject([
      { value: idValue, model: "drive", ruleId: "vb.header.serial.v1" },
    ]);
    expect(() => validatePrintedIdentity(report.identity, "drive", report.pages)).not.toThrow();
  }
  const footer = "Synthetic | SOMATOM\u00a0X.cite | Serial\u00a0Number: 001-V | Customer ID: 1";
  const va40 = parseSiemensPages(
    [
      { page: 1, lines: ["SOMATOM\u00a0X.cite", footer] },
      {
        page: 2,
        lines: ["Summary", "Noise (IEC Constancy) 12/15/2026 7:05:14 AM Aborted", footer],
      },
    ],
    "format.pdf",
    1,
  );
  expect(va40.scanner).toBe("xcite");
  expect(va40.identity?.printed).toMatchObject([
    { value: "001-V", ruleId: "va40.footer.serial.v1" },
    { value: "001-V", ruleId: "va40.footer.serial.v1" },
  ]);
  expect(() => validatePrintedIdentity(va40.identity, "xcite", va40.pages)).not.toThrow();
});
const configFor = (model: "drive" | "xcite" = "drive") => {
  const a = newUnit("Same name", model, "", { location: "Same location" }),
    b = newUnit("Same name", model, "", { location: "Same location" });
  return normalizeConfig({
    schemaVersion: 3,
    units: [a, b],
    sources: [newSource(a, "/synthetic/a"), newSource(b, "/synthetic/b")],
    identifierMappings: [],
    assignments: {},
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
};
const confirmedAt = "2026-12-15T12:00:00.000Z";
const selected = (report: ReturnType<typeof vb>): PrintedUnitEvidence => {
  const evidence = report.identity?.printed[0];
  if (!evidence) throw Error("Synthetic header fixture has no evidence");
  return evidence;
};
it("offers only generated model-backed names and blank locations, never customer/file/folder suggestions", () => {
  const c = configFor(),
    report = vb([
      "Hospital: Bay Ridge",
      "Customer Name: Fictional Center",
      "Address: MDP Building",
      "Serial Number: 001-Ab.2",
    ]);
  const before = JSON.stringify(c),
    candidate = identitySetupCandidate(report, c);
  expect(candidate).toMatchObject({
    resolution: { state: "unassigned" },
    requiresConfirmation: true,
    suggestion: { model: "drive", name: "Drive 001-Ab.2", nameOrigin: "generated", location: "" },
  });
  expect(candidate.unknownIdentifiers).toEqual(report.identity?.printed);
  expect(candidate.suggestion).not.toHaveProperty("printedName");
  expect(JSON.stringify(c)).toBe(before);
  const noId = vb([]),
    source = c.sources[0]!;
  expect(
    identitySetupCandidate(noId, c, {
      sourceId: source.id!,
      unitId: source.unitId!,
      bindingRevision: source.bindingRevision!,
    }),
  ).toMatchObject({
    identifierPrinted: false,
    resolution: { state: "assigned", basis: "source", unitId: source.unitId },
  });
});
it("separates a one-report assignment from an explicitly remembered future mapping, preserving reports and history", () => {
  const c = configFor(),
    unit = c.units[0]!,
    parsed = vb(["Serial Number: 001-Ab.2"]);
  const report = identityReport(parsed, "a".repeat(64), c),
    before = JSON.stringify(report),
    configBefore = JSON.stringify(c);
  const assigned = assignment(c, report, unit.id);
  expect(assigned.identifierMappings).toEqual([]);
  expect(assigned.assignments[report.id]).toMatchObject({ unitId: unit.id, basis: "operator" });
  expect(effectiveIdentity(report, assigned).state).toBe("assigned");
  expect(identitySetupCandidate(parsed, assigned).resolution.state).toBe("unassigned");
  const remembered = rememberPrintedIdentifier(
    assigned,
    report,
    unit.id,
    selected(report),
    confirmedAt,
    [],
  );
  expect(remembered.assignments).toEqual(assigned.assignments);
  expect(remembered.identifierMappings).toHaveLength(1);
  const mapping = remembered.identifierMappings[0]!;
  expect(mapping).toMatchObject({
    kind: "serial",
    value: "001-Ab.2",
    revision: 1,
    unitId: unit.id,
    status: "active",
    provenance: {
      kind: "printed-confirmed",
      confirmedAt,
      contentDigest: "a".repeat(64),
      page: 1,
      ruleId: "vb.header.serial.v1",
    },
  });
  expect(identitySetupCandidate(parsed, remembered).resolution).toMatchObject({
    state: "assigned",
    unitId: unit.id,
    mappingRefs: [{ id: mapping.id, revision: mapping.revision, provenance: mapping.provenance }],
  });
  expect(
    rememberPrintedIdentifier(
      remembered,
      report,
      unit.id,
      selected(report),
      "2026-12-16T12:00:00.000Z",
      [],
    ),
  ).toEqual(remembered);
  expect(JSON.stringify(report)).toBe(before);
  expect(JSON.stringify(c)).toBe(configBefore);
  expect(parseSettingsJson(buildSettingsJson(remembered)).identifierMappings).toEqual(
    remembered.identifierMappings,
  );
  expect(
    parseBackup(
      JSON.stringify(makeBackup(JSON.parse('{"r42":"Monthly","__proto__":"Other"}'), remembered)),
    ),
  ).toMatchObject({
    settings: remembered,
    filings: JSON.parse('{"r42":"Monthly","__proto__":"Other"}'),
  });
});
it("never auto-learns an additional unfamiliar identifier and rejects contradictory confirmations", () => {
  const c = configFor(),
    report = identityReport(vb(["Serial Number: 000-A"]), "b".repeat(64), c),
    unit = c.units[0]!;
  const remembered = rememberPrintedIdentifier(
    c,
    report,
    unit.id,
    selected(report),
    confirmedAt,
    [],
  );
  const before = JSON.stringify(remembered),
    extra = vb(["Serial Number: 000-A", "System ID: Sys.00-X"]);
  const candidate = identitySetupCandidate(extra, remembered);
  expect(candidate.resolution.state).toBe("assigned");
  expect(candidate.unknownIdentifiers).toMatchObject([{ kind: "systemId", value: "Sys.00-X" }]);
  expect(candidate.requiresConfirmation).toBe(true);
  expect(JSON.stringify(remembered)).toBe(before);
  expect(() => assignment(remembered, extra, c.units[1]!.id)).toThrow(
    /different configured scanner/,
  );
  expect(() =>
    rememberPrintedIdentifier(remembered, extra, c.units[1]!.id, selected(extra), confirmedAt, []),
  ).toThrow(/different configured scanner/);
  expect(identitySetupCandidate(vb(["Serial Number: 000-a"]), remembered).resolution.state).toBe(
    "unassigned",
  );
});
it("rejects forged/legacy/partial confirmation proof instead of fabricating provenance", () => {
  const c = configFor(),
    unit = c.units[0]!,
    parsed = vb(["Serial Number: 00-A"]),
    report = identityReport(parsed, "c".repeat(64), c),
    evidence = selected(report);
  for (const changed of [
    { ...evidence, value: "not extracted" },
    { ...evidence, page: 2 },
    { ...evidence, ruleId: "body.serial.v1" },
    { ...evidence, model: "xcite" as const },
  ])
    expect(() => rememberPrintedIdentifier(c, report, unit.id, changed, confirmedAt, [])).toThrow();
  expect(() => rememberPrintedIdentifier(c, parsed, unit.id, evidence, confirmedAt, [])).toThrow(
    /digest/,
  );
  expect(() =>
    rememberPrintedIdentifier(c, report, unit.id, evidence, "2026-02-30T12:00:00.000Z", []),
  ).toThrow(/timestamp/);
  const legacy = {
    ...report,
    identity: {
      state: "unassigned" as const,
      printed: [{ kind: "serial" as const, value: "00-A", page: 1 }],
    },
  };
  expect(() => assignment(c, legacy, unit.id)).not.toThrow();
  expect(() =>
    rememberPrintedIdentifier(c, legacy, unit.id, selected(legacy), confirmedAt, []),
  ).toThrow(/supported printed evidence/);
  expect(identitySetupCandidate(legacy, c)).not.toHaveProperty("suggestion");
  expect(identitySetupCandidate(legacy, c).unknownIdentifiers).toEqual([]);
  const partial = { ...report, identity: { ...report.identity!, evidenceIncomplete: true } };
  expect(() => rememberPrintedIdentifier(c, partial, unit.id, evidence, confirmedAt, [])).toThrow(
    /incomplete/,
  );
});
it("keeps cross-page/serial-system/model/source/retired/provisional disagreements conflicted", () => {
  const c = configFor(),
    unit = c.units[0]!,
    r = identityReport(vb(["Serial Number: X"]), "d".repeat(64), c);
  let remembered = rememberPrintedIdentifier(c, r, unit.id, selected(r), confirmedAt, []);
  const system = identityReport(vb(["System ID: Y"]), "e".repeat(64), remembered);
  remembered = rememberPrintedIdentifier(
    remembered,
    system,
    c.units[1]!.id,
    selected(system),
    confirmedAt,
    [],
  );
  expect(
    identitySetupCandidate(vb(["Serial Number: X", "System ID: Y"]), remembered).resolution.state,
  ).toBe("conflict");
  expect(
    identitySetupCandidate(vb(["Serial Number: X"]), remembered, { unitId: c.units[1]!.id })
      .resolution.state,
  ).toBe("conflict");
  const pages = [
    { page: 1, lines: ["Product Name SOMATOM Drive", "Serial Number: X", "2026-12-15 07:05:14"] },
    {
      page: 2,
      lines: [
        "Product Name SOMATOM Drive",
        "Serial Number: OTHER",
        "Quality Daily Noise",
        "Test Results NOT OK",
      ],
    },
  ];
  expect(
    identitySetupCandidate(parseSiemensPages(pages, "same.pdf", 1), remembered).resolution.state,
  ).toBe("conflict");
  expect(
    identitySetupCandidate(
      parseSiemensPages(
        [
          pages[0]!,
          { page: 2, lines: ["Product Name SOMATOM Definition Flash", "Serial Number: X"] },
        ],
        "same.pdf",
        1,
      ),
      remembered,
    ).resolution.state,
  ).toBe("conflict");
  const retired = normalizeConfig({
    ...remembered,
    identifierMappings: remembered.identifierMappings.map((m) => ({ ...m, status: "retired" })),
    units: remembered.units.map(({ serial: _s, systemId: _id, ...u }) => u),
  });
  expect(identitySetupCandidate(vb(["Serial Number: X"]), retired).resolution.state).toBe(
    "unassigned",
  );
  const provisional = normalizeConfig({
    ...remembered,
    units: remembered.units.map((u) => (u.id === unit.id ? { ...u, provisional: true } : u)),
  });
  expect(
    identitySetupCandidate(vb(["Serial Number: X"]), provisional, { unitId: unit.id }).resolution
      .state,
  ).toBe("conflict");
});
it("bounds new observations/values and refuses model fields found only after a test heading", () => {
  const observations = headerIdentityEvidence(
    Array.from({ length: 65 }, (_, i) => ({
      page: i + 1,
      lines: ["Product Name SOMATOM Drive", `Serial Number: ${i}`],
    })),
    "vb",
  );
  expect(observations.printed).toHaveLength(64);
  expect(observations.evidenceIncomplete).toBe(true);
  const c = configFor();
  expect(resolveIdentity("drive", observations.printed, c, {}, observations, 65).state).toBe(
    "conflict",
  );
  expect(vb(["Serial Number: " + "x".repeat(201)]).identity?.evidenceIncomplete).toBe(true);
  expect(() =>
    parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "2026-12-15 07:05:14",
            "Quality Daily Noise",
            "Product Name SOMATOM Drive",
            "Serial Number: BODY",
          ],
        },
      ],
      "Drive.pdf",
      1,
    ),
  ).toThrow(/Scanner identity/);
  expect(() =>
    validatePrintedIdentity(
      {
        printed: [
          {
            kind: "serial",
            value: "X",
            page: 10001,
            model: "drive",
            ruleId: "vb.header.serial.v1",
          },
        ],
      },
      "drive",
      10001,
    ),
  ).toThrow();
});
it("recognizes adjacent split header fields but not generic addresses or measurement System A/B", () => {
  const report = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name",
          "SOMATOM Drive",
          "Serial Number:",
          "000-X.1",
          "System ID: Sys-A",
          "2026-12-15 07:05:14",
          "Quality Daily Noise",
          "System A",
          "System B",
          "Scanner Name: Generic",
          "Location: Bay Ridge",
        ],
      },
    ],
    "Location.pdf",
    1,
  );
  expect(report.identity?.printed).toMatchObject([
    { kind: "serial", value: "000-X.1", ruleId: "vb.header.serial.v1" },
    { kind: "systemId", value: "Sys-A", ruleId: "vb.header.system-id.v1" },
  ]);
  expect(identitySetupCandidate(report, configFor()).suggestion).toMatchObject({
    nameOrigin: "generated",
    location: "",
  });
});
