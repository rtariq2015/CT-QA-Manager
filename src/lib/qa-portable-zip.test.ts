import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash, webcrypto } from "node:crypto";
import { spawnSync } from "node:child_process";
import { zipSync } from "fflate";
// Observe the actual relocated runtime used by ZIP, not a compatibility export spy.
import * as snapshotModule from "../../electron/portable-snapshot-validation.mjs";
import { readPortableZip, writePortableZip, PORTABLE_ZIP_LIMITS } from "./qa-portable-zip";
import {
  validatePortableSnapshot,
  disposePortableSnapshot,
  portableSnapshotStatus,
  readSnapshotPayload,
  type PortableSnapshotManifest,
} from "./qa-portable-snapshot";
const encode = (s: string) => new TextEncoder().encode(s);
const hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const options = { level: 0 as const, os: 0, attrs: 0, mtime: new Date(1980, 0, 1) };
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function fixture(pdfName = "payloads/raw.pdf") {
  const bytes = new Uint8Array([0, 255, 1, 2, 3]),
    id = hash(bytes);
  const metadata = encode(
    JSON.stringify({
      id,
      fileName: "original.pdf",
      code: "invalid-pdf",
      at: "2026-12-16T00:00:00Z",
      archived: true,
    }),
  );
  const manifest: PortableSnapshotManifest = {
    kind: "ctqa-portable-snapshot",
    version: 1,
    createdAt: "2026-12-16T00:00:00.000Z",
    app: { id: "ctqa-manager", settingsSchema: 3, catalogVersion: 1, parserRevision: 2 },
    completeness: "complete",
    settings: {
      schemaVersion: 3,
      units: [],
      sources: [],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    },
    locationHints: [],
    catalog: [],
    filings: [],
    history: { coverage: "current-session-only", entries: [] },
    inbox: [
      {
        id,
        state: "valid",
        acknowledgement: "none",
        artifacts: [
          {
            role: "metadata",
            originalName: id + ".json",
            status: "present",
            member: "payloads/meta.json",
          },
          { role: "pdf", originalName: id + ".pdf", status: "present", member: pdfName },
        ],
      },
    ],
    members: [
      {
        name: "payloads/meta.json",
        kind: "inbox-metadata",
        byteLength: metadata.length,
        sha256: hash(metadata),
      },
      { name: pdfName, kind: "inbox-pdf", byteLength: bytes.length, sha256: hash(bytes) },
    ],
  };
  const inventory = [
    { name: "payloads/meta.json", bytes: new Uint8Array(metadata) },
    { name: pdfName, bytes },
  ];
  return {
    manifest,
    inventory,
    source: await validatePortableSnapshot(JSON.stringify(manifest), inventory),
  };
}
type Row = { name: string; bytes: Uint8Array };
// Wire fixture encoder intentionally retains duplicate names; never a reader/policy copy.
function wire(rows: Row[]) {
  const locals: Uint8Array[] = [],
    centrals: Uint8Array[] = [];
  let offset = 0;
  for (const row of rows) {
    const name = encode(row.name),
      sample = zipSync({ sample: row.bytes }, options),
      crc = new DataView(sample.buffer).getUint32(14, true);
    const local = new Uint8Array(30 + name.length + row.bytes.length),
      v = new DataView(local.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(12, 33, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, row.bytes.length, true);
    v.setUint32(22, row.bytes.length, true);
    v.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(row.bytes, 30 + name.length);
    const central = new Uint8Array(46 + name.length),
      c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(14, 33, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, row.bytes.length, true);
    c.setUint32(24, row.bytes.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const size = centrals.reduce((n, b) => n + b.length, 0),
    result = new Uint8Array(offset + size + 22);
  let at = 0;
  for (const part of [...locals, ...centrals]) {
    result.set(part, at);
    at += part.length;
  }
  const end = new DataView(result.buffer, at);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, rows.length, true);
  end.setUint16(10, rows.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return result;
}
function envelope(f: Awaited<ReturnType<typeof fixture>>): Row[] {
  const text = JSON.stringify(f.manifest);
  return [
    { name: "manifest.json", bytes: encode(text) },
    { name: "manifest.sha256", bytes: encode(hash(text) + "\n") },
    ...f.inventory,
  ];
}
it("native CJS dynamically imports the actual pure ESM ZIP validator without a TS loader or renderer ownership", async () => {
  const f = await fixture("__proto__");
  let archive: Awaited<ReturnType<typeof writePortableZip>> | undefined;
  try {
    archive = await writePortableZip(f.source);
    expect(archive.bytes.length).toBeLessThan(1024 * 1024);
    // Fixed trusted test code, small bounded stdin/stdout; no app/platform probe or extraction.
    const script = `
const fs = require("node:fs"), path = require("node:path"), { pathToFileURL } = require("node:url"), { createHash } = require("node:crypto");
(async () => {
  const input = Buffer.alloc(1048577); let length = 0;
  while (length < input.length) { const count = fs.readSync(0, input, length, input.length - length, null); if (!count) break; length += count; }
  if (length > 1048576) throw Error("INPUT_LIMIT");
  const api = await import(pathToFileURL(path.resolve("electron/portable-snapshot-validation.mjs")).href);
  const zip = await import(pathToFileURL(path.resolve("electron/portable-zip.mjs")).href);
  const value = await zip.readPortableZip(input.subarray(0, length));
  const status = api.portableSnapshotStatus(value);
  if (status.completeness !== "complete" || status.blockers.length) throw Error("STATUS");
  const plan = api.planPortableRestore(value, JSON.stringify({ settings:null, reports:[], members:[] }));
  if (!plan.eligible || plan.restored || plan.permissionsGranted) throw Error("PLAN");
  let forged = false;
  try { api.portableSnapshotStatus(JSON.parse(JSON.stringify(value))); } catch (e) { forged = e.code === "VALIDATION_REQUIRED"; }
  if (!forged) throw Error("FORGED");
  const payloads = value.manifest.members.map(m => { const b = api.readSnapshotPayload(value,m.name); return [m.name,b.length,createHash("sha256").update(b).digest("hex")]; });
  const digest = value.manifestSha256;
  api.disposePortableSnapshot(value);
  let disposed = false;
  try { api.readSnapshotPayload(value,"__proto__"); } catch (e) { disposed = e.code === "VALIDATION_REQUIRED"; }
  if (!disposed) throw Error("DISPOSED");
  let malformed = false;
  try { await zip.readPortableZip(new Uint8Array(22)); } catch (e) { malformed = e.code === "ZIP_STRUCTURE"; }
  if (!malformed) throw Error("DIAGNOSTIC");
  process.stdout.write(JSON.stringify({ digest, payloads, forged, disposed, malformed }));
})().catch(() => { process.stderr.write("COMPATIBILITY_FAILED"); process.exitCode = 1; });
`;
    const native = spawnSync(process.execPath, ["--input-type=commonjs", "-e", script], {
      input: archive.bytes,
      timeout: 5000,
      maxBuffer: 65536,
      encoding: "utf8",
    });
    expect(native.error).toBeUndefined();
    expect(native.status).toBe(0);
    expect(native.stderr).toBe("");
    expect(JSON.parse(native.stdout)).toEqual({
      digest: archive.snapshot.manifestSha256,
      payloads: f.inventory.map((p) => [p.name, p.bytes.length, hash(p.bytes)]),
      forged: true,
      disposed: true,
      malformed: true,
    });
    // Native validation/disposal never grants or invalidates this renderer's private ownership.
    expect(portableSnapshotStatus(f.source)).toEqual({ completeness: "complete", blockers: [] });
  } finally {
    if (archive) disposePortableSnapshot(archive.snapshot);
    disposePortableSnapshot(f.source);
  }
});
it("deterministic genuine snapshot roundtrip preserves proto member keys and invalid raw Inbox bytes, independently read by Python", async () => {
  const f = await fixture("__proto__");
  let written: Awaited<ReturnType<typeof writePortableZip>> | undefined,
    restored: Awaited<ReturnType<typeof readPortableZip>> | undefined;
  try {
    written = await writePortableZip(f.source);
    const again = await writePortableZip(f.source);
    expect(again.bytes).toEqual(written.bytes);
    disposePortableSnapshot(again.snapshot);
    restored = await readPortableZip(written.bytes);
    expect(restored.manifest).toEqual(f.source.manifest);
    expect(readSnapshotPayload(restored, "__proto__")).toEqual(f.inventory[1]!.bytes);
    expect(portableSnapshotStatus(restored)).toEqual({ completeness: "complete", blockers: [] });
    // Explicitly authorized fixed Python stdlib reader: stdin only, no extraction/network.
    // Output contains bounded inventory hashes/counts, never synthetic private contents.
    const script =
      'import sys,io,zipfile,hashlib,json\nb=sys.stdin.buffer.read(1048577)\nassert len(b)<=1048576\nz=zipfile.ZipFile(io.BytesIO(b))\nassert len(z.infolist())<=32\nr=[]\nfor i in z.infolist():\n assert i.compress_type==zipfile.ZIP_STORED and i.file_size<=65536\n v=z.read(i)\n assert len(v)==i.file_size\n r.append([i.filename,len(v),hashlib.sha256(v).hexdigest()])\nm=z.read("manifest.json")\nassert z.read("manifest.sha256")==hashlib.sha256(m).hexdigest().encode()+b"\\n"\nprint(json.dumps(r))\n';
    const python = spawnSync("python3", ["-c", script], {
      input: written.bytes,
      timeout: 5000,
      maxBuffer: 65536,
      encoding: "utf8",
    });
    expect(python.error).toBeUndefined();
    expect(python.status).toBe(0);
    expect(python.stderr).toBe("");
    const rows = JSON.parse(python.stdout) as [string, number, string][];
    expect(rows.map((r) => r[0]).sort()).toEqual(
      ["manifest.json", "manifest.sha256", ...f.inventory.map((p) => p.name)].sort(),
    );
    for (const p of f.inventory)
      expect(rows.find((r) => r[0] === p.name)).toEqual([p.name, p.bytes.length, hash(p.bytes)]);
    written.bytes.fill(0);
    expect(readSnapshotPayload(written.snapshot, "__proto__")).toEqual(f.inventory[1]!.bytes);
    expect(readSnapshotPayload(f.source, "__proto__")).toEqual(f.inventory[1]!.bytes);
  } finally {
    if (restored) disposePortableSnapshot(restored);
    if (written) disposePortableSnapshot(written.snapshot);
    disposePortableSnapshot(f.source);
  }
});
it.each([
  ["central-signature", 0, 32, 0, "ZIP_STRUCTURE"],
  ["central-made", 4, 16, 21, "ZIP_STRUCTURE"],
  ["central-needed", 6, 16, 45, "ZIP_STRUCTURE"],
  ["central-flags", 8, 16, 8, "ZIP_STRUCTURE"],
  ["central-method", 10, 16, 8, "ZIP_STRUCTURE"],
  ["central-time", 12, 16, 1, "ZIP_STRUCTURE"],
  ["central-date", 14, 16, 0, "ZIP_STRUCTURE"],
  ["central-crc", 16, 32, 1, "ZIP_STRUCTURE"],
  ["central-compressed", 20, 32, 1, "ZIP_ENTRY_LIMIT"],
  ["central-length", 24, 32, 1, "ZIP_ENTRY_LIMIT"],
  ["central-name", 28, 16, 0, "ZIP_ENTRY_LIMIT"],
  ["central-extra", 30, 16, 1, "ZIP_STRUCTURE"],
  ["central-comment", 32, 16, 1, "ZIP_STRUCTURE"],
  ["central-disk", 34, 16, 1, "ZIP_STRUCTURE"],
  ["central-internal", 36, 16, 1, "ZIP_STRUCTURE"],
  ["central-external", 38, 32, 16, "ZIP_STRUCTURE"],
  ["central-offset", 42, 32, 1, "ZIP_STRUCTURE"],
] as const)(
  "rejects unsupported/disagreeing %s before usable output",
  async (name, field, width, value, code) => {
    const f = await fixture();
    try {
      const bytes = wire(envelope(f)),
        v = new DataView(bytes.buffer),
        central = v.getUint32(bytes.length - 6, true);
      const before = new Uint8Array(bytes),
        start = central + field;
      if (width === 16) v.setUint16(start, value, true);
      else v.setUint32(start, value, true);
      for (let i = 0; i < bytes.length; i++)
        if (i < start || i >= start + width / 8) expect(bytes[i]).toBe(before[i]);
      if (name === "central-made") expect(v.getUint16(central + 6, true)).toBe(20);
      await expect(readPortableZip(bytes)).rejects.toMatchObject({ code, message: code });
    } finally {
      disposePortableSnapshot(f.source);
    }
  },
);
it.each([
  [0, 32],
  [4, 16],
  [6, 16],
  [8, 16],
  [10, 16],
  [12, 16],
  [14, 32],
  [18, 32],
  [22, 32],
  [26, 16],
  [28, 16],
] as const)("rejects changed local header field %i at width %i", async (field, width) => {
  const f = await fixture();
  try {
    const bytes = wire(envelope(f));
    const before = new Uint8Array(bytes),
      v = new DataView(bytes.buffer);
    if (width === 16) v.setUint16(field, 1, true);
    else v.setUint32(field, 1, true);
    for (let i = 0; i < bytes.length; i++)
      if (i < field || i >= field + width / 8) expect(bytes[i]).toBe(before[i]);
    await expect(readPortableZip(bytes)).rejects.toMatchObject({
      code: "ZIP_STRUCTURE",
      message: "ZIP_STRUCTURE",
    });
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it.each(
  [
    ["a.pdf", "a.pdf-.pdf", "a.pdf/b.pdf"],
    ["a.pdf/b.pdf", "a.pdf-.pdf", "A.PDF"],
    ["a/b/c", "A"],
    ["same", "same"],
    ["same", "SAME"],
    ["../x"],
    ["C:/x"],
    ["a\\b"],
    ["COM¹.txt"],
    ["manifest.json/x"],
    ["MANIFEST.JSON"],
    ["manifest.sha256"],
    ["a/"],
  ].map((names) => [names] as const),
)("rejects duplicate/ancestor/unsafe extra raw inventories %j", async (names) => {
  const f = await fixture();
  try {
    const bytes = wire([
      ...envelope(f),
      ...names.map((name) => ({ name, bytes: new Uint8Array([1]) })),
    ]);
    const hashCalls = vi.spyOn(crypto.subtle, "digest"),
      extracts = vi.spyOn(Uint8Array.prototype, "slice");
    const code = names.some((n) => n.includes("¹"))
      ? "ZIP_NAME"
      : names.some((n) => ["../x", "C:/x", "a\\b", "a/"].includes(n))
        ? "PATH_UNSAFE"
        : "PATH_COLLISION";
    await expect(readPortableZip(bytes)).rejects.toMatchObject({ code, message: code });
    expect(hashCalls).not.toHaveBeenCalled();
    expect(extracts).not.toHaveBeenCalled();
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it.each([
  ["signature", 0, 32, 0, "ZIP_STRUCTURE"],
  ["disk", 4, 16, 1, "ZIP_STRUCTURE"],
  ["central-disk", 6, 16, 1, "ZIP_STRUCTURE"],
  ["disk-count", 8, 16, 0, "ZIP_ENTRY_LIMIT"],
  ["total-count", 10, 16, 0, "ZIP_ENTRY_LIMIT"],
  ["central-size", 12, 32, 0, "ZIP_STRUCTURE"],
  ["central-offset", 16, 32, 0, "ZIP_STRUCTURE"],
  ["comment", 20, 16, 1, "ZIP_STRUCTURE"],
] as const)(
  "isolated EOCD %s mutation preserves every unrelated byte",
  async (_name, field, width, value, code) => {
    const f = await fixture();
    try {
      const bytes = wire(envelope(f)),
        before = new Uint8Array(bytes),
        start = bytes.length - 22 + field,
        view = new DataView(bytes.buffer);
      if (width === 16) view.setUint16(start, value, true);
      else view.setUint32(start, value, true);
      for (let i = 0; i < bytes.length; i++)
        if (i < start || i >= start + width / 8) expect(bytes[i]).toBe(before[i]);
      await expect(readPortableZip(bytes)).rejects.toMatchObject({ code, message: code });
    } finally {
      disposePortableSnapshot(f.source);
    }
  },
);
it.each(["local", "central"])(
  "isolated %s raw name disagreement rejects at structural agreement check",
  async (where) => {
    const f = await fixture();
    try {
      const bytes = wire(envelope(f)),
        before = new Uint8Array(bytes),
        view = new DataView(bytes.buffer);
      const start = where === "local" ? 30 : view.getUint32(bytes.length - 6, true) + 46;
      bytes[start] = 77; // only manifest.json first byte: m -> M, still a valid ASCII name
      for (let i = 0; i < bytes.length; i++) if (i !== start) expect(bytes[i]).toBe(before[i]);
      await expect(readPortableZip(bytes)).rejects.toMatchObject({
        code: "ZIP_STRUCTURE",
        message: "ZIP_STRUCTURE",
      });
    } finally {
      disposePortableSnapshot(f.source);
    }
  },
);
it.each([
  "crc",
  "payload-sha",
  "manifest-sha",
  "omitted",
  "extra",
  "trailing",
  "prefix",
  "eocd-disk",
  "eocd-count",
  "eocd-size",
  "eocd-offset",
  "eocd-comment",
  "reuse-offset",
  "overlap",
  "gap",
  "unreferenced-local",
  "oversize",
  "truncated",
])("refuses %s without a partial verified result", async (kind) => {
  const f = await fixture();
  try {
    const rows = envelope(f);
    if (kind === "payload-sha") rows[3] = { ...rows[3]!, bytes: new Uint8Array([9, 9, 9, 9, 9]) };
    if (kind === "manifest-sha") rows[1] = { ...rows[1]!, bytes: encode("0".repeat(64) + "\n") };
    if (kind === "omitted") rows.pop();
    if (kind === "extra") rows.push({ name: "extra", bytes: new Uint8Array([1]) });
    let bytes = wire(rows);
    const v = new DataView(bytes.buffer),
      end = bytes.length - 22,
      central = v.getUint32(end + 16, true);
    if (kind === "crc") {
      const at = 30 + rows[0]!.name.length;
      bytes[at] = bytes[at]! ^ 1;
    }
    if (kind === "trailing") {
      const b = new Uint8Array(bytes.length + 1);
      b.set(bytes);
      bytes = b;
    }
    if (kind === "prefix") {
      const b = new Uint8Array(bytes.length + 1);
      b.set(bytes, 1);
      bytes = b;
    }
    if (kind === "truncated") bytes = bytes.slice(0, -1);
    if (kind === "eocd-disk") v.setUint16(end + 4, 1, true);
    if (kind === "eocd-count") {
      v.setUint16(end + 8, 65535, true);
      v.setUint16(end + 10, 65535, true);
    }
    if (kind === "eocd-size") v.setUint32(end + 12, 0xffffffff, true);
    if (kind === "eocd-offset") v.setUint32(end + 16, 0xffffffff, true);
    if (kind === "eocd-comment") v.setUint16(end + 20, 1, true);
    if (kind === "reuse-offset") v.setUint32(central + 46 + rows[0]!.name.length + 42, 0, true);
    if (kind === "overlap" || kind === "gap") {
      const changed = rows[0]!.bytes.length + (kind === "overlap" ? 1 : -1);
      for (const at of [18, 22, central + 20, central + 24]) v.setUint32(at, changed, true);
    }
    if (kind === "unreferenced-local") {
      const removed = 46 + rows[0]!.name.length;
      const smaller = new Uint8Array(bytes.length - removed);
      smaller.set(bytes.subarray(0, central));
      smaller.set(bytes.subarray(central + removed), central);
      const e = new DataView(smaller.buffer),
        at = smaller.length - 22;
      e.setUint16(at + 8, rows.length - 1, true);
      e.setUint16(at + 10, rows.length - 1, true);
      e.setUint32(at + 12, e.getUint32(at + 12, true) - removed, true);
      bytes = smaller;
    }
    if (kind === "oversize") {
      v.setUint32(18, 0xffffffff, true);
      v.setUint32(22, 0xffffffff, true);
      v.setUint32(central + 20, 0xffffffff, true);
      v.setUint32(central + 24, 0xffffffff, true);
    }
    await expect(readPortableZip(bytes)).rejects.toThrow();
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it.each([
  "manifest.json",
  "MANIFEST.JSON",
  "manifest.json/x",
  "manifest.sha256",
  "MANIFEST.SHA256",
  "manifest.sha256/x",
])(
  "authentic writer source refuses reserved envelope alias %s before copying or hashing",
  async (name) => {
    const f = await fixture(name);
    try {
      expect(portableSnapshotStatus(f.source)).toEqual({ completeness: "complete", blockers: [] });
      const copies = vi.spyOn(snapshotModule, "readSnapshotPayload"),
        hashes = vi.spyOn(crypto.subtle, "digest");
      await expect(writePortableZip(f.source)).rejects.toMatchObject({
        code: "PATH_COLLISION",
        message: "PATH_COLLISION",
      });
      expect(copies).not.toHaveBeenCalled();
      expect(hashes).not.toHaveBeenCalled();
    } finally {
      disposePortableSnapshot(f.source);
    }
  },
);
it.each(["manifest.json-.pdf", "manifest.sha256-.pdf", "a.pdf-.pdf"])(
  "benign prefix %s remains accepted",
  async (name) => {
    const f = await fixture(name);
    let archive: Awaited<ReturnType<typeof writePortableZip>> | undefined;
    try {
      archive = await writePortableZip(f.source);
      expect(archive.snapshot.manifest).toEqual(f.source.manifest);
    } finally {
      if (archive) disposePortableSnapshot(archive.snapshot);
      disposePortableSnapshot(f.source);
    }
  },
);
it("admits conservatively for scoped Inbox plus digest scratch before copies, with no giant boundary allocation", async () => {
  const f = await fixture();
  try {
    // Independent fixture wire length and metadata serialization, not the writer's estimate.
    const archiveLength = wire(envelope(f)).byteLength,
      metadata = encode(JSON.stringify(f.manifest)).byteLength;
    const payload = f.inventory.reduce((n, p) => n + p.bytes.length, 0);
    const largest = Math.max(...f.inventory.map((p) => p.bytes.length)),
      inbox = f.inventory[1]!.bytes.length;
    const oldBudget =
      4 * payload + 2 * archiveLength + 8 * metadata + 1024 * (f.inventory.length + 2);
    const prefix = 1024,
      scoped = inbox + prefix;
    const newBudget = oldBudget + prefix + scoped + Math.max(largest, metadata, scoped);
    const between = Math.floor((oldBudget + newBudget) / 2);
    expect(oldBudget).toBeLessThan(between);
    expect(newBudget).toBeGreaterThan(between);
    const copies = vi.spyOn(snapshotModule, "readSnapshotPayload"),
      hashes = vi.spyOn(crypto.subtle, "digest");
    await expect(writePortableZip(f.source, { workingLimit: between })).rejects.toMatchObject({
      code: "ZIP_WORKING_LIMIT",
    });
    expect(copies).not.toHaveBeenCalled();
    expect(hashes).not.toHaveBeenCalled();
    expect(portableSnapshotStatus(f.source)).toEqual({ completeness: "complete", blockers: [] });
    // Reviewer example arithmetic only:125MiB total/32MiB Inbox, no giant buffers.
    const mib = 1024 * 1024,
      p = 125 * mib,
      a = p + 8192,
      m = 4096;
    const countedBefore = 4 * p + 2 * a + 8 * m + 8 * 1024;
    const scopedScratch = 32 * mib + 1024;
    const countedAfter = countedBefore + 1024 + scopedScratch + scopedScratch;
    expect(countedBefore).toBeLessThan(PORTABLE_ZIP_LIMITS.working);
    expect(countedAfter).toBeGreaterThan(PORTABLE_ZIP_LIMITS.working);
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it("same lower budget propagates into nested reader rather than reverting to default", async () => {
  const f = await fixture();
  try {
    const request = { workingLimit: 1024 * 1024 },
      digest = crypto.subtle.digest.bind(crypto.subtle);
    const copies = vi.spyOn(snapshotModule, "readSnapshotPayload"),
      hashes = vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
        request.workingLimit = PORTABLE_ZIP_LIMITS.working; // caller mutation cannot relax captured ceiling
        return digest(...args);
      });
    await expect(writePortableZip(f.source, request)).rejects.toMatchObject({
      code: "ZIP_WORKING_LIMIT",
    });
    expect(copies).toHaveBeenCalledTimes(f.inventory.length);
    expect(hashes).toHaveBeenCalledTimes(1);
    expect(readSnapshotPayload(f.source, f.inventory[1]!.name)).toEqual(f.inventory[1]!.bytes);
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it.each(
  [
    undefined,
    null,
    false,
    true,
    {},
    [],
    "768",
    0,
    -1,
    0.5,
    Infinity,
    NaN,
    PORTABLE_ZIP_LIMITS.working + 1,
  ].map((limit) => [limit] as const),
)(
  "refuses malformed supplied workingLimit %s before input/payload copies or hashes",
  async (limit) => {
    const f = await fixture();
    try {
      const bytes = wire(envelope(f)),
        copies = vi.spyOn(snapshotModule, "readSnapshotPayload"),
        hashes = vi.spyOn(crypto.subtle, "digest"),
        sets = vi.spyOn(Uint8Array.prototype, "set");
      const invalid = { workingLimit: limit } as unknown as { workingLimit: number };
      await expect(writePortableZip(f.source, invalid)).rejects.toMatchObject({
        code: "ZIP_WORKING_LIMIT",
      });
      await expect(readPortableZip(bytes, invalid)).rejects.toMatchObject({
        code: "ZIP_WORKING_LIMIT",
      });
      expect(copies).not.toHaveBeenCalled();
      expect(hashes).not.toHaveBeenCalled();
      expect(sets).not.toHaveBeenCalled();
    } finally {
      disposePortableSnapshot(f.source);
    }
  },
);
it("workingLimit accessors and inherited values cannot supply policy or execute getters", async () => {
  const f = await fixture();
  try {
    const input = wire(envelope(f));
    let getters = 0;
    const accessor = Object.defineProperty({}, "workingLimit", {
      get() {
        getters++;
        return 1;
      },
    });
    const inherited = Object.create({ workingLimit: 1 }) as { workingLimit: number };
    for (const request of [accessor, inherited]) {
      await expect(writePortableZip(f.source, request)).rejects.toMatchObject({
        code: "ZIP_WORKING_LIMIT",
      });
      await expect(readPortableZip(input, request)).rejects.toMatchObject({
        code: "ZIP_WORKING_LIMIT",
      });
    }
    expect(getters).toBe(0);
  } finally {
    disposePortableSnapshot(f.source);
  }
});
it("owns input before awaits and refuses forged/disposed/cancelled/incomplete sources without disposing borrowed ownership", async () => {
  const f = await fixture();
  try {
    const bytes = wire(envelope(f)),
      reading = readPortableZip(bytes);
    bytes.fill(0);
    const result = await reading;
    expect(result.manifest).toEqual(f.source.manifest);
    disposePortableSnapshot(result);
    await expect(writePortableZip({ ...f.source })).rejects.toThrow("VALIDATION_REQUIRED");
    const abort = new AbortController();
    abort.abort();
    await expect(writePortableZip(f.source, { signal: abort.signal })).rejects.toThrow(
      "ZIP_ABORTED",
    );
    await expect(readPortableZip(wire(envelope(f)), { signal: abort.signal })).rejects.toThrow(
      "ZIP_ABORTED",
    );
    const incomplete = await validatePortableSnapshot(
      JSON.stringify({ ...f.manifest, completeness: "incomplete" }),
      f.inventory,
    );
    await expect(writePortableZip(incomplete)).rejects.toThrow("ZIP_INELIGIBLE");
    disposePortableSnapshot(incomplete);
    const invalid = new Uint8Array(22);
    Object.defineProperty(invalid, Symbol.iterator, {
      value: () => {
        throw Error("Caller iterator invoked");
      },
    });
    await expect(readPortableZip(invalid)).rejects.toThrow();
    await expect(readPortableZip(new Uint8Array(new SharedArrayBuffer(22)))).rejects.toThrow();
    expect(PORTABLE_ZIP_LIMITS.entries).toBe(4098);
    const bytesAfter = readSnapshotPayload(f.source, f.inventory[1]!.name);
    expect(bytesAfter).toEqual(f.inventory[1]!.bytes);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let first = true;
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
      if (first) {
        first = false;
        disposePortableSnapshot(f.source);
      }
      return digest(...args);
    });
    await expect(writePortableZip(f.source)).rejects.toThrow("VALIDATION_REQUIRED");
    await expect(writePortableZip(f.source)).rejects.toThrow("VALIDATION_REQUIRED");
  } finally {
    try {
      disposePortableSnapshot(f.source);
    } catch {
      /* intentionally disposed control */
    }
  }
});
it("rejects outer and logical working reservations before private archive allocation", async () => {
  await expect(readPortableZip(new Uint8Array(PORTABLE_ZIP_LIMITS.archive + 1))).rejects.toThrow(
    "ZIP_OUTER_LIMIT",
  );
  await expect(readPortableZip(new Uint8Array(22), { workingLimit: 1 })).rejects.toThrow(
    "ZIP_WORKING_LIMIT",
  );
});
it("does not execute caller byte iterators/getters and cancels across the hash await", async () => {
  const f = await fixture();
  try {
    const input = wire(envelope(f));
    let calls = 0;
    Object.defineProperty(input, Symbol.iterator, {
      value: () => {
        calls++;
        throw Error("iterator");
      },
    });
    Object.defineProperty(input, "buffer", {
      get() {
        calls++;
        throw Error("buffer getter");
      },
    });
    const read = await readPortableZip(input);
    expect(calls).toBe(0);
    disposePortableSnapshot(read);
    const controller = new AbortController(),
      digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
      const value = await digest(...args);
      controller.abort();
      return value;
    });
    await expect(readPortableZip(wire(envelope(f)), { signal: controller.signal })).rejects.toThrow(
      "ZIP_ABORTED",
    );
    expect(portableSnapshotStatus(f.source)).toEqual({ completeness: "complete", blockers: [] });
  } finally {
    disposePortableSnapshot(f.source);
  }
});
