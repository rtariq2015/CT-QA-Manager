import { afterEach, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { parseSiemensPages } from "./qa-parser";
import {
  assignment,
  effectiveIdentity,
  identityReport,
  identitySetupCandidate,
  newSource,
  newUnit,
  rememberPrintedIdentifier,
  resolveIdentity,
} from "./qa-identity";
import { buildSettingsJson, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import * as schemaModule from "../../electron/unit-schema.mjs";
import { QaProvider, useQa } from "./qa-store";
import { pauseImports } from "./qa-import-gate";
import { REPORT_PARSER_REVISION } from "./qa-parser-upgrade";
const require = createRequire(import.meta.url);
const { createCatalog } = require("../../electron/catalog.cjs");
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const { createRealFolder } = require("../../electron/real-folder.cjs");
const main = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8");
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
const time = "2026-12-15T12:00:00.000Z";
const drive = ["Product Name SOMATOM Drive", "Serial Number: 000-A.x", "2026-12-15 07:05:14"];
const xcite = ["SOMATOM X.cite", "Summary", "Noise (IEC Constancy) 12/15/2026 7:05:14 AM OK"];
function config(model: "drive" | "xcite" = "drive") {
  const unit = newUnit("Same name", model);
  return normalizeConfig({
    schemaVersion: 3,
    units: [unit],
    sources: [newSource(unit, "")],
    identifierMappings: [],
    assignments: {},
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
}
function parsed() {
  return parseSiemensPages(
    [{ page: 1, lines: [...drive, "Quality Daily Noise", "Test Results NOT OK"] }],
    "same.pdf",
    1,
  );
}
function fixture() {
  const c = config();
  const r = {
    ...identityReport(parsed(), "a".repeat(64), c),
    id: "r42",
    parserRevision: REPORT_PARSER_REVISION,
  };
  return { c, r, unit: c.units[0]!, evidence: r.identity!.printed[0]! };
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
it.each([
  [drive, xcite],
  [xcite, drive],
  [["Product Name SOMATOM X.cite", ...xcite.slice(1)], drive],
  [drive, [...xcite.slice(1), "Synthetic | SOMATOM X.cite | Serial Number: X | Customer ID: 1"]],
])("retains supported mixed-layout models independently of measurement dispatch %#", (a, b) => {
  const report = parseSiemensPages(
    [
      { page: 1, lines: a },
      { page: 2, lines: b },
    ],
    "same.pdf",
    1,
  );
  const c = config(report.scanner === "xcite" ? "xcite" : "drive"),
    unit = c.units[0]!;
  expect(new Set(report.identity!.modelEvidence!.map((e) => e.model))).toEqual(
    new Set(["drive", "xcite"]),
  );
  const before = JSON.stringify({ report, c });
  expect(identitySetupCandidate(report, c).resolution.state).toBe("conflict");
  expect(identityReport(report, "a".repeat(64), c, { unitId: unit.id }).identity!.state).toBe(
    "conflict",
  );
  expect(() => assignment(c, report, unit.id)).toThrow(/model/);
  const evidence = report.identity!.printed[0]!;
  expect(() =>
    rememberPrintedIdentifier(
      c,
      { ...report, contentDigest: "a".repeat(64) },
      unit.id,
      evidence,
      time,
      [],
    ),
  ).toThrow();
  expect(JSON.stringify({ report, c })).toBe(before);
});
it("retains pure-layout/whitespace controls and ignores model words after structural body headings", () => {
  const c = config();
  const report = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          ...drive,
          "Quality Daily Noise",
          "Test Results NOT OK",
          "SOMATOM X.cite",
          "System A",
          "System B",
        ],
      },
    ],
    "same.pdf",
    1,
  );
  expect(report.scanner).toBe("drive");
  expect(report.printedStatus).toBe("NOT OK");
  expect(report.identity!.modelEvidence!.map((e) => e.model)).toEqual(["drive"]);
  expect(identitySetupCandidate(report, c).resolution.state).toBe("unassigned");
  for (const lines of [
    drive,
    drive.map((v) => v.replaceAll(" ", "\u00a0")),
    ["Product Name SOMATOM X.cite", ...xcite.slice(1)],
  ]) {
    const pure = parseSiemensPages([{ page: 1, lines }], "same.pdf", 1);
    expect(() =>
      schemaModule.validatePrintedIdentity(pure.identity, pure.scanner, pure.pages),
    ).not.toThrow();
    expect(pure.identity!.modelEvidence).toHaveLength(1);
  }
});
function impossible(kind: "model" | "identifier" | "unselected") {
  const f = fixture(),
    r = structuredClone(f.r);
  if (kind === "model") r.identity!.modelEvidence![0]!.page = 2;
  else if (kind === "identifier") r.identity!.printed[0]!.page = 2;
  else
    r.identity!.printed.push({
      kind: "systemId",
      value: "extra-unselected",
      page: 2,
      model: "drive",
      ruleId: "vb.header.system-id.v1",
    });
  return { ...f, r };
}
it.each(["model", "identifier", "unselected"] as const)(
  "rejects every impossible modern %s observation before any decision",
  (kind) => {
    const { c, r, unit, evidence } = impossible(kind),
      before = JSON.stringify({ c, r });
    expect(() => schemaModule.validatePrintedIdentity(r.identity, r.scanner, r.pages)).toThrow(
      /outside this report/,
    );
    expect(
      resolveIdentity(r.scanner, r.identity!.printed, c, { unitId: unit.id }, r.identity, r.pages)
        .state,
    ).toBe("conflict");
    expect(identityReport(r, "b".repeat(64), c, { unitId: unit.id }).identity!.state).toBe(
      "conflict",
    );
    expect(identitySetupCandidate(r, c)).toMatchObject({
      resolution: { state: "conflict" },
      unknownIdentifiers: [],
    });
    expect(
      effectiveIdentity(
        { ...r, identity: { ...r.identity!, state: "assigned", unitId: unit.id } },
        c,
      ).state,
    ).toBe("conflict");
    expect(() => assignment(c, r, unit.id)).toThrow(/outside this report/);
    expect(() => rememberPrintedIdentifier(c, r, unit.id, evidence, time, [])).toThrow(
      /outside this report/,
    );
    expect(() =>
      schemaModule.validateAssignmentEvidence(r, unit, c.units, c.identifierMappings),
    ).toThrow(/outside this report/);
    expect(JSON.stringify({ c, r })).toBe(before);
  },
);
it("accepts final actual page, refuses unknown/invalid modern page counts, and keeps legacy proof separate", () => {
  const { c, r, unit, evidence } = impossible("model");
  r.pages = 2;
  expect(() => assignment(c, r, unit.id)).not.toThrow();
  expect(
    rememberPrintedIdentifier(c, r, unit.id, evidence, time, []).identifierMappings,
  ).toHaveLength(1);
  for (const pages of [undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = { ...r, pages };
    expect(() =>
      schemaModule.validatePrintedIdentity(invalid.identity, invalid.scanner, invalid.pages),
    ).toThrow(/valid report page count/);
    expect(identitySetupCandidate(invalid as typeof r, c).resolution.state).toBe("conflict");
  }
  const legacy = {
    ...r,
    identity: {
      state: "unassigned" as const,
      printed: [{ kind: "serial" as const, value: "000-A.x", page: 1 }],
    },
  };
  expect(() => schemaModule.validatePrintedIdentity(legacy.identity, legacy.scanner)).not.toThrow();
  expect(() => assignment(c, legacy, unit.id)).not.toThrow();
  expect(() =>
    rememberPrintedIdentifier(c, legacy, unit.id, legacy.identity.printed[0]!, time, []),
  ).toThrow(/supported printed evidence/);
});
function evaluate(chunk: string, args: Record<string, unknown>) {
  return new Function(
    ...Object.keys(args),
    chunk.replaceAll('await import("./unit-schema.mjs")', "schemaModule"),
  )(...Object.values(args));
}
function nativeHandlers(
  catalog: ReturnType<typeof createCatalog>,
  c: ReturnType<typeof config>,
  settings: string,
) {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {};
  const bound = Object.defineProperty({ ...c }, "nativeSnapshot", { value: settings });
  const args = {
    handleAppMessage: (name: string, fn: (...args: unknown[]) => unknown) => {
      handlers[name] = fn;
    },
    bindingConfig: async () => bound,
    schemaModule,
    catalog,
    APP_URL: "ctqa://app/",
    settingsStore: { read: () => settings },
    Buffer,
    fs,
    path,
    createHash,
    archivePath: () => {
      throw Error("Unexpected archive mutation");
    },
  };
  evaluate(
    main.slice(
      main.indexOf('handleAppMessage("ctqa:resolveImport"'),
      main.indexOf("const offsiteConfig"),
    ),
    args,
  );
  evaluate(
    main.slice(main.indexOf('handleAppMessage("ctqa:saveCopy"'), main.indexOf("const inbox =")),
    args,
  );
  return handlers;
}
function savedFixture(kind: "model" | "identifier" = "model") {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqa03c-review-"));
  const { c, r, unit } = impossible(kind);
  r.identity = {
    ...r.identity!,
    state: "assigned",
    unitId: unit.id,
    archiveRoot: unit.archiveRoot,
    basis: "operator",
  };
  const bytes = Buffer.from("synthetic retained bytes, not a PDF validation fixture"),
    file = path.join(root, "retained.pdf");
  r.contentDigest = createHash("sha256").update(bytes).digest("hex");
  fs.writeFileSync(file, bytes);
  const catalog = createCatalog(() => root);
  catalog.save({ reportId: r.id, report: r, target: file, bytes });
  const metadata = path.join(
    root,
    ".catalog",
    createHash("sha256").update(r.id).digest("hex") + ".json",
  );
  return {
    root,
    c,
    r,
    unit,
    bytes,
    file,
    catalog,
    metadata,
    beforeMetadata: fs.readFileSync(metadata),
  };
}
it("actual native decision/archive handlers refuse invalid incoming and stored evidence before reuse or prior-file return", async () => {
  const f = savedFixture();
  try {
    const native = buildSettingsJson(f.c),
      handlers = nativeHandlers(f.catalog, f.c, native);
    const reuse = vi.spyOn(f.catalog, "importCandidate"),
      save = vi.spyOn(f.catalog, "save");
    await expect(handlers["ctqa:resolveImport"]!(null, f.r, {}, {})).rejects.toThrow(
      /outside this report/,
    );
    expect(
      await handlers["ctqa:saveCopy"]!(null, "unused.pdf", f.bytes, [], {
        reportId: f.r.id,
        report: f.r,
        binding: {},
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/outside this report/) });
    const good = { ...f.r, pages: 2 };
    await expect(handlers["ctqa:resolveImport"]!(null, good, {}, {})).rejects.toThrow(
      /outside this report/,
    );
    expect(
      await handlers["ctqa:saveCopy"]!(null, "unused.pdf", f.bytes, [], {
        reportId: good.id,
        report: good,
        binding: {},
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/outside this report/) });
    expect(reuse).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.metadata)).toEqual(f.beforeMetadata);
    expect(fs.readFileSync(f.file)).toEqual(f.bytes);
    expect(f.catalog.reports("ctqa://app/")[0].identity).toEqual(f.r.identity);
    // The same actual handlers accept the valid last page without relocating the stored archive.
    save.mockRestore();
    reuse.mockRestore();
    f.catalog.save({ reportId: good.id, report: good, target: f.file, bytes: f.bytes });
    expect(
      await handlers["ctqa:saveCopy"]!(null, "unused.pdf", f.bytes, [], {
        reportId: good.id,
        report: good,
        binding: {},
      }),
    ).toMatchObject({ ok: true, path: f.file, existed: true });
    expect(fs.readFileSync(f.file)).toEqual(f.bytes);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
it.each(["model", "identifier"] as const)(
  "actual native Settings validator rejects impossible %s evidence before writing settings",
  async (kind) => {
    const f = savedFixture(kind);
    try {
      const file = path.join(f.root, "Settings.json"),
        native = buildSettingsJson(f.c);
      fs.writeFileSync(file, native);
      const chunk = main.slice(
        main.indexOf('const settingsStore = require("./settings-store.cjs")'),
        main.indexOf('handleAppMessage("ctqa:readSettings"'),
      );
      const store = evaluate(chunk + "\nreturn settingsStore;", {
        app: { isPackaged: false },
        desktopSqlite: undefined, // Exercise the existing file-backed validator fixture.
        require: () => ({ createSettingsStore }),
        settingsPath: () => file,
        schemaModule,
        catalog: f.catalog,
        APP_URL: "ctqa://app/",
        realFolder: createRealFolder(),
      });
      await expect(store.write(buildSettingsJson({ ...f.c, dueDay: 11 }), native)).rejects.toThrow(
        /outside this report/,
      );
      expect(fs.readFileSync(file, "utf8")).toBe(native);
      expect(fs.readFileSync(f.metadata)).toEqual(f.beforeMetadata);
      expect(fs.readFileSync(f.file)).toEqual(f.bytes);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);
it.each(["model", "identifier"] as const)(
  "actual provider pauses startup for stored assigned %s evidence without explicit assignment",
  async (kind) => {
    const f = savedFixture(kind);
    try {
      const native = buildSettingsJson(f.c),
        local = JSON.stringify(f.c),
        filings = '{"r42":"Monthly","__proto__":"Other"}';
      localStorage.setItem(SETTINGS_KEY, local);
      localStorage.setItem("qa-filings", filings);
      const compareSettings = vi.fn();
      Object.assign(window, {
        ctqaDesktop: {
          readSettings: async () => native,
          compareSettings,
          listCatalog: async () => f.catalog.reports("ctqa://app/"),
          listFailedImports: async () => [],
        },
      });
      const hook = renderHook(() => useQa(), { wrapper });
      await waitFor(() => expect(hook.result.current.startupError).toMatch(/outside this report/));
      expect(hook.result.current.catalogReadyForScan).toBe(false);
      expect(compareSettings).not.toHaveBeenCalled();
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(local);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      expect(fs.readFileSync(f.metadata)).toEqual(f.beforeMetadata);
      expect(fs.readFileSync(f.file)).toEqual(f.bytes);
      hook.unmount();
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);
