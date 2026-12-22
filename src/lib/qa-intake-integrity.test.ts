import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { newUnit, newSource } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { DEFAULT, normalizeConfig, buildSettingsJson, type Source } from "./qa-settings";
import type { FolderBatch, FolderStart } from "./qa-desktop";
import * as schemaModule from "../../electron/unit-schema.mjs";

const require = createRequire(import.meta.url);
const { createCatalog, sourceFingerprint } = require("../../electron/catalog.cjs");
const { createFolderScan, isContainedPath } = require("../../electron/folder-scan.cjs");
const { createRealFolder } = require("../../electron/real-folder.cjs");
const promises: typeof import("node:fs/promises") = require("node:fs/promises");
const disposable: string[] = [];
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of disposable.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01a-"));
  disposable.push(dir);
  const intake = path.join(dir, "intake"),
    library = path.join(dir, "library");
  fs.mkdirSync(intake);
  fs.mkdirSync(library);
  const source = path.join(intake, "same.pdf"),
    target = path.join(library, "saved.pdf");
  const bytes = Buffer.from("%PDF SYNTHETIC INTEGRITY TEST ONLY");
  fs.writeFileSync(source, bytes);
  fs.writeFileSync(target, bytes);
  const unit = newUnit("Synthetic Drive", "drive"),
    bindingSource = newSource(unit, intake);
  const binding = { sourceId: bindingSource.id, unitId: unit.id, bindingRevision: 1 };
  const report = {
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "2026-12-15 07:05:14",
            "Quality Daily Noise",
            "Test Results NOT OK",
          ],
        },
      ],
      "same.pdf",
      1,
    ),
    id: "r42",
  };
  const fingerprint = sourceFingerprint(source, fs.statSync(source));
  let catalog = createCatalog(() => library);
  catalog.save({ reportId: report.id, report, target, bytes, source: fingerprint, binding });
  const metadata = path.join(library, ".catalog", hash(report.id) + ".json");
  return {
    dir,
    intake,
    source,
    target,
    bytes,
    report,
    metadata,
    binding,
    unit,
    bindingSource,
    catalog,
    reopen: () => (catalog = createCatalog(() => library)),
  };
}
it.each(["intact", "missing", "zero", "same-size", "legacy-digest"])(
  "only skips verified archived content (%s)",
  async (damage) => {
    const f = fixture();
    if (damage === "missing") fs.unlinkSync(f.target);
    if (damage === "zero") fs.writeFileSync(f.target, "");
    if (damage === "same-size") fs.writeFileSync(f.target, Buffer.alloc(f.bytes.length, 88));
    if (damage === "legacy-digest") {
      const metadata = JSON.parse(fs.readFileSync(f.metadata, "utf8"));
      delete metadata.digest;
      fs.writeFileSync(f.metadata, JSON.stringify(metadata));
    }
    const catalog = f.reopen(),
      before = fs.readFileSync(f.metadata),
      damagedBytes = fs.existsSync(f.target) ? fs.readFileSync(f.target) : undefined;
    const fingerprint = sourceFingerprint(f.source, fs.statSync(f.source));
    expect(catalog.hasScopedSource(fingerprint, f.binding)).toBe(damage === "intact");
    const scan = await createFolderScan(f.intake, (key: string) =>
      catalog.scopedSourceStatus
        ? catalog.scopedSourceStatus(key, f.binding)
        : catalog.hasScopedSource(key, f.binding),
    );
    const batch = await scan.next();
    expect(batch.files).toEqual([]);
    expect(batch.unchanged).toBe(damage === "intact" ? 1 : 0);
    if (damage !== "intact")
      expect(batch.issues).toEqual([
        expect.objectContaining({
          code: "archive-integrity",
          relativePath: "same.pdf",
          reportIds: ["r42"],
        }),
      ]);
    expect(fs.readFileSync(f.metadata)).toEqual(before);
    expect(fs.readFileSync(f.source)).toEqual(f.bytes);
    expect(fs.existsSync(f.target) ? fs.readFileSync(f.target) : undefined).toEqual(damagedBytes);
    expect(catalog.reports("ctqa://app/")[0]).toMatchObject({ id: "r42", printedStatus: "NOT OK" });
  },
);
it.each([
  [path.posix, "/synthetic/qa", "/synthetic/qa2/a.pdf", false],
  [path.posix, "/synthetic/qa", "/synthetic/qa/a.pdf", true],
  [path.posix, "/synthetic/QA", "/synthetic/qa/a.pdf", false],
  [path.win32, "C:\\QA", "c:/qa/a.pdf", true],
  [path.win32, "C:\\QA", "c:/qa2/a.pdf", false],
  [path.win32, "C:\\QA", "D:\\QA\\a.pdf", false],
  [path.win32, "\\\\synthetic\\share\\qa", "//SYNTHETIC/share/qa/a.pdf", true],
])("uses native boundary semantics %#", (paths, root, file, expected) => {
  expect(isContainedPath(root, file, paths)).toBe(expected);
});
it("delivers ordinary nested files with exact source bytes and relative path", async () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.intake, "nested"));
  fs.renameSync(f.source, path.join(f.intake, "nested", "same.pdf"));
  const batch = await (await createFolderScan(f.intake, () => false)).next();
  expect(batch.issues).toEqual([]);
  expect(batch.files).toHaveLength(1);
  expect(batch.files[0]).toMatchObject({
    name: "same.pdf",
    relativePath: path.join("nested", "same.pdf"),
  });
  expect(batch.files[0].data).toEqual(f.bytes);
});
it("blocks a directory swap before delivering or consuming another units PDF", async () => {
  const f = fixture(),
    nested = path.join(f.intake, "nested"),
    outside = path.join(f.dir, "unit-b");
  fs.mkdirSync(nested);
  fs.mkdirSync(outside);
  const source = path.join(nested, "same.pdf"),
    other = path.join(outside, "same.pdf");
  fs.renameSync(f.source, source);
  fs.writeFileSync(other, Buffer.from("%PDF SYNTHETIC OTHER DRIVE UNIT"));
  const scan = await createFolderScan(f.intake, () => false),
    open = promises.open,
    reads = vi.fn();
  vi.spyOn(promises, "open").mockImplementation(async (...args: Parameters<typeof open>) => {
    if (args[0] === source) {
      fs.renameSync(nested, nested + ".original");
      fs.symlinkSync(outside, nested, "dir");
    }
    const handle = await open(...args),
      read = handle.read.bind(handle);
    handle.read = ((...input: Parameters<typeof handle.read>) => {
      reads();
      return read(...input);
    }) as typeof handle.read;
    return handle;
  });
  const batch = await scan.next();
  expect(batch.files).toEqual([]);
  expect(batch.issues).toEqual([
    expect.objectContaining({
      code: "source-unsafe",
      relativePath: path.join("nested", "same.pdf"),
    }),
  ]);
  expect(reads).not.toHaveBeenCalled();
  expect(fs.readFileSync(other).toString()).toBe("%PDF SYNTHETIC OTHER DRIVE UNIT");
  expect(fs.readFileSync(path.join(nested + ".original", "same.pdf"))).toEqual(f.bytes);
});
it.each(["archive-integrity", "source-unsafe"])(
  "actual native handlers return %s without delivering content",
  async (code) => {
    const f = fixture();
    if (code === "archive-integrity") fs.writeFileSync(f.target, "");
    else {
      fs.unlinkSync(f.source);
      fs.symlinkSync(f.target, f.source);
    }
    const otherUnit = newUnit("Other Synthetic Drive", "drive");
    const config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [f.unit, otherUnit],
      sources: [f.bindingSource, newSource(otherUnit, path.dirname(f.target))],
      assignments: {},
    });
    type Event = { sender: object; senderFrame: object };
    const handlers: Record<string, unknown> = {};
    const main = fs.readFileSync("electron/main.cjs", "utf8");
    const codeText = main
      .slice(
        main.indexOf("async function bindingConfig("),
        main.indexOf("// Backup copies of every PDF read"),
      )
      .replace('await import("./unit-schema.mjs")', "schemaModule");
    const dependencies = {
      schemaModule,
      fs,
      settingsStore: { read: () => buildSettingsJson(config) },
      randomUUID: () => "synthetic-scan-id",
      catalog: f.catalog,
      localRefresh: { observe() {}, dispose() {} },
      libraryRoot: () => "/synthetic/archive",
      createFolderScan,
      realFolder: createRealFolder(),
      handleAppMessage: (name: string, handler: unknown) => (handlers[name] = handler),
      folderFailure: () => ({ ok: false }),
      openSourceFolder: async (source: Source, read: (folder: string) => Promise<object>) => ({
        ok: true,
        ...(await read(source.path)),
      }),
    };
    new Function(...Object.keys(dependencies), codeText)(...Object.values(dependencies));
    const event = { sender: {}, senderFrame: {} };
    const start = handlers["ctqa:startFolderScan"] as (
      event: Event,
      source: Source,
    ) => Promise<FolderStart>;
    const next = handlers["ctqa:nextFolderBatch"] as (
      event: Event,
      id: string,
    ) => Promise<FolderBatch>;
    const started = await start(event, f.bindingSource);
    expect(started.ok).toBe(true);
    if (!started.ok) throw Error("Synthetic scan did not start");
    const batch = await next(event, started.id);
    expect(batch.files).toEqual([]);
    expect(batch.unchanged).toBe(0);
    expect(batch.issues).toEqual([expect.objectContaining({ code, relativePath: "same.pdf" })]);
  },
);
it("does not cache a formerly verified archive after its bytes change", () => {
  const f = fixture(),
    key = sourceFingerprint(f.source, fs.statSync(f.source));
  expect(f.catalog.hasScopedSource(key, f.binding)).toBe(true);
  fs.writeFileSync(f.target, Buffer.alloc(f.bytes.length, 89));
  expect(f.catalog.hasScopedSource(key, f.binding)).toBe(false);
});
it.each([
  "missing",
  "corrupt",
  "digest-missing",
  "intact-unbound",
  "foreign-binding",
  "scoped-corrupt",
  "scoped-valid",
])("accounts for every relevant historical archive (%s)", async (variant) => {
  const f = fixture(),
    fingerprint = sourceFingerprint(f.source, fs.statSync(f.source));
  const historical = path.join(path.dirname(f.target), "historical.pdf");
  fs.writeFileSync(historical, f.bytes);
  const other = { ...f.report, id: "historical-r43" };
  const secondBinding = variant.startsWith("scoped-")
    ? f.binding
    : variant === "foreign-binding"
      ? { ...f.binding, unitId: newUnit("Other Drive", "drive").id }
      : undefined;
  f.catalog.save({
    reportId: other.id,
    report: other,
    target: historical,
    bytes: f.bytes,
    source: fingerprint,
    ...(secondBinding ? { binding: secondBinding } : {}),
  });
  const secondMetadata = path.join(path.dirname(f.metadata), hash(other.id) + ".json");
  if (variant === "missing") fs.unlinkSync(historical);
  if (variant === "corrupt" || variant === "scoped-corrupt")
    fs.writeFileSync(historical, Buffer.alloc(f.bytes.length, 90));
  if (variant === "digest-missing") {
    const item = JSON.parse(fs.readFileSync(secondMetadata, "utf8"));
    delete item.digest;
    fs.writeFileSync(secondMetadata, JSON.stringify(item));
  }
  const catalog = f.reopen(),
    metadataBefore = [fs.readFileSync(f.metadata), fs.readFileSync(secondMetadata)],
    historicalBefore = fs.existsSync(historical) ? fs.readFileSync(historical) : undefined;
  const status = catalog.scopedSourceStatus(fingerprint, f.binding);
  expect([...status.reportIds].sort()).toEqual(["r42", "historical-r43"].sort());
  expect(status.state).toBe(variant === "scoped-valid" ? "verified" : "unverified");
  const batch = await (
    await createFolderScan(f.intake, (key: string) => catalog.scopedSourceStatus(key, f.binding))
  ).next();
  expect(batch.files).toEqual([]);
  expect(batch.unchanged).toBe(variant === "scoped-valid" ? 1 : 0);
  if (variant === "scoped-valid") expect(batch.issues).toEqual([]);
  else
    expect(batch.issues).toEqual([
      expect.objectContaining({
        code: "archive-integrity",
        reportIds: expect.arrayContaining(["r42", "historical-r43"]),
      }),
    ]);
  expect([fs.readFileSync(f.metadata), fs.readFileSync(secondMetadata)]).toEqual(metadataBefore);
  expect(fs.existsSync(historical) ? fs.readFileSync(historical) : undefined).toEqual(
    historicalBefore,
  );
  expect(fs.readFileSync(f.target)).toEqual(f.bytes);
  expect(fs.readFileSync(f.source)).toEqual(f.bytes);
});
it("does not combine identical bytes from a different unit and source path", async () => {
  const f = fixture(),
    otherSource = path.join(f.dir, "other-source.pdf"),
    otherCopy = path.join(path.dirname(f.target), "other-copy.pdf");
  fs.writeFileSync(otherSource, f.bytes);
  fs.writeFileSync(otherCopy, "");
  const fingerprint = sourceFingerprint(f.source, fs.statSync(f.source)),
    otherFingerprint = sourceFingerprint(otherSource, fs.statSync(otherSource));
  expect(otherFingerprint).not.toBe(fingerprint);
  const otherUnit = newUnit("Other Drive", "drive"),
    other = { ...f.report, id: "other-unit-r43" };
  f.catalog.save({
    reportId: other.id,
    report: other,
    target: otherCopy,
    bytes: f.bytes,
    source: otherFingerprint,
    binding: { sourceId: newSource(otherUnit, f.dir).id, unitId: otherUnit.id, bindingRevision: 1 },
  });
  const status = f.catalog.scopedSourceStatus(fingerprint, f.binding);
  expect(status).toMatchObject({ state: "verified", reportIds: ["r42"] });
  const batch = await (
    await createFolderScan(f.intake, (key: string) => f.catalog.scopedSourceStatus(key, f.binding))
  ).next();
  expect(batch.unchanged).toBe(1);
  expect(batch.issues).toEqual([]);
  expect(batch.files).toEqual([]);
  expect(fs.readFileSync(otherCopy)).toEqual(Buffer.alloc(0));
});
it("rechecks source containment before counting a formerly verified source unchanged", async () => {
  const f = fixture();
  const scan = await createFolderScan(f.intake, () => {
    fs.renameSync(f.source, f.source + ".original");
    fs.symlinkSync(f.target, f.source);
    return true;
  });
  const batch = await scan.next();
  expect(batch.unchanged).toBe(0);
  expect(batch.files).toEqual([]);
  expect(batch.issues).toEqual([expect.objectContaining({ code: "source-unsafe" })]);
  expect(fs.readFileSync(f.source + ".original")).toEqual(f.bytes);
});
it("rejects a rebound intake root without opening another units file", async () => {
  const f = fixture(),
    outside = path.join(f.dir, "unit-b");
  fs.mkdirSync(outside);
  const other = path.join(outside, "same.pdf");
  fs.writeFileSync(other, Buffer.from("%PDF SYNTHETIC UNIT B"));
  const scan = await createFolderScan(f.intake, () => false);
  fs.renameSync(f.intake, f.intake + ".original");
  fs.symlinkSync(outside, f.intake, "dir");
  const open = vi.spyOn(promises, "open"),
    batch = await scan.next();
  expect(open).not.toHaveBeenCalled();
  expect(batch.files).toEqual([]);
  expect(batch.issues).toEqual([expect.objectContaining({ code: "source-unsafe" })]);
  expect(fs.readFileSync(other).toString()).toBe("%PDF SYNTHETIC UNIT B");
  expect(fs.readFileSync(path.join(f.intake + ".original", "same.pdf"))).toEqual(f.bytes);
});
it("refuses uncertain native file identity rather than following a platform fallback", async () => {
  const f = fixture(),
    scan = await createFolderScan(f.intake, () => false),
    lstat = promises.lstat;
  vi.spyOn(promises, "lstat").mockImplementation((async (
    ...args: Parameters<typeof promises.lstat>
  ) => {
    const file = args[0];
    const stat = await lstat(...args);
    if (file === f.source) Object.assign(stat, { ino: 0 });
    return stat;
  }) as typeof promises.lstat);
  const open = vi.spyOn(promises, "open"),
    batch = await scan.next();
  expect(open).not.toHaveBeenCalled();
  expect(batch.files).toEqual([]);
  expect(batch.issues).toEqual([expect.objectContaining({ code: "source-unsafe" })]);
});
it.each(["pdf-link", "directory-link", "sibling-prefix", "hard-link"])(
  "does not deliver aliased intake content (%s)",
  async (kind) => {
    const f = fixture();
    fs.unlinkSync(f.source);
    const outside = path.join(f.dir, kind === "sibling-prefix" ? "intake2" : "other-unit");
    fs.mkdirSync(outside);
    const other = path.join(outside, "other.pdf");
    fs.writeFileSync(other, f.bytes);
    if (kind === "directory-link")
      fs.symlinkSync(outside, path.join(f.intake, "linked-directory"), "dir");
    else if (kind === "hard-link") fs.linkSync(other, f.source);
    else fs.symlinkSync(other, f.source);
    const batch = await (await createFolderScan(f.intake, () => false)).next();
    expect(batch.files).toEqual([]);
    expect(batch.unchanged).toBe(0);
    expect(batch.issues).toEqual([expect.objectContaining({ code: "source-unsafe" })]);
    expect(fs.readFileSync(other)).toEqual(f.bytes);
  },
);
it.each(["before-open", "after-open"])(
  "rejects a path swap %s before consuming content",
  async (when) => {
    const f = fixture(),
      outside = path.join(f.dir, "other-unit.pdf");
    fs.writeFileSync(outside, Buffer.from("%PDF OUTSIDE OTHER UNIT"));
    const scan = await createFolderScan(f.intake, () => false),
      originalOpen = promises.open;
    const reads = vi.fn();
    vi.spyOn(promises, "open").mockImplementation(
      async (...args: Parameters<typeof originalOpen>) => {
        if (args[0] !== f.source) return originalOpen(...args);
        if (when === "before-open") {
          fs.renameSync(f.source, f.source + ".original");
          fs.symlinkSync(outside, f.source);
        }
        const handle = await originalOpen(...args);
        const read = handle.read.bind(handle);
        handle.read = ((...input: Parameters<typeof handle.read>) => {
          reads();
          return read(...input);
        }) as typeof handle.read;
        if (when === "after-open") {
          fs.renameSync(f.source, f.source + ".original");
          fs.symlinkSync(outside, f.source);
        }
        return handle;
      },
    );
    const batch = await scan.next();
    expect(batch.files).toEqual([]);
    expect(batch.issues).toEqual([expect.objectContaining({ code: "source-unsafe" })]);
    expect(reads).not.toHaveBeenCalled();
    expect(fs.readFileSync(outside).toString()).toBe("%PDF OUTSIDE OTHER UNIT");
  },
);
