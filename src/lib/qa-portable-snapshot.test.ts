import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { createHash, webcrypto } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import * as sharedSnapshot from "../../electron/portable-snapshot-validation.mjs";
import {
  validatePortableSnapshot,
  planPortableRestore,
  readSnapshotPayload,
  disposePortableSnapshot,
  SnapshotError,
  SNAPSHOT_LIMITS,
  type PortableSnapshotManifest,
  type PayloadInput,
  type SnapshotInboxEntry,
} from "./qa-portable-snapshot";
import {
  parseSnapshotManifest,
  boundedSnapshotJson,
  snapshotRelativePath,
  snapshotPathsUnique,
} from "../../electron/portable-snapshot-schema.mjs";
import { sha256, toSettingsJson, fromSettingsJson } from "../../electron/unit-schema.mjs";
import { normalizeConfig, type ScannerUnit } from "./qa-settings";
import { newUnit, newSource } from "./qa-identity";
import { parseSiemensPages, type PdfTextPage } from "./qa-parser";
import { makeBackup, parseBackup } from "./qa-backup";
import { writePortableZip, readPortableZip } from "./qa-portable-zip";
const require = createRequire(import.meta.url);
const { createCatalog, sourceFingerprint } = require("../../electron/catalog.cjs");
const { createInboxStore } = require("../../electron/inbox.cjs");
const roots: string[] = [];
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const emptyTarget = JSON.stringify({ settings: null, reports: [], members: [] });
it("direct MJS and TS compatibility exports share one authentic ownership map in both directions", async () => {
  expect(sharedSnapshot.validatePortableSnapshot).toBe(validatePortableSnapshot);
  expect(sharedSnapshot.readSnapshotPayload).toBe(readSnapshotPayload);
  expect(sharedSnapshot.disposePortableSnapshot).toBe(disposePortableSnapshot);
  const f = fixture();
  const throughTs = await validated(f);
  const name = f.inventory[0]!.name;
  try {
    expect(sharedSnapshot.portableSnapshotStatus(throughTs).blockers).toEqual([]);
    expect(sharedSnapshot.readSnapshotPayload(throughTs, name)).toEqual(
      readSnapshotPayload(throughTs, name),
    );
    expect(sharedSnapshot.planPortableRestore(throughTs, emptyTarget)).toEqual(
      planPortableRestore(throughTs, emptyTarget),
    );
    expect(() => sharedSnapshot.portableSnapshotStatus({ ...throughTs })).toThrow(
      "VALIDATION_REQUIRED",
    );
  } finally {
    sharedSnapshot.disposePortableSnapshot(throughTs);
  }
  expect(() => readSnapshotPayload(throughTs, name)).toThrow("VALIDATION_REQUIRED");
  const throughMjs = await sharedSnapshot.validatePortableSnapshot(
    JSON.stringify(f.manifest),
    f.inventory,
  );
  try {
    expect(readSnapshotPayload(throughMjs, name)).toEqual(
      sharedSnapshot.readSnapshotPayload(throughMjs, name),
    );
    expect(planPortableRestore(throughMjs, emptyTarget).eligible).toBe(true);
  } finally {
    disposePortableSnapshot(throughMjs);
  }
  expect(() => sharedSnapshot.portableSnapshotStatus(throughMjs)).toThrow("VALIDATION_REQUIRED");
});
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("NETWORK_FORBIDDEN");
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
// ASCII-only fabricated multipage PDF with an actual page tree and exact xref offsets.
function pdf(pages: PdfTextPage[]): Uint8Array<ArrayBuffer> {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, page] of pages.entries()) {
    const stream = `BT /F1 8 Tf 30 740 Td ${page.lines.map((line, j) => `${j ? "0 -12 Td " : ""}(${line.replace(/[\\()]/g, "\\$&")}) Tj`).join(" ")} ET\n`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    );
  }
  let text = "%PDF-1.4\n",
    xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    xref += `${String(text.length).padStart(10, "0")} 00000 n \n`;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const offset = text.length;
  return new TextEncoder().encode(
    text +
      xref +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  );
}
function fixture() {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqa-R1A-synthetic-"));
  roots.push(root);
  const units = [
    newUnit("Same", "drive", "", { location: "Bay" }),
    newUnit("Xcite", "xcite", "", { location: "" }),
    newUnit("Same", "drive", "", { location: "Bay" }),
  ];
  const sources = units.map((u, i) => newSource(u, `C:\\fabricated\\Intake-${i}`));
  const config = normalizeConfig({
    schemaVersion: 3,
    units,
    sources,
    assignments: {},
    identifierMappings: [],
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
  const settings = {
    ...config,
    sources: config.sources.map(
      ({ path: _path, user: _user, credentialTarget: _credential, ...s }) => s,
    ),
  };
  const manifest: PortableSnapshotManifest = {
    kind: "ctqa-portable-snapshot",
    version: 1,
    createdAt: "2026-12-16T00:00:00.000Z",
    app: { id: "ctqa-manager", settingsSchema: 3, catalogVersion: 1, parserRevision: 2 },
    completeness: "complete",
    settings,
    locationHints: sources.map((s) => ({ sourceId: s.id!, path: s.path, disposition: "inactive" })),
    catalog: [],
    filings: [],
    inbox: [],
    history: { coverage: "current-session-only", entries: [] },
    members: [],
  };
  const inventory: PayloadInput[] = [];
  const add = (
    name: string,
    kind: PortableSnapshotManifest["members"][number]["kind"],
    bytes: Uint8Array,
  ) => {
    manifest.members.push({ name, kind, byteLength: bytes.length, sha256: hash(bytes) });
    inventory.push({ name, bytes: new Uint8Array(bytes) });
    return name;
  };
  const pages: PdfTextPage[][] = [
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM Drive",
          "Software Version syngo CT VB30A",
          "2026-11-01 07:00:00",
        ],
      },
      { page: 2, lines: ["1. Quality Daily Noise NOT OK....3"] },
      {
        page: 3,
        lines: [
          "1. Quality Daily Noise",
          "Test: Body mode",
          "Voltage 120 kV",
          "Kernel Br40",
          "Last IEC Constancy Reference measurement: 2026-01-01",
          "Results for System A",
          "Slice 1 11 HU (5)",
          "Tolerance 0 ... 10 HU",
        ],
      },
    ],
    [
      {
        page: 1,
        lines: [
          "SOMATOM X.cite",
          "Daily QA",
          "Example Imaging Center | SOMATOM X.cite | Serial Number: 123456 | Customer ID: 7890",
        ],
      },
      { page: 2, lines: ["Summary", "Noise (IEC Constancy) 11/01/2026 6:17:02 AM Not OK"] },
      {
        page: 3,
        lines: [
          "2 Noise (IEC Constancy)",
          "2.1.1 Typical Body Mode",
          "Voltage 120 kV",
          "Kernel Br40",
          "Slice Results for System A [HU] Status",
          "Tolerance: 6.83 ... 9.25",
          "6 10.21 Out Tol.",
        ],
      },
    ],
  ];
  const catalog = createCatalog(() => root);
  for (let i = 0; i < 2; i++) {
    const bytes = pdf(pages[i]!),
      parsed = parseSiemensPages(pages[i]!, "original-name.pdf", bytes.length / 1024),
      unit = units[i]!,
      source = sources[i]!;
    const report = {
      ...parsed,
      id: i === 0 ? "__proto__" : "legacy-xcite",
      parserRevision: 2,
      contentDigest: hash(bytes),
      identity: {
        ...parsed.identity!,
        state: "assigned" as const,
        unitId: unit.id,
        archiveRoot: unit.archiveRoot,
        basis: "operator" as const,
      },
      originalUrl: "blob:excluded-native-session",
    };
    const target = path.join(root, unit.archiveRoot, "2026", "11", "Daily_QA", `record-${i}.pdf`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    const fingerprint = sourceFingerprint(target, fs.statSync(target));
    catalog.save({
      reportId: report.id,
      report,
      target,
      bytes,
      source: fingerprint,
      binding: {
        sourceId: source.id,
        unitId: unit.id,
        bindingRevision: source.bindingRevision,
        relativePath: "original-name.pdf",
      },
    });
    const record = JSON.parse(
      fs.readFileSync(path.join(root, ".catalog", sha256(report.id) + ".json"), "utf8"),
    );
    const destination = `${unit.archiveRoot}/2026/11/Daily_QA/record-${i}.pdf`;
    manifest.catalog.push({
      key: sha256(report.id),
      record,
      pathDisposition: "inactive-history",
      destination,
      payload: add(`payloads/report-${i}.pdf`, "report-pdf", bytes),
    });
    manifest.filings.push({
      reportId: report.id,
      type: i === 0 ? "Monthly" : "Other",
      sha256: hash(bytes),
      byteLength: bytes.length,
    });
    manifest.history.entries.push({
      id: report.id,
      type: i === 0 ? "Monthly" : "Other",
      previous: "Daily",
      at: 1797379200000 + i,
      batchId: 17,
    });
  }
  fs.writeFileSync(path.join(root, "source-sentinel.bin"), "ORIGINAL_UNTOUCHED");
  return { root, units, sources, config, manifest, inventory, add, catalog };
}
function tree(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const p = path.join(e.parentPath, e.name);
      return path.relative(root, p) + ":" + hash(fs.readFileSync(p));
    })
    .sort();
}
function addInbox(f: ReturnType<typeof fixture>) {
  const root = path.join(f.root, "fabricated-inbox"),
    store = createInboxStore(() => root),
    entries = [];
  for (const [i, ack] of (["none", "legacy-reviewed", "sidecar"] as const).entries()) {
    const bytes = new Uint8Array([0, 255, i + 1, 40, 90]),
      saved = store.save(`failed-${i}.pdf`, "invalid-pdf", bytes, {
        sourceId: f.sources[0]!.id,
        unitId: f.units[0]!.id,
        bindingRevision: 1,
        relativePath: `failed-${i}.pdf`,
      });
    const file = path.join(root, saved.id + ".json");
    if (ack === "legacy-reviewed") {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      data.reviewed = true;
      fs.writeFileSync(file, JSON.stringify(data));
    }
    if (ack === "sidecar") store.review(saved.id, saved.inboxToken);
    const artifacts: SnapshotInboxEntry["artifacts"] = [
      {
        role: "metadata",
        originalName: saved.id + ".json",
        status: "present",
        member: f.add(`inbox/${i}.json`, "inbox-metadata", fs.readFileSync(file)),
      },
      {
        role: "pdf",
        originalName: saved.id + ".pdf",
        status: "present",
        member: f.add(`inbox/${i}.pdf`, "inbox-pdf", bytes),
      },
    ];
    if (ack === "sidecar") {
      const ackNames = fs.readdirSync(path.join(root, ".recovery-acks"));
      const found = ackNames.find(
        (n) =>
          JSON.parse(fs.readFileSync(path.join(root, ".recovery-acks", n), "utf8")).id === saved.id,
      )!;
      artifacts.push({
        role: "ack",
        originalName: ".recovery-acks/" + found,
        status: "present",
        member: f.add(
          `inbox/${i}.ack.json`,
          "inbox-ack",
          fs.readFileSync(path.join(root, ".recovery-acks", found)),
        ),
      });
    }
    const descriptor: SnapshotInboxEntry = {
      id: saved.id,
      state: "valid",
      artifacts,
      acknowledgement: ack,
    };
    entries.push(descriptor);
    f.manifest.inbox.push(descriptor);
  }
  return { store, entries };
}
async function validated(f: ReturnType<typeof fixture>) {
  return validatePortableSnapshot(JSON.stringify(f.manifest), f.inventory);
}
function blocked(plan: ReturnType<typeof planPortableRestore>, code: string) {
  expect(plan.eligible).toBe(false);
  expect([...plan.blockers, ...plan.conflicts].some((b) => b.code === code)).toBe(true);
  expect(plan.restored).toBe(false);
  expect(plan.mutations).toBe(0);
  expect(plan.files).toHaveLength(0);
}
function legacyInbox(
  f: ReturnType<typeof fixture>,
  supplied: boolean,
  revision: unknown,
  reviewed: boolean,
) {
  const root = path.join(f.root, "legacy-inbox"),
    bytes = new Uint8Array([0, 255, 20, 42]),
    id = hash(bytes);
  fs.mkdirSync(root);
  const binding: Record<string, unknown> = {};
  if (supplied) binding["bindingRevision"] = revision;
  const raw = encode({
    id,
    fileName: "legacy-failed.pdf",
    code: "invalid-pdf",
    at: "2026-12-16T00:00:00.000Z",
    archived: true,
    reviewed,
    binding,
  });
  fs.writeFileSync(path.join(root, id + ".json"), raw);
  fs.writeFileSync(path.join(root, id + ".pdf"), bytes);
  const entry: SnapshotInboxEntry = {
    id,
    state: "valid",
    acknowledgement: reviewed ? "legacy-reviewed" : "none",
    artifacts: [
      {
        role: "metadata",
        originalName: id + ".json",
        status: "present",
        member: f.add("legacy/metadata.json", "inbox-metadata", raw),
      },
      {
        role: "pdf",
        originalName: id + ".pdf",
        status: "present",
        member: f.add("legacy/failed.pdf", "inbox-pdf", bytes),
      },
    ],
  };
  f.manifest.inbox.push(entry);
  return { entry, raw, store: createInboxStore(() => root) };
}

describe("portable snapshot validation and planning only", () => {
  it("roundtrips current actual catalog/config/report and all retained Inbox states without writes, clinical changes or live Undo", async () => {
    const f = fixture(),
      inbox = addInbox(f),
      beforeTree = tree(f.root),
      before = JSON.stringify(f.manifest);
    expect(inbox.store.list()).toHaveLength(1);
    expect(f.manifest.inbox).toHaveLength(3);
    const result = await validated(f),
      plan = planPortableRestore(result, emptyTarget);
    expect(JSON.stringify(result.manifest)).toBe(before);
    expect(result.verification).toBe("sha256-integrity-only");
    expect(result.manifestSha256).toBe(hash(before));
    expect(plan).toMatchObject({
      kind: "ctqa-restore-plan",
      eligible: true,
      restored: false,
      mutations: 0,
      requiresEngineVerification: true,
      permissionsGranted: false,
      historyDisposition: "provenance-only",
    });
    expect(plan.requiredRebinding.map((b) => [b.sourceId, b.bindingRevision])).toEqual(
      f.sources.map((s) => [s.id, s.bindingRevision]),
    );
    expect(plan.files).toHaveLength(2);
    expect(plan.files[0]?.reportId).toBe("__proto__");
    for (const item of f.inventory)
      expect(Array.from(readSnapshotPayload(result, item.name))).toEqual(Array.from(item.bytes));
    expect(result.manifest.catalog.map((c) => c.record.report.printedStatus)).toEqual([
      "NOT OK",
      "NOT OK",
    ]);
    expect(result.manifest.catalog[0]?.record.report.measurements[0]).toMatchObject({
      value: 11,
      baseline: 5,
      lower: 0,
      upper: 10,
      referenceDate: "2026-01-01",
      referenceTest: false,
    });
    expect(result.manifest.filings[0]?.reportId).toBe("__proto__");
    expect(result.manifest.history.entries[0]?.batchId).toBe(17);
    expect(tree(f.root)).toEqual(beforeTree);
    const compatible = fromSettingsJson(
      toSettingsJson({
        ...f.manifest.settings,
        sources: f.manifest.settings.sources.map((s) => ({ ...s, path: "" })),
      }),
    );
    expect((compatible as typeof f.config).units).toEqual(f.config.units);
  });
  it("retains exact malicious/absolute/backslash path hints as inactive data independently of safe future destinations", async () => {
    const f = fixture();
    f.manifest.catalog[0]!.record.path = "C:\\Legacy\\Unit-old\\original.pdf";
    f.manifest.catalog[1]!.record.path = "/outside/library/../../untrusted.pdf";
    f.manifest.locationHints[0]!.path = "../../not-an-access-grant";
    const before = JSON.stringify(f.manifest),
      v = await validated(f),
      p = planPortableRestore(v, emptyTarget);
    expect(JSON.stringify(v.manifest)).toBe(before);
    expect(p.eligible).toBe(true);
    expect(p.permissionsGranted).toBe(false);
    expect(
      p.files.every(
        (file) =>
          !file.destination.includes("Legacy") &&
          !file.destination.includes("outside") &&
          !file.destination.includes(".."),
      ),
    ).toBe(true);
    expect(p.requiredRebinding).toHaveLength(3);
    expect(f.manifest.settings.sources.map((s) => s.bindingRevision)).toEqual([1, 1, 1]);
  });
  it("shares bytes without merging same-name physical units, raw IDs, occurrences or filings", async () => {
    const f = fixture(),
      original = f.manifest.catalog[0]!,
      unit = f.units[2]!,
      source = f.sources[2]!;
    const c = clone(original);
    c.record.report.id = "same-bytes-other-unit";
    c.key = sha256(c.record.report.id);
    c.record.report.identity = {
      ...c.record.report.identity!,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
    };
    c.record.occurrences = c.record.occurrences!.map((o) => ({
      ...o,
      sourceId: source.id!,
      unitId: unit.id,
    }));
    c.record.scopedSources = c.record.occurrences.map((o) =>
      sha256(JSON.stringify([o.sourceId, o.unitId, o.bindingRevision, o.source])),
    );
    c.destination = `${unit.archiveRoot}/2026/11/Daily_QA/distinct.pdf`;
    f.manifest.catalog.push(c);
    f.manifest.filings.push({
      ...f.manifest.filings[0]!,
      reportId: c.record.report.id,
      type: "Other",
    });
    const v = await validated(f),
      p = planPortableRestore(v, emptyTarget);
    expect(p.eligible).toBe(true);
    expect(v.manifest.catalog).toHaveLength(3);
    expect(v.manifest.members.filter((m) => m.kind === "report-pdf")).toHaveLength(2);
    expect(v.manifest.catalog[2]?.record.occurrences?.[0]?.unitId).toBe(unit.id);
    expect(v.manifest.filings.map((x) => x.type)).toEqual(["Monthly", "Other", "Other"]);
    // Exercise the same-byte, distinct physical-report graph through the ZIP boundary too.
    const archive = await writePortableZip(v);
    let reread: Awaited<ReturnType<typeof readPortableZip>> | undefined;
    try {
      reread = await readPortableZip(archive.bytes);
      expect(reread.manifest).toEqual(v.manifest);
      expect(reread.manifest.catalog).toHaveLength(3);
      expect(reread.manifest.members.filter((m) => m.kind === "report-pdf")).toHaveLength(2);
      expect(readSnapshotPayload(reread, c.payload)).toEqual(
        readSnapshotPayload(v, original.payload),
      );
    } finally {
      if (reread) disposePortableSnapshot(reread);
      disposePortableSnapshot(archive.snapshot);
      disposePortableSnapshot(v);
    }
  });
  it("preserves explicit assignment and mapping history and refuses a conflicting mapping or populated merge", async () => {
    const f = fixture(),
      unit = f.units[0]!,
      other = f.units[2]!;
    const mapping = {
      id: "mapping-" + hash("first"),
      revision: 1,
      unitId: unit.id,
      model: "drive" as const,
      kind: "serial" as const,
      value: "001-A",
      status: "retired" as const,
      provenance: { kind: "legacy-configured" as const },
    };
    f.manifest.settings.identifierMappings = [
      mapping,
      {
        ...mapping,
        id: "mapping-" + hash("second"),
        revision: 2,
        status: "active",
        provenance: { kind: "operator-entered", confirmedAt: "2026-12-15T00:00:00.000Z" },
      },
    ];
    Object.defineProperty(f.manifest.settings.assignments, "__proto__", {
      value: { unitId: unit.id, model: "drive", basis: "operator" },
      enumerable: true,
    });
    const v = await validated(f);
    expect(v.manifest.settings.identifierMappings).toEqual(f.manifest.settings.identifierMappings);
    expect(Object.hasOwn(v.manifest.settings.assignments, "__proto__")).toBe(true);
    blocked(
      planPortableRestore(
        v,
        JSON.stringify({
          settings: null,
          reports: [{ reportId: "__proto__", sha256: "0".repeat(64) }],
          members: [],
        }),
      ),
      "report-id-byte-conflict",
    );
    const target = clone(f.manifest.settings);
    target.units[0]!.name = "Conflicting metadata";
    blocked(
      planPortableRestore(v, JSON.stringify({ settings: target, reports: [], members: [] })),
      "unit-identity-conflict",
    );
    f.manifest.settings.identifierMappings.push({
      ...mapping,
      id: "mapping-" + hash("third"),
      revision: 1,
      unitId: other.id,
      status: "active",
    });
    blocked(planPortableRestore(await validated(f), emptyTarget), "mapping-ambiguity");
  });
  it.each(["partial", "damaged", "unverifiable", "orphan"] as const)(
    "retains %s Inbox evidence as ineligible without acknowledging or repairing it",
    async (state) => {
      const f = fixture();
      f.manifest.completeness = "incomplete";
      const raw = encode({ unknown: "retained corrupt artifact", reviewed: true }),
        member = f.add("inbox/damaged.json", "inbox-metadata", raw);
      f.manifest.inbox.push({
        id: "recovery-" + hash("orphan"),
        state,
        artifacts: [
          {
            role: "metadata",
            originalName: "../../legacy-evidence-only.json",
            status: "present",
            member,
          },
          { role: "pdf", originalName: "missing.pdf", status: "missing" },
        ],
        acknowledgement: "unverifiable",
      });
      const v = await validated(f);
      expect(Array.from(readSnapshotPayload(v, member))).toEqual(Array.from(raw));
      blocked(planPortableRestore(v, emptyTarget), "inbox-recovery-required");
    },
  );
  it("does not let malformed reviewed status or changed sidecar evidence suppress unknown damage", async () => {
    const f = fixture(),
      { entries } = addInbox(f),
      entry = entries[1]!,
      a = entry.artifacts.find((x) => x.role === "metadata")!,
      item = f.inventory.find((x) => x.name === a.member)!;
    const data = JSON.parse(new TextDecoder().decode(item.bytes));
    data.reviewed = "true";
    item.bytes = encode(data);
    const descriptor = f.manifest.members.find((x) => x.name === item.name)!;
    descriptor.byteLength = item.bytes.length;
    descriptor.sha256 = hash(item.bytes);
    await expect(validated(f)).rejects.toBeInstanceOf(SnapshotError);
    const g = fixture(),
      side = addInbox(g).entries[2]!,
      ack = g.inventory.find(
        (x) => x.name === side.artifacts.find((x) => x.role === "ack")!.member,
      )!;
    const changed = JSON.parse(new TextDecoder().decode(ack.bytes));
    changed.token = "0".repeat(64);
    ack.bytes = encode(changed);
    Object.assign(
      g.manifest.members.find((x) => x.name === ack.name)!,
      { byteLength: ack.bytes.length, sha256: hash(ack.bytes) },
    );
    await expect(validated(g)).rejects.toBeInstanceOf(SnapshotError);
  });
  it("owns exact supplied byte copies before await and never accepts forged verification or mutable readback", async () => {
    const f = fixture(),
      before = f.inventory.map((x) => x.bytes.slice()),
      real = crypto.subtle.digest.bind(crypto.subtle);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    vi.stubGlobal("crypto", {
      subtle: {
        digest: vi.fn(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
          if (first) {
            first = false;
            await gate;
          }
          return real(algorithm, data);
        }),
      },
    });
    const pending = validated(f);
    try {
      f.inventory[0]!.bytes.fill(0);
      f.inventory.reverse();
      release();
      const v = await pending;
      expect(Array.from(readSnapshotPayload(v, "payloads/report-0.pdf"))).toEqual(
        Array.from(before[0]!),
      );
      const copy = readSnapshotPayload(v, "payloads/report-0.pdf");
      copy.fill(0);
      expect(Array.from(readSnapshotPayload(v, "payloads/report-0.pdf"))).toEqual(
        Array.from(before[0]!),
      );
      expect(Object.isFrozen(v.manifest.settings.units[0])).toBe(true);
      expect(() => planPortableRestore({ ...v }, emptyTarget)).toThrow(SnapshotError);
    } finally {
      release();
      await pending.catch(() => {});
    }
  });
});

describe("whole validation refusal", () => {
  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "1", null, false, ""])(
    "rejects legacy Inbox revision %s even without a sourceId or with reviewed true",
    async (revision) => {
      for (const reviewed of [false, true]) {
        const f = fixture(),
          legacy = legacyInbox(f, true, revision, reviewed),
          before = JSON.stringify(f.manifest),
          beforeTree = tree(f.root);
        const visible = legacy.store.list();
        expect(visible).toHaveLength(1);
        expect(visible[0]?.code).toBe("inbox-recovery");
        await expect(validated(f)).rejects.toBeInstanceOf(SnapshotError);
        expect(JSON.stringify(f.manifest)).toBe(before);
        expect(tree(f.root)).toEqual(beforeTree);
        legacy.entry.state = "damaged";
        legacy.entry.acknowledgement = "unverifiable";
        f.manifest.completeness = "incomplete";
        const retained = await validated(f);
        blocked(planPortableRestore(retained, emptyTarget), "inbox-recovery-required");
        expect(Array.from(readSnapshotPayload(retained, "legacy/metadata.json"))).toEqual(
          Array.from(legacy.raw),
        );
      }
    },
  );
  it("retains native-compatible legacy Inbox positive or absent revisions and exact reviewed flags", async () => {
    for (const [supplied, revision] of [
      [false, undefined],
      [true, 1],
      [true, Number.MAX_SAFE_INTEGER],
    ] as const)
      for (const reviewed of [false, true]) {
        const f = fixture(),
          legacy = legacyInbox(f, supplied, revision, reviewed),
          before = JSON.stringify(f.manifest);
        expect(legacy.store.list()).toHaveLength(reviewed ? 0 : 1);
        const value = await validated(f);
        expect(planPortableRestore(value, emptyTarget).eligible).toBe(true);
        expect(JSON.stringify(value.manifest)).toBe(before);
        expect(Array.from(readSnapshotPayload(value, "legacy/metadata.json"))).toEqual(
          Array.from(legacy.raw),
        );
      }
  });
  it("checks all component ancestors despite interleaved siblings, ordering, case and depth in members and destinations", () => {
    const f = fixture(),
      original = f.manifest.catalog[0]!,
      root = f.units[0]!.archiveRoot;
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const paths of [
      ["a.pdf", "a.pdf-.pdf", "a.pdf/b.pdf"],
      ["A.PDF", "a.pdf-.pdf", "a.pdf/deep/b.pdf"],
      ["deep/a.pdf", "deep/a.pdf-.pdf", "deep/a.pdf/more/b.pdf"],
    ]) {
      for (const order of orders) {
        const ordered = order.map((i) => paths[i]!);
        expect(() => snapshotPathsUnique(ordered)).toThrow(SnapshotError);
        const m = clone(f.manifest);
        const additions = ordered.map((destination, i) => {
          const c = clone(original);
          c.record.report.id = `path-record-${i}`;
          c.key = sha256(c.record.report.id);
          c.record.sources = {};
          c.record.occurrences = [];
          c.record.scopedSources = [];
          c.destination = `${root}/${destination}`;
          return c;
        });
        m.catalog.push(...additions);
        expect(() => parseSnapshotManifest(JSON.stringify(m))).toThrow(SnapshotError);
        const memberManifest = clone(f.manifest);
        memberManifest.members.push(
          ...ordered.map((name) => ({
            name,
            kind: "inbox-opaque" as const,
            sha256: hash("opaque"),
            byteLength: 6,
          })),
        );
        memberManifest.inbox.push({
          id: "recovery-" + hash("paths"),
          state: "orphan",
          acknowledgement: "none",
          artifacts: ordered.map((name) => ({
            role: "orphan" as const,
            originalName: name,
            status: "present" as const,
            member: name,
          })),
        });
        expect(() => parseSnapshotManifest(JSON.stringify(memberManifest))).toThrow(SnapshotError);
      }
    }
    expect(() => snapshotPathsUnique(["a.pdf-.pdf"])).not.toThrow();
    expect(() =>
      snapshotPathsUnique(["a.pdf", "a.pdf-.pdf", "a.pdfb.pdf", "a/other.pdf"]),
    ).not.toThrow();
    expect(JSON.stringify(f.manifest.catalog[0])).toBe(JSON.stringify(original));
  });
  it.each(["contradictory", "mapped-other"] as const)(
    "blocks %s printed identity on an assigned report with NO explicit assignment row",
    async (kind) => {
      const f = fixture(),
        report = f.manifest.catalog[0]!.record.report,
        owner = f.units[2]!;
      report.identity!.printed =
        kind === "contradictory"
          ? [
              { kind: "serial", value: "001-A", page: 1 },
              { kind: "serial", value: "002-B", page: 1 },
            ]
          : [{ kind: "serial", value: "001-A", page: 1 }];
      if (kind === "mapped-other")
        f.manifest.settings.identifierMappings.push({
          id: "mapping-" + hash("other-owner"),
          revision: 1,
          unitId: owner.id,
          model: "drive",
          kind: "serial",
          value: "001-A",
          status: "active",
          provenance: { kind: "legacy-configured" },
        });
      expect(Object.keys(f.manifest.settings.assignments)).toHaveLength(0);
      const before = JSON.stringify(f.manifest),
        v = await validated(f);
      blocked(planPortableRestore(v, emptyTarget), "identity-unresolved");
      expect(JSON.stringify(v.manifest)).toBe(before);
      expect(v.manifest.catalog[0]!.record.report.printedStatus).toBe("NOT OK");
      expect(v.manifest.history).toEqual(f.manifest.history);
      expect(v.manifest.filings).toEqual(f.manifest.filings);
    },
  );
  it("accepts valid stored assigned evidence with no assignment row and retains exact occurrence and scoped provenance", async () => {
    const f = fixture(),
      r = f.manifest.catalog[0]!.record.report;
    f.manifest.settings.identifierMappings.push({
      id: "mapping-" + hash("valid-owner"),
      revision: 1,
      unitId: f.units[0]!.id,
      model: "drive",
      kind: "serial",
      value: "001-A",
      status: "active",
      provenance: { kind: "legacy-configured" },
    });
    r.identity!.printed = [{ kind: "serial", value: "001-A", page: 1 }];
    const before = JSON.stringify(f.manifest),
      v = await validated(f);
    expect(planPortableRestore(v, emptyTarget).eligible).toBe(true);
    expect(JSON.stringify(v.manifest)).toBe(before);
    expect(v.manifest.catalog[0]!.record.sources).toEqual(f.manifest.catalog[0]!.record.sources);
    expect(v.manifest.catalog[0]!.record.occurrences).toEqual(
      f.manifest.catalog[0]!.record.occurrences,
    );
    expect(v.manifest.catalog[0]!.record.scopedSources).toEqual(
      f.manifest.catalog[0]!.record.scopedSources,
    );
    f.manifest.catalog[0]!.record.scopedSources!.push("0".repeat(64));
    const unverified = await validated(f);
    blocked(planPortableRestore(unverified, emptyTarget), "catalog-binding-unverified");
    expect(unverified.manifest.catalog[0]!.record.scopedSources).toEqual(
      f.manifest.catalog[0]!.record.scopedSources,
    );
    const bad = clone(f.manifest);
    bad.catalog[0]!.record.occurrences![0]!.sourceId = "source-" + "0".repeat(64);
    expect(() => parseSnapshotManifest(JSON.stringify(bad))).toThrow(SnapshotError);
  });
  it.each([
    null,
    false,
    0,
    "",
    [],
    {},
    { kind: "unknown" },
    { kind: "operator-entered", confirmedAt: "invalid" },
  ])("refuses every supplied malformed mapping-ref provenance %#", async (value) => {
    const f = fixture(),
      mapping = {
        id: "mapping-" + hash("ref"),
        revision: 1,
        unitId: f.units[0]!.id,
        model: "drive" as const,
        kind: "serial" as const,
        value: "001-A",
        status: "retired" as const,
        provenance: { kind: "legacy-configured" as const },
      };
    f.manifest.settings.identifierMappings.push(mapping);
    const ref = { id: mapping.id, revision: mapping.revision };
    Object.defineProperty(ref, "provenance", { value, enumerable: true });
    f.manifest.catalog[0]!.record.report.identity!.mappingRefs = [ref];
    await expect(validated(f)).rejects.toBeInstanceOf(SnapshotError);
  });
  it("retains absent optional or exact valid mapping-ref provenance without learning a replacement", async () => {
    const f = fixture(),
      mapping = {
        id: "mapping-" + hash("ref-valid"),
        revision: 1,
        unitId: f.units[0]!.id,
        model: "drive" as const,
        kind: "serial" as const,
        value: "001-A",
        status: "retired" as const,
        provenance: { kind: "legacy-configured" as const },
      };
    f.manifest.settings.identifierMappings.push(mapping);
    f.manifest.catalog[0]!.record.report.identity!.mappingRefs = [{ id: mapping.id, revision: 1 }];
    expect(planPortableRestore(await validated(f), emptyTarget).eligible).toBe(true);
    f.manifest.catalog[0]!.record.report.identity!.mappingRefs![0]!.provenance = mapping.provenance;
    const before = JSON.stringify(f.manifest),
      v = await validated(f);
    expect(planPortableRestore(v, emptyTarget).eligible).toBe(true);
    expect(JSON.stringify(v.manifest)).toBe(before);
  });
  it("uses own numeric DATA inventory entries without invoking overridden iterators or indexed getters", async () => {
    const f = fixture();
    let callbacks = 0;
    const forbidden = () => {
      callbacks++;
      throw new Error("ARRAY_CALLBACK_FORBIDDEN");
    };
    Object.defineProperty(f.inventory, Symbol.iterator, { get: forbidden });
    const result = await validated(f);
    expect(callbacks).toBe(0);
    expect(planPortableRestore(result, emptyTarget).eligible).toBe(true);
    const getIndex = f.inventory.slice();
    Object.defineProperty(getIndex, "0", { get: forbidden, configurable: true });
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), getIndex),
    ).rejects.toBeInstanceOf(SnapshotError);
    expect(callbacks).toBe(0);
    const inherited = f.inventory.slice(),
      proto = Object.create(Array.prototype);
    Object.defineProperty(proto, "0", { get: forbidden });
    delete inherited[0];
    Object.setPrototypeOf(inherited, proto);
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), inherited),
    ).rejects.toBeInstanceOf(SnapshotError);
    expect(callbacks).toBe(0);
    const sparse = f.inventory.slice();
    delete sparse[0];
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), sparse),
    ).rejects.toBeInstanceOf(SnapshotError);
    const extra = f.inventory.slice();
    extra.push({ name: "unknown-member", bytes: new Uint8Array(1) });
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), extra),
    ).rejects.toBeInstanceOf(SnapshotError);
    const invalid = f.inventory.slice();
    Object.defineProperty(invalid, "0", { value: null });
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), invalid),
    ).rejects.toBeInstanceOf(SnapshotError);
    expect(callbacks).toBe(0);
    expect(Array.from(readSnapshotPayload(result, "payloads/report-0.pdf"))).toEqual(
      Array.from(f.inventory[0]!.bytes),
    );
  });
  it("roundtrips a prototype-looking payload member name without object-map key loss", async () => {
    const f = fixture(),
      first = f.inventory[0]!,
      expected = first.bytes.slice();
    first.name = "__proto__";
    f.manifest.members[0]!.name = "__proto__";
    f.manifest.catalog[0]!.payload = "__proto__";
    const value = await validated(f);
    expect(value.manifest.members[0]?.name).toBe("__proto__");
    expect(Array.from(readSnapshotPayload(value, "__proto__"))).toEqual(Array.from(expected));
    expect(planPortableRestore(value, emptyTarget).eligible).toBe(true);
  });
  it("copies actual typed-array slots without invoking caller buffer/length/iterator overrides", async () => {
    const f = fixture(),
      original = f.inventory[0]!.bytes,
      expected = Array.from(original);
    let accesses = 0;
    const forbidden = () => {
      accesses++;
      throw new Error("CALLER_CODE_FORBIDDEN");
    };
    for (const field of ["buffer", "byteLength", "length", "constructor", Symbol.iterator])
      Object.defineProperty(original, field, { get: forbidden });
    const result = await validated(f);
    expect(accesses).toBe(0);
    expect(Array.from(readSnapshotPayload(result, "payloads/report-0.pdf"))).toEqual(expected);
  });
  it.each([
    "../escape.pdf",
    "/absolute.pdf",
    "C:/drive.pdf",
    "one\\two.pdf",
    "a//b.pdf",
    "a/./b.pdf",
    "a/trailing.",
    "CON.pdf",
    "com¹.txt",
    "a/lPt².data",
    "a/COM³.ext",
    "x/LPT9/y.pdf",
  ])("refuses unsafe member or destination %s", (unsafe) => {
    expect(() => snapshotRelativePath(unsafe)).toThrow(SnapshotError);
    const f = fixture();
    f.manifest.catalog[0]!.destination = unsafe;
    expect(() => parseSnapshotManifest(JSON.stringify(f.manifest))).toThrow(SnapshotError);
  });
  it("handles proto names normally but rejects duplicate IDs/keys, case/prefix collisions and unknown semantics", async () => {
    expect(snapshotRelativePath("__proto__/__proto__.pdf")).toBe("__proto__/__proto__.pdf");
    const f = fixture(),
      text = JSON.stringify(f.manifest);
    expect(() => boundedSnapshotJson('{"__proto__":1,"__proto__":2}')).toThrow(SnapshotError);
    for (const mutate of [
      (m: PortableSnapshotManifest) => m.catalog.push(clone(m.catalog[0]!)),
      (m: PortableSnapshotManifest) =>
        m.members.push({ ...m.members[0]!, name: m.members[0]!.name.toUpperCase() }),
      (m: PortableSnapshotManifest) =>
        m.members.push({ ...m.members[0]!, name: m.members[0]!.name + "/child" }),
      (m: PortableSnapshotManifest) => {
        Object.assign(m.catalog[0]!.record.report, { unknownSemantic: 1 });
      },
      (m: PortableSnapshotManifest) => {
        Object.assign(m.members[0]!, { encrypted: true });
      },
      (m: PortableSnapshotManifest) => {
        m.catalog[0]!.record.report.contentVariantOf = ["missing-report"];
      },
      (m: PortableSnapshotManifest) => {
        m.filings[0]!.reportId = "dangling";
      },
      (m: PortableSnapshotManifest) => {
        m.app.parserRevision = 3 as 2;
      },
      (m: PortableSnapshotManifest) => {
        m.catalog[0]!.record.report.parserRevision = 3;
      },
      (m: PortableSnapshotManifest) => {
        m.catalog[0]!.record.report.identity!.printed = [
          { kind: "serial", value: "001", page: 99 },
        ];
      },
    ]) {
      const modified = JSON.parse(text) as PortableSnapshotManifest;
      mutate(modified);
      expect(() => parseSnapshotManifest(JSON.stringify(modified))).toThrow(SnapshotError);
    }
    const missing = fixture();
    missing.inventory.pop();
    await expect(validated(missing)).rejects.toBeInstanceOf(SnapshotError);
    const wrong = fixture();
    wrong.inventory[0]!.bytes[0] = wrong.inventory[0]!.bytes[0]! ^ 1;
    await expect(validated(wrong)).rejects.toBeInstanceOf(SnapshotError);
    const duplicate = fixture();
    duplicate.inventory.push(duplicate.inventory[0]!);
    await expect(validated(duplicate)).rejects.toBeInstanceOf(SnapshotError);
  });
  it.each([
    "password",
    "user",
    "account",
    "credentialTarget",
    "safeStorage",
    "handle",
    "grant",
    "token",
    "originalUrl",
  ])("rejects portable source field %s rather than projecting it silently", (field) => {
    const f = fixture();
    Object.assign(f.manifest.settings.sources[0]!, { [field]: "synthetic-excluded" });
    expect(() => parseSnapshotManifest(JSON.stringify(f.manifest))).toThrow(SnapshotError);
  });
  it("rejects report session URLs, metadata backups and inconsistent formats while leaving the existing backup format intact", () => {
    const f = fixture(),
      backup = makeBackup(
        Object.fromEntries(f.manifest.filings.map((x) => [x.reportId, x.type])),
        f.config,
      );
    const before = JSON.stringify(backup);
    expect(parseBackup(before).kind).toBe("ctqa-backup");
    expect(() => parseSnapshotManifest(before)).toThrow(SnapshotError);
    expect(JSON.stringify(backup)).toBe(before);
    Object.assign(f.manifest.catalog[0]!.record.report, { originalUrl: "blob:excluded" });
    expect(() => parseSnapshotManifest(JSON.stringify(f.manifest))).toThrow(SnapshotError);
  });
  it("refuses cheap count/length/depth/metadata/payload caps before any byte hashing", async () => {
    const f = fixture(),
      spied = vi.spyOn(crypto.subtle, "digest");
    for (const [field, count] of [
      ["catalog", 1001],
      ["inbox", 1001],
      ["members", 4097],
    ] as const) {
      const m = clone(f.manifest);
      Object.assign(m, { [field]: Array.from({ length: count }, () => m[field][0] ?? {}) });
      await expect(validatePortableSnapshot(JSON.stringify(m), [])).rejects.toBeInstanceOf(
        SnapshotError,
      );
    }
    for (const [kind, length] of [
      ["report-pdf", SNAPSHOT_LIMITS.payload + 1],
      ["inbox-metadata", 65537],
      ["inbox-ack", 1025],
    ] as const) {
      const m = clone(f.manifest);
      Object.assign(m.members[0]!, { kind, byteLength: length });
      await expect(validatePortableSnapshot(JSON.stringify(m), [])).rejects.toBeInstanceOf(
        SnapshotError,
      );
    }
    const total = clone(f.manifest);
    total.members = Array.from({ length: 9 }, (_, i) => ({
      name: `raw/${i}.pdf`,
      kind: "report-pdf",
      sha256: "0".repeat(64),
      byteLength: SNAPSHOT_LIMITS.payload,
    }));
    await expect(validatePortableSnapshot(JSON.stringify(total), [])).rejects.toBeInstanceOf(
      SnapshotError,
    );
    const meta = clone(f.manifest);
    meta.members = Array.from({ length: 128 }, (_, i) => ({
      name: `raw/${i}.json`,
      kind: "inbox-metadata",
      sha256: "0".repeat(64),
      byteLength: 65536,
    }));
    await expect(validatePortableSnapshot(JSON.stringify(meta), [])).rejects.toBeInstanceOf(
      SnapshotError,
    );
    expect(() => boundedSnapshotJson(" ".repeat(SNAPSHOT_LIMITS.metadata + 1))).toThrow(
      SnapshotError,
    );
    expect(() => boundedSnapshotJson("[".repeat(33) + "0" + "]".repeat(33))).toThrow(SnapshotError);
    expect(spied.mock.calls).toHaveLength(0);
  });
  it("refuses missing/extra/wrong-length inventory, accessors and shared buffers before digest", async () => {
    const f = fixture(),
      spied = vi.spyOn(crypto.subtle, "digest");
    const wrong = f.inventory.map((x) => ({ ...x }));
    wrong[0]!.bytes = wrong[0]!.bytes.subarray(1);
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), wrong),
    ).rejects.toBeInstanceOf(SnapshotError);
    let accessed = 0;
    const accessor = {
      name: f.inventory[0]!.name,
      get bytes(): Uint8Array {
        accessed++;
        throw new Error("ACCESSOR_FORBIDDEN");
      },
    };
    await expect(
      validatePortableSnapshot(JSON.stringify(f.manifest), [accessor, ...f.inventory.slice(1)]),
    ).rejects.toBeInstanceOf(SnapshotError);
    expect(accessed).toBe(0);
    if (typeof SharedArrayBuffer !== "undefined") {
      const shared = f.inventory.map((x) => ({ ...x }));
      shared[0]!.bytes = new Uint8Array(new SharedArrayBuffer(shared[0]!.bytes.length));
      await expect(
        validatePortableSnapshot(JSON.stringify(f.manifest), shared),
      ).rejects.toBeInstanceOf(SnapshotError);
    }
    expect(spied.mock.calls).toHaveLength(0);
  });
});

it("authentic status is copied and disposal invalidates every private payload/status/planner access", async () => {
  const { portableSnapshotStatus, disposePortableSnapshot } =
    await import("./qa-portable-snapshot");
  const f = fixture(),
    value = await validatePortableSnapshot(JSON.stringify(f.manifest), f.inventory);
  const status = portableSnapshotStatus(value);
  status.blockers.push({ code: "caller-only" });
  expect(portableSnapshotStatus(value).blockers).not.toContainEqual({ code: "caller-only" });
  disposePortableSnapshot(value);
  expect(() => portableSnapshotStatus(value)).toThrow("VALIDATION_REQUIRED");
  expect(() => readSnapshotPayload(value, f.inventory[0]!.name)).toThrow("VALIDATION_REQUIRED");
  expect(() => planPortableRestore(value, emptyTarget)).toThrow("VALIDATION_REQUIRED");
  expect(() => disposePortableSnapshot(value)).toThrow("VALIDATION_REQUIRED");
  expect(() => portableSnapshotStatus({ ...value })).toThrow("VALIDATION_REQUIRED");
});
