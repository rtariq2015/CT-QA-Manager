import { afterEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { newSource, newUnit } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { DEFAULT, normalizeConfig, type UnitConfig } from "./qa-settings";
import { nativeFolderHarness } from "@/test/native-folder-harness";

const { createCatalog, sourceFingerprint } = createRequire(import.meta.url)(
  "../../electron/catalog.cjs",
);
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A library as 5.8.20 left it: digest and source fingerprint, but no scanner folder link. */
function olderLibrary(count = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-older-"));
  folders.push(dir);
  const intake = path.join(dir, "intake"),
    library = path.join(dir, "library");
  fs.mkdirSync(intake);
  fs.mkdirSync(library);
  const unit = newUnit("Synthetic Drive", "drive"),
    source = newSource(unit, intake);
  const config: UnitConfig = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [source],
    assignments: {},
  });
  const writer = createCatalog(() => library);
  const reports = Array.from({ length: count }, (_, n) => {
    const name = `synthetic-${n}.pdf`,
      original = path.join(intake, name),
      copy = path.join(library, `saved-${n}.pdf`),
      bytes = Buffer.from(`%PDF SYNTHETIC OLDER REPORT ${n}`);
    fs.writeFileSync(original, bytes);
    fs.writeFileSync(copy, bytes);
    // 5.8.20 recorded no scanner identity on its reports.
    const { identity: _identity, ...parsed } = parseSiemensPages(
      [{ page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-15 07:05:14"] }],
      name,
      1,
    );
    const report = { ...parsed, id: `older-${n}`, printedStatus: "NOT OK" as const };
    writer.save({
      reportId: report.id,
      report,
      target: copy,
      bytes,
      source: sourceFingerprint(original, fs.statSync(original)),
    });
    const metadata = path.join(library, ".catalog", `${hash(report.id)}.json`);
    const {
      occurrences: _o,
      scopedSources: _s,
      ...older
    } = JSON.parse(fs.readFileSync(metadata, "utf8"));
    fs.writeFileSync(metadata, JSON.stringify(older));
    return { id: report.id, name, original, copy, bytes, metadata, older };
  });
  const scan = async (settings = config, folder = settings.sources[0]!) => {
    const catalog = createCatalog(() => library);
    const native = nativeFolderHarness(settings, catalog);
    return { ...(await run(native, folder)), catalog, again: () => run(native, folder) };
  };
  const run = async (native: ReturnType<typeof nativeFolderHarness>, folder: typeof source) => {
    const started = await native.start(folder);
    if (!started.ok) throw new Error("The synthetic scan did not start");
    const result = {
      files: [] as string[],
      /** Saved reports handed over because they name no scanner yet. */
      unplaced: [] as string[],
      issues: [] as { name: string; code: string; reason?: string }[],
      unchanged: 0,
      batches: 0,
    };
    for (let done = false; !done; result.batches++) {
      const batch = await native.next(started.id);
      for (const { name, savedReportId } of batch.files)
        if (savedReportId) result.unplaced.push(savedReportId);
        else result.files.push(name);
      result.issues.push(...(batch.issues ?? []));
      result.unchanged += batch.unchanged;
      done = batch.done;
    }
    native.end(started.id);
    return result;
  };
  const read = (item: { metadata: string }) => JSON.parse(fs.readFileSync(item.metadata, "utf8"));
  return { dir, intake, library, unit, source, config, reports, scan, read };
}

it("accepts every older report whose original and saved copy are identical", async () => {
  const f = olderLibrary(20);
  const first = await f.scan();
  expect(first).toMatchObject({ files: [], issues: [], unchanged: 0 });
  expect(first.unplaced.sort()).toEqual(f.reports.map((item) => item.id).sort());
  for (const item of f.reports) {
    const { occurrences, scopedSources, ...rest } = f.read(item);
    // Only where the PDF was seen is added. Report, printed result, path and digest are untouched.
    expect(rest).toEqual(item.older);
    expect(rest.report).toMatchObject({ printedStatus: "NOT OK" });
    expect(rest.report).not.toHaveProperty("identity");
    expect(occurrences).toEqual([
      {
        source: Object.values(item.older.sources)[0],
        sourceId: f.source.id,
        unitId: f.unit.id,
        bindingRevision: 1,
        relativePath: item.name,
      },
    ]);
    expect(scopedSources).toHaveLength(1);
    expect(fs.readFileSync(item.original)).toEqual(item.bytes);
    expect(fs.readFileSync(item.copy)).toEqual(item.bytes);
  }
  expect(fs.readdirSync(f.library).sort()).toEqual(
    [".catalog", ...f.reports.map((item) => path.basename(item.copy))].sort(),
  );
  // The link is saved, so later scans need no further comparison of the originals.
  const before = f.reports.map((item) => fs.readFileSync(item.metadata, "utf8"));
  const next = await f.scan();
  expect(next).toMatchObject({ files: [], issues: [], unchanged: 0 });
  expect(next.unplaced).toHaveLength(20);
  // One that could not be placed is not read again until the next start.
  expect(await next.again()).toMatchObject({ files: [], issues: [], unplaced: [], unchanged: 20 });
  expect(f.reports.map((item) => fs.readFileSync(item.metadata, "utf8"))).toEqual(before);
});

it("accepts an identical older report after its original was touched or moved", async () => {
  const f = olderLibrary(2);
  fs.utimesSync(f.reports[0]!.original, new Date(), new Date(Date.now() + 5000));
  fs.mkdirSync(path.join(f.intake, "2026"));
  fs.renameSync(f.reports[1]!.original, path.join(f.intake, "2026", f.reports[1]!.name));
  expect(await f.scan()).toMatchObject({
    files: [],
    issues: [],
    unplaced: expect.arrayContaining(["older-0", "older-1"]),
  });
  expect(f.read(f.reports[1]!).occurrences[0].relativePath).toBe(
    path.join("2026", f.reports[1]!.name),
  );
});

it("accepts a newer report again after its folder setting changed but its scanner did not", async () => {
  const f = olderLibrary();
  const item = f.reports[0]!;
  expect((await f.scan()).unplaced).toEqual([item.id]);
  const revised = {
    ...f.config,
    sources: f.config.sources.map((source) => ({ ...source, bindingRevision: 2 })),
  };
  expect(await f.scan(revised)).toMatchObject({ issues: [], unplaced: [item.id] });
  expect(f.read(item).occurrences).toHaveLength(2);
  expect(f.read(item).report).toEqual(item.older.report);
});

type Fixture = ReturnType<typeof olderLibrary>;
const damage: Record<string, [string, (f: Fixture) => UnitConfig | void]> = {
  "the saved copy is missing": ["archive-unavailable", (f) => fs.rmSync(f.reports[0]!.copy)],
  "the saved copy was altered": [
    "archive-content-unverified",
    (f) => fs.writeFileSync(f.reports[0]!.copy, Buffer.alloc(f.reports[0]!.bytes.length, 88)),
  ],
  "the record has no digest": [
    "archive-digest-unavailable",
    (f) => {
      const { digest: _digest, ...rest } = f.reports[0]!.older;
      fs.writeFileSync(f.reports[0]!.metadata, JSON.stringify(rest));
    },
  ],
  "the original is a different PDF with the same size and times": [
    "source-differs",
    (f) => {
      const item = f.reports[0]!;
      fs.writeFileSync(item.original, Buffer.alloc(item.bytes.length, 65));
      const source = sourceFingerprint(item.original, fs.statSync(item.original));
      fs.writeFileSync(
        item.metadata,
        JSON.stringify({ ...item.older, sources: { [source.slice(0, 64)]: source } }),
      );
    },
  ],
  "the folder belongs to another scanner model": [
    "another-scanner",
    (f) => ({
      ...f.config,
      units: f.config.units.map((u) => ({ ...u, model: "edge" as const })),
      sources: f.config.sources.map((s) => ({ ...s, scanner: "edge" as const })),
    }),
  ],
  "the report is assigned to another scanner": [
    "another-scanner",
    (f) => {
      const other = newUnit("Second Synthetic Drive", "drive");
      return {
        ...f.config,
        units: [...f.config.units, other],
        assignments: {
          [f.reports[0]!.id]: { unitId: other.id, model: "drive" as const, basis: "operator" },
        },
      };
    },
  ],
  "the PDF was already seen in another scanner's folder": [
    "another-scanner",
    (f) => {
      const item = f.reports[0]!,
        other = newUnit("Second Synthetic Drive", "drive");
      createCatalog(() => f.library).save({
        reportId: item.id,
        target: item.copy,
        bytes: item.bytes,
        source: Object.values(item.older.sources)[0],
        binding: { sourceId: newSource(other, f.dir).id, unitId: other.id, bindingRevision: 1 },
      });
    },
  ],
  "the scanner's model is not confirmed yet": [
    "scanner-unconfirmed",
    (f) => ({ ...f.config, units: f.config.units.map((u) => ({ ...u, provisional: true })) }),
  ],
};
it.each(Object.keys(damage))("still refuses, and changes nothing, when %s", async (name) => {
  const f = olderLibrary(),
    item = f.reports[0]!,
    [reason, change] = damage[name]!;
  const config = change(f) ?? f.config;
  const before = fs.readFileSync(item.metadata, "utf8"),
    original = fs.readFileSync(item.original),
    copy = fs.existsSync(item.copy) ? fs.readFileSync(item.copy) : undefined;
  const result = await f.scan(config);
  expect(result).toMatchObject({ files: [], unchanged: 0 });
  expect(result.issues).toEqual([
    expect.objectContaining({ name: item.name, code: "archive-integrity", reason }),
  ]);
  expect(fs.readFileSync(item.metadata, "utf8")).toBe(before);
  expect(fs.readFileSync(item.original)).toEqual(original);
  expect(fs.existsSync(item.copy) ? fs.readFileSync(item.copy) : undefined).toEqual(copy);
});

it("checks every older record of one PDF before linking any of them", async () => {
  const f = olderLibrary(),
    item = f.reports[0]!,
    twin = { ...item.older, report: { ...item.older.report, id: "older-twin" }, path: "twin.pdf" },
    twinMetadata = path.join(f.library, ".catalog", `${hash("older-twin")}.json`);
  fs.writeFileSync(path.join(f.library, "twin.pdf"), "damaged");
  fs.writeFileSync(twinMetadata, JSON.stringify(twin));
  const before = [item.metadata, twinMetadata].map((file) => fs.readFileSync(file, "utf8"));
  expect((await f.scan()).issues).toEqual([
    expect.objectContaining({ code: "archive-integrity", reason: "archive-content-unverified" }),
  ]);
  expect([item.metadata, twinMetadata].map((file) => fs.readFileSync(file, "utf8"))).toEqual(
    before,
  );
  fs.writeFileSync(path.join(f.library, "twin.pdf"), item.bytes);
  expect(await f.scan()).toMatchObject({ issues: [], unchanged: 1 });
});

it("sends a genuinely new PDF to the ordinary import", async () => {
  const f = olderLibrary();
  fs.writeFileSync(path.join(f.intake, "new.pdf"), "%PDF SYNTHETIC NEW REPORT");
  expect(await f.scan()).toMatchObject({
    files: ["new.pdf"],
    issues: [],
    unplaced: ["older-0"],
  });
});

it("does not offer a saved report that already has a scanner or an unclear one", async () => {
  const f = olderLibrary(),
    item = f.reports[0]!;
  await f.scan();
  const linked = f.read(item);
  for (const identity of [
    { state: "assigned", unitId: f.unit.id, archiveRoot: f.unit.archiveRoot, printed: [] },
    { state: "conflict", printed: [] },
  ]) {
    fs.writeFileSync(
      item.metadata,
      JSON.stringify({ ...linked, report: { ...linked.report, identity } }),
    );
    expect(await f.scan()).toMatchObject({ files: [], issues: [], unplaced: [], unchanged: 1 });
  }
  fs.writeFileSync(item.metadata, JSON.stringify(linked));
  const decided = {
    ...f.config,
    assignments: {
      [item.id]: { unitId: f.unit.id, model: "drive" as const, basis: "operator" as const },
    },
  };
  expect(await f.scan(decided)).toMatchObject({ unplaced: [], unchanged: 1 });
});

it("lists only the saved copies of one PDF when asked by content", () => {
  const f = olderLibrary(3),
    catalog = createCatalog(() => f.library),
    ids = (digest?: string) =>
      (catalog.reports("ctqa://app/", digest) as { id: string }[]).map(({ id }) => id).sort();
  expect(ids()).toEqual(["older-0", "older-1", "older-2"]);
  expect(ids(hash(f.reports[1]!.bytes))).toEqual(["older-1"]);
  expect(ids(hash("%PDF SYNTHETIC NOT SAVED"))).toEqual([]);
});

it("checks each saved report's identity evidence once, and again only when it is replaced", () => {
  const f = olderLibrary(3),
    catalog = createCatalog(() => f.library),
    checked: string[] = [];
  const check = () =>
    catalog.checkIdentities((_identity: unknown, scanner: string, pages: number) =>
      checked.push(`${scanner} ${pages}`),
    );
  check();
  check();
  expect(checked).toHaveLength(3);
  const item = f.reports[0]!;
  catalog.save({
    reportId: item.id,
    report: { ...item.older.report, pages: 9 },
    target: item.copy,
    bytes: item.bytes,
  });
  check();
  expect(checked.slice(3)).toEqual(["drive 9"]);
  const refuse = () => {
    throw new Error("invalid identity evidence");
  };
  const reopened = createCatalog(() => f.library);
  expect(() => reopened.checkIdentities(refuse)).toThrow("invalid identity evidence");
  // A refused report is not treated as checked.
  expect(() => reopened.checkIdentities(refuse)).toThrow("invalid identity evidence");
});
