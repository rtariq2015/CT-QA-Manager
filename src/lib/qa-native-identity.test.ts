import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSiemensPages } from "./qa-parser";
import { newUnit, newSource, identityReport } from "./qa-identity";
import { normalizeConfig } from "./qa-settings";
const { createCatalog, sourceFingerprint } = createRequire(import.meta.url)(
  "../../electron/catalog.cjs",
);
it("retains native legacy IDs and metadata, rejects ambiguous reuse, and scopes source provenance across rebinding", () => {
  const dir = mkdtempSync(join(tmpdir(), "ctqa02-identity-"));
  try {
    const bytes = Buffer.from("%PDF-synthetic-only"),
      path = join(dir, "legacy.pdf");
    writeFileSync(path, bytes);
    const digest = createHash("sha256").update(bytes).digest("hex"),
      fingerprint = sourceFingerprint(path, statSync(path));
    const a = newUnit("Old X.cite", "xcite"),
      b = newUnit("New X.cite", "xcite"),
      sa = newSource(a, "/synthetic/a"),
      sb = newSource(b, "/synthetic/b");
    const c = normalizeConfig({
      schemaVersion: 2,
      units: [a, b],
      sources: [sa, sb],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
    const parser = parseSiemensPages(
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
    const legacy = { ...parser, id: "r42" };
    delete legacy.identity;
    const catalog = createCatalog(() => dir);
    catalog.save({
      reportId: legacy.id,
      report: legacy,
      target: path,
      bytes,
      source: fingerprint,
    });
    const before = readFileSync(
      join(dir, ".catalog", createHash("sha256").update("r42").digest("hex") + ".json"),
    );
    const incoming = identityReport(parser, digest, c, { unitId: a.id });
    expect(catalog.importCandidate(incoming, {}, "ctqa://app/")).toHaveProperty("conflict");
    expect(
      catalog.importCandidate(
        incoming,
        { r42: { unitId: a.id, model: "xcite", basis: "operator" } },
        "ctqa://app/",
      ).report.id,
    ).toBe("r42");
    expect(
      readFileSync(
        join(dir, ".catalog", createHash("sha256").update("r42").digest("hex") + ".json"),
      ),
    ).toEqual(before);
    expect(readFileSync(path)).toEqual(bytes);
    const separate = createCatalog(() => join(dir, "other")),
      target = join(dir, "other", "unit.pdf");
    mkdirSync(join(dir, "other"));
    writeFileSync(target, bytes);
    separate.save({
      reportId: incoming.id,
      report: incoming,
      target,
      bytes,
      source: fingerprint,
      binding: {
        sourceId: sa.id,
        unitId: a.id,
        bindingRevision: 1,
        relativePath: "nested/same.pdf",
      },
    });
    expect(
      separate.hasScopedSource(fingerprint, {
        sourceId: sa.id,
        unitId: a.id,
        bindingRevision: 1,
      }),
    ).toBe(true);
    expect(
      separate.hasScopedSource(fingerprint, {
        sourceId: sa.id,
        unitId: b.id,
        bindingRevision: 2,
      }),
    ).toBe(false);
    const renamed = identityReport(
      { ...parser, fileName: "Duplicate_Test.pdf.pdf", id: "local-Duplicate_Test.pdf.pdf" },
      digest,
      c,
      { unitId: a.id },
    );
    expect(renamed.id).not.toBe(incoming.id);
    expect(separate.importCandidate(renamed, {}, "ctqa://app/").report?.id).toBe(incoming.id);
    const changed = identityReport(parser, "a".repeat(64), c, { unitId: a.id });
    expect(separate.importCandidate(changed, {}, "ctqa://app/")).toEqual({
      contentVariantOf: [incoming.id],
    });
    const other = identityReport({ ...parser, scanner: "xcite" }, digest, c, {
      unitId: b.id,
    });
    expect(separate.importCandidate(other, {}, "ctqa://app/", fingerprint)).toHaveProperty(
      "conflict",
    );
    expect(separate.importCandidate(other, {}, "ctqa://app/")).toEqual({}); // Same bytes explicitly imported for a different unit, without historical source provenance.
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it.each([
  [false, false],
  [true, false],
  [true, true],
])(
  "never reuses unresolved renamed legacy bytes through missing-unit equality (known occurrence %s, stored assigned %s)",
  (known, storedAssigned) => {
    const dir = mkdtempSync(join(tmpdir(), "ctqa02-unresolved-"));
    try {
      const bytes = Buffer.from("%PDF-only-synthetic-unresolved"),
        file = join(dir, "legacy.pdf");
      writeFileSync(file, bytes);
      const digest = createHash("sha256").update(bytes).digest("hex"),
        fingerprint = sourceFingerprint(file, statSync(file));
      const parsed = parseSiemensPages(
        [
          {
            page: 1,
            lines: ["Product Name SOMATOM Drive", "2026-11-11 07:05:14"],
          },
        ],
        "old.pdf",
        1,
      );
      const unit = newUnit("Synthetic Drive", "drive");
      const legacy = {
        ...parsed,
        id: "r42",
        ...(storedAssigned
          ? {
              identity: {
                state: "assigned" as const,
                unitId: unit.id,
                printed: [],
              },
            }
          : {}),
      };
      if (!storedAssigned) delete legacy.identity;
      const catalog = createCatalog(() => dir);
      catalog.save({
        reportId: legacy.id,
        report: legacy,
        target: file,
        bytes,
        source: fingerprint,
      });
      const metadata = join(
          dir,
          ".catalog",
          createHash("sha256").update("r42").digest("hex") + ".json",
        ),
        before = readFileSync(metadata);
      const incoming = {
        ...parsed,
        id: "incoming-unresolved",
        fileName: "renamed.pdf",
        contentDigest: digest,
        identity: { state: "unassigned" as const, printed: [] },
      };
      expect(
        catalog.importCandidate(incoming, {}, "ctqa://app/", known ? fingerprint : undefined),
      ).toHaveProperty("conflict");
      expect(readFileSync(metadata)).toEqual(before);
      expect(readFileSync(file)).toEqual(bytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("reuses known source provenance only with a positive compatible physical assignment", () => {
  const dir = mkdtempSync(join(tmpdir(), "ctqa02-positive-"));
  try {
    const bytes = Buffer.from("%PDF-synthetic-positive"),
      file = join(dir, "legacy.pdf");
    writeFileSync(file, bytes);
    const digest = createHash("sha256").update(bytes).digest("hex"),
      fingerprint = sourceFingerprint(file, statSync(file));
    const parsed = parseSiemensPages(
      [
        {
          page: 1,
          lines: ["Product Name SOMATOM Drive", "2026-11-11 07:05:14"],
        },
      ],
      "old.pdf",
      1,
    );
    const legacy = { ...parsed, id: "r42" };
    delete legacy.identity;
    const catalog = createCatalog(() => dir);
    catalog.save({
      reportId: legacy.id,
      report: legacy,
      target: file,
      bytes,
      source: fingerprint,
    });
    const unit = newUnit("Synthetic Drive", "drive"),
      incoming = {
        ...parsed,
        id: "scoped-incoming",
        fileName: "renamed.pdf",
        contentDigest: digest,
        identity: { state: "assigned" as const, unitId: unit.id, printed: [] },
      };
    expect(
      catalog.importCandidate(
        incoming,
        { r42: { unitId: unit.id, model: "xcite", basis: "operator" } },
        "ctqa://app/",
        fingerprint,
      ),
    ).toHaveProperty("conflict");
    expect(
      catalog.importCandidate(
        incoming,
        { r42: { unitId: unit.id, model: "drive", basis: "operator" } },
        "ctqa://app/",
        fingerprint,
      ).report.id,
    ).toBe("r42");
    expect(readFileSync(file)).toEqual(bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
